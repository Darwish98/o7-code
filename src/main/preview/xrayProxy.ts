// A small proxy between the preview pane and a project's app, whatever it is made with. It passes everything
// through, live-reload connections included, and changes only what showing the app in Agent Ship needs:
//  - every page gets the X-ray script, served from the proxy's own address;
//  - the headers that forbid showing a site inside a frame are dropped (it is the person's own app, on their machine);
//  - addresses that point at the app's own port point at the proxy instead, so moving around stays inside it;
//  - cookies work inside the frame (it is a different site from Agent Ship's window).
// Also serves a folder of plain files, for a site with no server of its own.
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import zlib from 'node:zlib'

/** Where the proxy serves X-ray's own script. Unlikely to clash with an app's routes. */
export const XRAY_PATH = '/__agentship/xray.js'

export interface Running {
  url: string
  close(): void
}

const listen = (server: http.Server): Promise<string> =>
  new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`))
  })

/** The app's own addresses, as a page might write them. */
const originsOf = (target: URL): string[] => [`http://127.0.0.1:${target.port}`, `http://localhost:${target.port}`, `http://0.0.0.0:${target.port}`]

const replaceAll = (s: string, from: string[], to: string): string => from.reduce((out, o) => out.split(o).join(to), s)

/** A page with X-ray added, its links kept inside the proxy, and any in-page rule against scripts or frames dropped. */
export function injectXray(html: string, from: string[], to: string): string {
  const out = replaceAll(html, from, to).replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '')
  const tag = `<script src="${XRAY_PATH}" defer></script>`
  if (/<head\b[^>]*>/i.test(out)) return out.replace(/<head\b[^>]*>/i, (m) => m + tag)
  if (/<html\b[^>]*>/i.test(out)) return out.replace(/<html\b[^>]*>/i, (m) => m + tag)
  return tag + out
}

/** A cookie that also works inside the frame: no domain of its own, and allowed from another site. */
export function frameCookie(cookie: string): string {
  const parts = cookie.split(';').map((p) => p.trim()).filter((p) => p && !/^(domain|samesite|secure)\b/i.test(p))
  return [...parts, 'SameSite=None', 'Secure'].join('; ')
}

/** The response headers the frame gets. */
export function frameHeaders(h: http.IncomingHttpHeaders, from: string[], to: string, page: boolean): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = { ...h }
  delete out['x-frame-options']
  delete out['content-security-policy']
  if (typeof out.location === 'string') out.location = replaceAll(out.location, from, to)
  if (Array.isArray(h['set-cookie'])) out['set-cookie'] = h['set-cookie'].map(frameCookie)
  if (page) {
    // The page is rewritten, so its length and packing change.
    delete out['content-length']
    delete out['content-encoding']
    delete out['transfer-encoding']
    delete out.etag
    // Lets X-ray sample which of the app's functions run, to find what runs every frame.
    out['document-policy'] = 'js-profiling'
  }
  return out
}

const unpack = (body: Buffer, encoding: string | undefined): Buffer => {
  const e = (encoding ?? '').toLowerCase()
  try {
    if (e === 'gzip' || e === 'x-gzip') return zlib.gunzipSync(body)
    if (e === 'deflate') return zlib.inflateSync(body)
    if (e === 'br') return zlib.brotliDecompressSync(body)
  } catch {
    // Not packed after all: use it as it came.
  }
  return body
}

const notAnswering = (target: string, why: string): string =>
  `<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;padding:32px;color:#444"><h3 style="margin:0 0 8px">Your app is not answering</h3><p>Agent Ship could not reach it at ${target}: ${why.replace(/[<>&]/g, '')}</p><p>It may still be starting, or it stopped. Reload in a moment.</p>`

/**
 * Starts a proxy in front of the app at `target`. `script` is what the proxy serves at XRAY_PATH.
 */
export async function startProxy(o: { target: string; script: string }): Promise<Running> {
  const target = new URL(o.target)
  const host = `${target.hostname}:${target.port}`
  const theirs = originsOf(target)
  let ours = ''
  // Requests are sent as if they came to the app directly: its host, and its own origin for any check against forged requests.
  const outgoing = (h: http.IncomingHttpHeaders): http.OutgoingHttpHeaders => {
    const out: http.OutgoingHttpHeaders = { ...h, host }
    for (const k of ['origin', 'referer'] as const) if (typeof h[k] === 'string') out[k] = replaceAll(h[k] as string, [ours], target.origin)
    return out
  }

  const server = http.createServer((req, res) => {
    if (req.url === XRAY_PATH) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
      res.end(o.script)
      return
    }
    const navigating = /text\/html/.test(req.headers.accept ?? '')
    const headers = outgoing(req.headers)
    // A page has to be read to add X-ray to it: ask for it unpacked (it is unpacked anyway if it comes packed).
    if (navigating) headers['accept-encoding'] = 'identity'
    const up = http.request({ hostname: target.hostname, port: target.port, method: req.method, path: req.url, headers }, (answer) => {
      const page = /text\/html/i.test(String(answer.headers['content-type'] ?? '')) && req.method !== 'HEAD' && answer.statusCode !== 204 && answer.statusCode !== 304
      const out = frameHeaders(answer.headers, theirs, ours, page)
      if (!page) {
        res.writeHead(answer.statusCode ?? 502, out)
        answer.pipe(res)
        return
      }
      const chunks: Buffer[] = []
      answer.on('data', (c: Buffer) => chunks.push(c))
      answer.on('end', () => {
        const html = injectXray(unpack(Buffer.concat(chunks), answer.headers['content-encoding'] as string | undefined).toString('utf8'), theirs, ours)
        const body = Buffer.from(html, 'utf8')
        res.writeHead(answer.statusCode ?? 200, { ...out, 'content-length': body.length })
        res.end(body)
      })
      answer.on('error', () => res.destroy())
    })
    up.on('error', (err) => {
      if (res.headersSent) return res.destroy()
      res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' })
      res.end(navigating ? notAnswering(target.origin, err.message) : '')
    })
    req.pipe(up)
  })

  // Live reload and anything else that upgrades: passed straight through, both ways.
  server.on('upgrade', (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
    const up = net.connect(Number(target.port), target.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`]
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i]
        let value = req.rawHeaders[i + 1]
        if (/^host$/i.test(name)) value = host
        else if (/^origin$/i.test(name)) value = replaceAll(value, [ours], target.origin)
        lines.push(`${name}: ${value}`)
      }
      up.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (head.length) up.write(head)
      up.pipe(socket)
      socket.pipe(up)
    })
    const end = (): void => {
      up.destroy()
      socket.destroy()
    }
    up.on('error', end)
    socket.on('error', end)
  })

  ours = await listen(server)
  return {
    url: ours,
    close: () => {
      server.closeAllConnections?.()
      server.close()
    }
  }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8'
}

/** Serves a folder as it is: a site with no server of its own. Nothing outside the folder is reachable. */
export async function serveStatic(dir: string): Promise<Running> {
  const root = path.resolve(dir)
  const server = http.createServer((req, res) => {
    let rel: string
    try {
      rel = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    } catch {
      rel = '/'
    }
    let file = path.resolve(root, `.${rel}`)
    if (file !== root && !file.startsWith(root + path.sep)) {
      res.writeHead(403).end()
      return
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
    if (!fs.existsSync(file)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found')
      return
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' })
    fs.createReadStream(file).pipe(res)
  })
  const url = await listen(server)
  return {
    url,
    close: () => {
      server.closeAllConnections?.()
      server.close()
    }
  }
}
