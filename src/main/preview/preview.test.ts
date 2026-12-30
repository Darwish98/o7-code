import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { failureOf, previewBlocker, progressLine, startHint, startPreview, stopLeftoverPreviews, stopPreview } from './preview'

// A small Vite app whose packages are this repository's own, linked in one by one, so the preview runs
// a real dev server without installing anything.
const here = path.resolve(__dirname, '..', '..', '..')
const app = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-preview-'))

function linkPackages(): void {
  const from = path.join(here, 'node_modules')
  const to = path.join(app, 'node_modules')
  fs.mkdirSync(to)
  for (const name of fs.readdirSync(from)) {
    if (name.startsWith('.')) continue
    fs.symlinkSync(path.join(from, name), path.join(to, name), process.platform === 'win32' ? 'junction' : 'dir')
  }
}

afterAll(async () => {
  // At once, not after the grace a closing pane gets: the folder goes next, and a running server holds it.
  stopPreview('demo', 0)
  await new Promise((r) => setTimeout(r, 500))
  // Remove the links themselves, never what they point at.
  const nm = path.join(app, 'node_modules')
  for (const name of fs.existsSync(nm) ? fs.readdirSync(nm) : []) {
    const p = path.join(nm, name)
    if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p)
  }
  // Only once no link is left, so nothing can be removed through one.
  if (!fs.existsSync(nm) || fs.readdirSync(nm).every((n) => !fs.lstatSync(path.join(nm, n)).isSymbolicLink())) fs.rmSync(app, { recursive: true, force: true })
})

describe('the live preview', () => {
  it('says why a project cannot be previewed', () => {
    expect(previewBlocker(app)).toMatch(/doesn't know how to start/)
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', dependencies: { react: '19' } }))
    expect(previewBlocker(app)).toMatch(/doesn't know how to start/)
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', dependencies: { react: '19' }, devDependencies: { vite: '7' } }))
    expect(previewBlocker(app)).toMatch(/npm install/)
  })

  it("runs the app's own dev server with every element tagged, and the overlay added", async () => {
    linkPackages()
    fs.mkdirSync(path.join(app, 'src'))
    fs.writeFileSync(path.join(app, 'index.html'), '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>')
    fs.writeFileSync(path.join(app, 'vite.config.mjs'), "export default { esbuild: { jsx: 'automatic' } }\n")
    fs.writeFileSync(path.join(app, 'src', 'main.tsx'), "import { createRoot } from 'react-dom/client'\nimport { App } from './App'\ncreateRoot(document.getElementById('root')!).render(<App />)\n")
    fs.writeFileSync(path.join(app, 'src', 'App.tsx'), 'export const App = () => (\n  <main>\n    <h1>Spent this month</h1>\n  </main>\n)\n')

    const r = await startPreview('demo', app)
    expect(r).toMatchObject({ ok: true })
    if (!r.ok) return
    const html = await (await fetch(r.url)).text()
    expect(html).toContain('/@agentship-xray')
    const code = await (await fetch(new URL('/src/App.tsx', r.url))).text()
    expect(code).toContain('"data-xray": "src/App.tsx:3"')
    const overlay = await (await fetch(new URL('/@agentship-xray', r.url))).text()
    expect(overlay).toContain('agentship-xray')
    // The project's own files are as they were.
    expect(fs.readFileSync(path.join(app, 'src', 'App.tsx'), 'utf8')).not.toContain('data-xray')
    // Asking again gives the same running app.
    expect(await startPreview('demo', app)).toEqual(r)
    // Closed and reopened at once (React mounts a pane twice in development): still the same app, no second server.
    stopPreview('demo')
    expect(await startPreview('demo', app)).toEqual(r)
  }, 90_000)

  it('runs any other app by its recipe, behind a proxy that adds X-ray to its pages', async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-anyapp-'))
    // Someone else's page on the first port it would pick, on every address: Windows would let the app listen there too.
    const stranger = http.createServer((_q, s) => s.end('not yours'))
    await new Promise<void>((r) => stranger.once('error', () => r()).listen(5300, () => r()))
    try {
      // A hand-written server that reads PORT, the way most do.
      fs.writeFileSync(path.join(other, 'server.js'), "require('http').createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY' }); s.end('<html><head></head><body><h1>Orders</h1></body></html>') }).listen(Number(process.env.PORT), '127.0.0.1')\n")
      fs.writeFileSync(path.join(other, 'package.json'), JSON.stringify({ name: 'orders', scripts: { start: 'node server.js' } }))
      const r = await startPreview('any', other)
      expect(r).toMatchObject({ ok: true, via: 'Node app' })
      if (!r.ok) return
      const res = await fetch(r.url, { headers: { accept: 'text/html' } })
      expect(res.headers.get('x-frame-options')).toBeNull()
      const html = await res.text()
      expect(html).toContain('<h1>Orders</h1>')
      expect(html).toContain('/__agentship/xray.js')
      expect(await (await fetch(new URL('/__agentship/xray.js', r.url))).text()).toContain('agentship-xray')
    } finally {
      stranger.close()
      stopPreview('any', 0)
      await new Promise((r) => setTimeout(r, 500))
      fs.rmSync(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  }, 90_000)

  it('serves a site with no server from its files', async () => {
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-site-'))
    try {
      fs.writeFileSync(path.join(site, 'index.html'), '<!doctype html><html><head><title>Hi</title></head><body>Hello</body></html>')
      const r = await startPreview('site', site)
      expect(r).toMatchObject({ ok: true, via: 'Static site' })
      if (r.ok) expect(await (await fetch(r.url, { headers: { accept: 'text/html' } })).text()).toContain('/__agentship/xray.js')
    } finally {
      stopPreview('site', 0)
      fs.rmSync(site, { recursive: true, force: true })
    }
  })

  it('says a broken recipe is the thing to fix, with what the app said', async () => {
    const broken = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-broken-'))
    try {
      fs.mkdirSync(path.join(broken, '.o7'))
      fs.writeFileSync(path.join(broken, '.o7', 'run.json'), JSON.stringify({ command: 'node -e "console.error(\'Error: no database\'); process.exit(3)"', env: { PORT: '{port}' } }))
      const r = await startPreview('broken', broken)
      expect(r).toMatchObject({ ok: false, fix: 'recipe' })
      if (!r.ok) expect(r.error).toMatch(/exit 3.*no database/)
      fs.writeFileSync(path.join(broken, '.o7', 'run.json'), '{ not json')
      expect(await startPreview('broken', broken)).toMatchObject({ ok: false, fix: 'recipe' })
    } finally {
      stopPreview('broken', 0)
      fs.rmSync(broken, { recursive: true, force: true })
    }
  }, 30_000)

  it('stops, at the next launch, an app server a crash left running, and nothing else', async () => {
    const ledger = path.join(os.tmpdir(), `agentship-ledger-${process.pid}.json`)
    const { spawn } = await import('node:child_process')
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    // What Try it started before the crash (noted with its start time), and an unrelated process.
    const since = Date.now()
    const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true })
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true })
    try {
      fs.writeFileSync(ledger, JSON.stringify([{ pid: left.pid, since }]))
      expect(await stopLeftoverPreviews(ledger)).toBeGreaterThanOrEqual(1)
      for (let i = 0; i < 50 && alive(left.pid!); i++) await new Promise((r) => setTimeout(r, 100))
      expect(alive(left.pid!)).toBe(false)
      expect(alive(other.pid!)).toBe(true)
      // Nothing is noted any more.
      expect(JSON.parse(fs.readFileSync(ledger, 'utf8'))).toEqual([])
      // An id the system gave to a later process is not ours: it is left alone.
      fs.writeFileSync(ledger, JSON.stringify([{ pid: other.pid, since: since - 60_000 }]))
      await stopLeftoverPreviews(ledger)
      expect(alive(other.pid!)).toBe(true)
    } finally {
      for (const p of [left, other]) {
        try {
          process.kill(p.pid!)
        } catch {
          // Already stopped.
        }
      }
      fs.rmSync(ledger, { force: true })
    }
  }, 60_000)

  it('says what went wrong in a line, not the stack trace under it', () => {
    const said = 'VITE v8.3.6\nerror when starting dev server:\nError: listen EADDRINUSE: address already in use 127.0.0.1:5280\n    at Server.setupListenHandle [as _listen2] (node:net:1940:16)\n    at async startServer (file:///x/node.js:25069:30)\n'
    expect(failureOf(said)).toBe('Error: listen EADDRINUSE: address already in use 127.0.0.1:5280')
    expect(failureOf('    at a (b.js:1:1)\n    at c (d.js:2:2)\n')).toBe('')
    expect(failureOf('Something odd happened\n    at a (b.js:1:1)')).toBe('Something odd happened')
    // A library whose name has "error" in it is not the error; the compiler's own error line is.
    expect(failureOf('   Downloaded serde_path_to_error v0.1.20\n   Compiling windows-sys v0.59.0\nerror: linker `cc` not found\nerror: could not compile `shop`')).toBe('error: linker `cc` not found')
  })

  it('says plainly when the program is missing, or the project has not installed its packages', () => {
    expect(startHint('php -S 127.0.0.1:5300', "'php' is not recognized as an internal or external command,")).toMatch(/"php" is not installed/)
    expect(startHint('go run .', '/bin/sh: go: command not found')).toMatch(/"go" is not installed/)
    // bundle is there; the project's gems are not.
    expect(startHint('bundle exec rackup', 'bundler: command not found: rackup')).toMatch(/run bundle install/)
    expect(startHint('python manage.py runserver', "ModuleNotFoundError: No module named 'django'")).toMatch(/no django/)
    expect(startHint('npm run dev', "Error: Cannot find module 'express'")).toMatch(/npm install/)
    expect(startHint('npm run dev', "Error: Cannot find module './routes'")).toBeNull()
    expect(startHint('cargo run', 'error: linker `cc` not found')).toBeNull()
  }, 90_000)
})

describe('what a starting app says it is doing', () => {
  it('shows the last real line, without colour codes, timestamps or log levels', () => {
    const said = '\x1b[32m2026-12-10T10:00:01.123Z  INFO\x1b[0m starting build\r\n   Compiling leptos v0.7.2\n\n'
    expect(progressLine(said)).toBe('Compiling leptos v0.7.2')
    expect(progressLine('2026-12-10T10:00:02Z INFO ✅ success\n')).toBe('✅ success')
    expect(progressLine('-----\n')).toBe('')
    expect(progressLine('x'.repeat(200))).toHaveLength(90)
  })
})
