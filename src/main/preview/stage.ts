// Between an Electron app and the page that shows it. The app (electronHook.ts) connects here and sends its window;
// the page (stageClient.ts) is served from here. An address like any other app's, so everything that opens a
// project's app (App, the pictures and films in Launch, the tester) shows the real thing.
import crypto from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import { stagePage } from './stageClient'
import type { Running } from './xrayProxy'

export interface Stage extends Running {
  /** What the app's environment needs to find its way here. */
  key: string
  /** Resolves when the app shows its first window. */
  shown: Promise<void>
  send(m: unknown): void
}

const listen = (s: net.Server | http.Server): Promise<number> =>
  new Promise((resolve, reject) => {
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => resolve((s.address() as net.AddressInfo).port))
  })

const same = (a: unknown, b: string): boolean => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

export async function openStage(onSound: (on: boolean) => void = () => undefined): Promise<Stage> {
  const token = crypto.randomBytes(24).toString('hex')
  let app: net.Socket | null = null
  let muted = ''
  /** The window and its picture as they are now, for a page that opens later. */
  let win = ''
  let frame = ''
  const pages = new Map<http.ServerResponse, { owed: boolean }>()
  let resolve: () => void = () => undefined
  const shown = new Promise<void>((r) => (resolve = r))

  const give = (res: http.ServerResponse, line: string): boolean => res.write(`data: ${line}\n\n`)
  const giveFrame = (): void => {
    for (const [res, at] of pages) {
      // A page that is behind gets the newest picture when it has caught up, not every one in between.
      if (res.writableNeedDrain) at.owed = true
      else give(res, frame)
    }
  }
  const hear = (line: string): void => {
    const kind = /^\{"t":"(\w+)"/.exec(line)?.[1]
    if (kind === 'frame') {
      frame = line
      return giveFrame()
    }
    if (kind === 'sound') return onSound((JSON.parse(line) as { on: boolean }).on)
    if (kind === 'win') {
      win = line
      resolve()
    }
    if (kind === 'none') win = frame = ''
    for (const res of pages.keys()) give(res, line)
  }

  const door = net.createServer((s) => {
    s.setEncoding('utf8')
    s.on('error', () => undefined)
    const parts: string[] = []
    let known = false
    s.on('data', (d: string) => {
      // A picture comes in many pieces: they are joined once, at its end.
      let from = 0
      for (let i = d.indexOf('\n'); i >= 0; i = d.indexOf('\n', from)) {
        parts.push(d.slice(from, i))
        const line = parts.join('')
        parts.length = 0
        from = i + 1
        if (known) hear(line)
        else {
          try {
            known = same((JSON.parse(line) as { token?: unknown }).token, token)
          } catch {
            known = false
          }
          if (!known) return void s.destroy()
          // The newest one: the app was started again by its own tools.
          app?.destroy()
          app = s
          if (muted) s.write(muted)
        }
      }
      parts.push(d.slice(from))
      if (!known && parts.join('').length > 500) s.destroy()
    })
    s.on('close', () => app === s && (app = null))
  })

  const send = (m: unknown): void => {
    const line = `${JSON.stringify(m)}\n`
    if ((m as { t?: string }).t === 'mute') muted = line
    app?.write(line)
  }

  const server = http.createServer((req, res) => {
    const [, given, what] = (req.url ?? '').split('?')[0].split('/')
    if (!same(given, token)) return void res.writeHead(404).end()
    if (req.method === 'GET' && !what) return void res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end(stagePage())
    if (req.method === 'GET' && what === 'live') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      const at = { owed: false }
      pages.set(res, at)
      res.on('close', () => pages.delete(res))
      res.on('drain', () => {
        if (!at.owed) return
        at.owed = false
        give(res, frame)
      })
      res.write(':\n\n')
      if (win) give(res, win)
      if (frame) give(res, frame)
      return
    }
    if (req.method === 'POST' && what === 'do') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (d: string) => {
        body += d
        if (body.length > 5_000_000) req.destroy()
      })
      req.on('end', () => {
        try {
          for (const m of JSON.parse(body) as unknown[]) send(m)
          res.writeHead(204).end()
        } catch {
          res.writeHead(400).end()
        }
      })
      return
    }
    res.writeHead(404).end()
  })
  const [inside, outside] = await Promise.all([listen(door), listen(server)])
  return {
    url: `http://127.0.0.1:${outside}/${token}/`,
    key: `${inside} ${token}`,
    shown,
    send,
    close: () => {
      app?.destroy()
      door.close()
      server.close()
      server.closeAllConnections()
    }
  }
}
