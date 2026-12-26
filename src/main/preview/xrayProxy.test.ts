import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { frameCookie, injectXray, serveStatic, startProxy, XRAY_PATH, type Running } from './xrayProxy'

const open: { close(): void }[] = []
afterEach(() => {
  for (const s of open.splice(0)) s.close()
})

/** An app the way real ones answer: packed pages, frame rules, cookies, redirects to its own port, live reload. */
async function app(): Promise<{ url: string; port: number; seen: http.IncomingHttpHeaders[] }> {
  const seen: http.IncomingHttpHeaders[] = []
  let port = 0
  const server = http.createServer((req, res) => {
    seen.push(req.headers)
    if (req.url === '/old') {
      res.writeHead(302, { location: `http://localhost:${port}/new` }).end()
      return
    }
    if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end('console.log(1)')
      return
    }
    const html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="frame-ancestors 'none'"><title>Shop</title></head><body><a href="http://127.0.0.1:${port}/cart">Cart</a></body></html>`
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-encoding': 'gzip',
      'x-frame-options': 'DENY',
      'content-security-policy': "frame-ancestors 'none'",
      'set-cookie': ['session=abc; Path=/; HttpOnly; SameSite=Lax; Domain=localhost']
    })
    res.end(zlib.gzipSync(html))
  })
  server.on('upgrade', (req, socket: net.Socket) => {
    seen.push(req.headers)
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.on('data', (d) => socket.write(`echo:${d}`))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as net.AddressInfo).port
  open.push({ close: () => (server.closeAllConnections(), server.close()) })
  return { url: `http://127.0.0.1:${port}`, port, seen }
}

const get = (url: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
  new Promise((resolve, reject) => {
    http
      .get(url, { headers }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
      })
      .on('error', reject)
  })

const proxied = async (target: string): Promise<Running> => {
  const p = await startProxy({ target, script: 'window.__xray = 1' })
  open.push(p)
  return p
}

describe('the proxy in front of any app', () => {
  it('adds X-ray to every page, unpacked, and lets it show inside the frame', async () => {
    const a = await app()
    const p = await proxied(a.url)
    const page = await get(`${p.url}/`, { accept: 'text/html' })
    expect(page.status).toBe(200)
    expect(page.body).toContain(`<head><script src="${XRAY_PATH}" defer></script>`)
    expect(page.body).toContain('<title>Shop</title>')
    // Nothing forbids the frame any more, in the headers or in the page.
    expect(page.headers['x-frame-options']).toBeUndefined()
    expect(page.headers['content-security-policy']).toBeUndefined()
    expect(page.body).not.toMatch(/Content-Security-Policy/i)
    expect(page.headers['content-encoding']).toBeUndefined()
    expect(Number(page.headers['content-length'])).toBe(Buffer.byteLength(page.body))
    expect(page.headers['document-policy']).toBe('js-profiling')
    // Links to the app's own port stay inside the proxy.
    expect(page.body).toContain(`href="${p.url}/cart"`)
    // The cookie works inside the frame.
    expect(page.headers['set-cookie']).toEqual(['session=abc; Path=/; HttpOnly; SameSite=None; Secure'])
    // The app saw a request for itself, from itself.
    expect(a.seen.at(-1)!.host).toBe(`127.0.0.1:${a.port}`)
  })

  it('serves its own script, passes everything else through untouched, and keeps redirects inside', async () => {
    const a = await app()
    const p = await proxied(a.url)
    expect((await get(`${p.url}${XRAY_PATH}`)).body).toBe('window.__xray = 1')
    const js = await get(`${p.url}/app.js`)
    expect(js.body).toBe('console.log(1)')
    expect(js.headers['document-policy']).toBeUndefined()
    const moved = await get(`${p.url}/old`)
    expect(moved.status).toBe(302)
    expect(moved.headers.location).toBe(`${p.url}/new`)
  })

  it('sends the origin as the app expects it, so its checks against forged requests pass', async () => {
    const a = await app()
    const p = await proxied(a.url)
    await get(`${p.url}/app.js`, { origin: p.url, referer: `${p.url}/form` })
    expect(a.seen.at(-1)!.origin).toBe(a.url)
    expect(a.seen.at(-1)!.referer).toBe(`${a.url}/form`)
  })

  it('passes live-reload connections through, both ways', async () => {
    const a = await app()
    const p = await proxied(a.url)
    const port = Number(new URL(p.url).port)
    const reply = await new Promise<string>((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.write(`GET /hmr HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: ${p.url}\r\n\r\n`)
      })
      let got = ''
      s.on('data', (d) => {
        got += d.toString()
        if (got.includes('101') && !got.includes('echo:')) s.write('ping')
        if (got.includes('echo:ping')) {
          s.destroy()
          resolve(got)
        }
      })
      s.on('error', reject)
    })
    expect(reply).toContain('101 Switching Protocols')
    expect(reply).toContain('echo:ping')
    expect(a.seen.at(-1)!.origin).toBe(a.url)
  })

  it('says the app is not answering, instead of a blank frame, when it is down', async () => {
    const p = await proxied('http://127.0.0.1:1')
    const page = await get(`${p.url}/`, { accept: 'text/html' })
    expect(page.status).toBe(502)
    expect(page.body).toContain('Your app is not answering')
  })
})

describe('a site with no server', () => {
  it('is served from its folder, and nothing outside it is reachable', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-static-'))
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Hi</h1>')
    fs.writeFileSync(path.join(os.tmpdir(), 'agentship-secret.txt'), 'secret')
    const s = await serveStatic(dir)
    open.push(s)
    const home = await get(`${s.url}/`)
    expect(home.body).toBe('<h1>Hi</h1>')
    expect(home.headers['content-type']).toMatch(/text\/html/)
    expect((await get(`${s.url}/..%2fagentship-secret.txt`)).status).not.toBe(200)
    expect((await get(`${s.url}/missing.png`)).status).toBe(404)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('pieces of the rewrite', () => {
  it('adds the script even to a page with no head', () => {
    expect(injectXray('<p>hi</p>', [], '')).toBe(`<script src="${XRAY_PATH}" defer></script><p>hi</p>`)
  })
  it('makes a cookie usable inside the frame', () => {
    expect(frameCookie('a=1; Secure; SameSite=Strict')).toBe('a=1; SameSite=None; Secure')
  })
})
