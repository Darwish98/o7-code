// Checks App with a desktop app: a small Electron project runs for real inside o7 Code, takes clicks, keys and
// a choice from a list, opens a second window, and is gone when it is closed. No agent, no usage.
//   npm run build && node scripts/checks/smoke-electron.mjs     (SHOTS=<folder> keeps pictures)
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-electron-'))
const app = path.join(dir, 'notes')
const PORT = 9391
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
const check = (ok, what) => {
  console.log(`${ok ? '  ok ' : ' FAIL'}  ${what}`)
  if (!ok) failures++
}

const put = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(app, name)), { recursive: true })
  fs.writeFileSync(path.join(app, name), text)
}
const electronDir = path.join(root, 'node_modules', 'electron')
put('package.json', JSON.stringify({ name: 'notes', main: 'main.js', scripts: { start: 'node start.cjs electron' }, devDependencies: { electron: '*' } }))
put('start.cjs', `process.exitCode = require('child_process').spawnSync(require('electron'), ['.'], { stdio: 'inherit' }).status`)
put(
  'main.js',
  `const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('fs')
const log = (l) => fs.appendFileSync(__dirname + '/seen.txt', l + '\\n')
app.setPath('userData', __dirname + '/data')
app.whenReady().then(() => {
  const w = new BrowserWindow({ width: 640, height: 460, x: 50, y: 60, webPreferences: { preload: __dirname + '/preload.js' } })
  w.loadFile('index.html')
  ipcMain.on('log', (_e, l) => log(l))
  ipcMain.on('second', () => new BrowserWindow({ width: 300, height: 200 }).loadFile('second.html'))
  setTimeout(() => log('place ' + w.getPosition() + ' ' + w.isVisible()), 500)
  log('env ' + (process.env.NODE_OPTIONS || 'clean'))
})
app.on('window-all-closed', () => (log('quit'), app.quit()))
`
)
put('preload.js', `const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('api', { log: (l) => ipcRenderer.send('log', l), second: () => ipcRenderer.send('second') })`)
put('second.html', '<!doctype html><title>Second</title><h2>Second</h2>')
put(
  'index.html',
  `<!doctype html><meta charset="utf-8"><title>Notes</title><style>body{margin:0}body>*{position:absolute;left:20px;width:200px;height:30px;box-sizing:border-box}</style>
<input id="i" style="top:20px"><select id="s" style="top:70px"><option>One<option>Two<option>Three</select><button id="b" style="top:120px">Second</button>
<script>i.oninput=()=>api.log('text '+i.value);s.onchange=()=>api.log('list '+s.value);b.onclick=()=>api.second()</script>`
)
fs.mkdirSync(path.join(app, 'node_modules'))
fs.symlinkSync(electronDir, path.join(app, 'node_modules', 'electron'), 'junction')
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: app })
const fake = path.join(dir, 'fake.cjs')
fs.writeFileSync(fake, "process.stdout.write(process.argv[2] === 'agents' ? '[]' : '{}')")

const exe = path.join(electronDir, 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const child = spawn(exe, [root, '--disable-features=CalculateNativeWinOcclusion', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(dir, 'data')}`], {
  env: { ...process.env, AGENT_SHIP_PORT: '4791', AGENT_SHIP_SKIP_HOOKS: '1', AGENT_SHIP_CLAUDE_CMD: JSON.stringify([process.execPath, fake]) },
  stdio: 'ignore'
})
const seen = () => (fs.existsSync(path.join(app, 'seen.txt')) ? fs.readFileSync(path.join(app, 'seen.txt'), 'utf8') : '')
const until = async (test, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const v = await test()
    if (v) return v
  }
  return null
}

try {
  const url = await until(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`).catch(() => null))?.json())?.find((t) => t.type === 'page')?.webSocketDebuggerUrl, 30_000)
  const ws = new WebSocket(url)
  await new Promise((r) => (ws.onopen = r))
  let seq = 0
  const waiting = new Map()
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    waiting.get(d.id)?.(d.result)
  }
  const cmd = (method, params = {}, sessionId) => new Promise((r) => (waiting.set(++seq, r), ws.send(JSON.stringify({ id: seq, method, params, sessionId }))))
  const js = async (expression) => (await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))?.result?.value
  const shot = async (name) => {
    if (!process.env.SHOTS) return
    fs.mkdirSync(process.env.SHOTS, { recursive: true })
    fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), Buffer.from((await cmd('Page.captureScreenshot')).data, 'base64'))
  }
  await until(() => js(`Boolean(window.agentShip && document.querySelector('.rail-btn'))`))
  await js(`localStorage.setItem('agentship.xray', 'off'); window.agentShip.addProjectPath(${JSON.stringify(app)}).then(() => location.reload())`)
  await sleep(1500)
  await until(() => js(`[...document.querySelectorAll('.rail-btn')].some((b) => /App/.test(b.textContent) && !b.disabled)`))
  await js(`[...document.querySelectorAll('.rail-btn')].find((b) => /App/.test(b.textContent)).click()`)
  check(await until(() => js(`Boolean(document.querySelector('.ap-frame'))`), 40_000), 'the app opens in App')
  check(await until(() => /place 50,60 true/.test(seen())), 'the app believes its window is where it put it, and shown')
  check(/env clean/.test(seen()), 'what the app starts itself is not held')

  // Where the window is on o7 Code's screen: in the middle of the frame, its own size, under a 32px bar.
  const box = JSON.parse(await js(`JSON.stringify(document.querySelector('.ap-frame').getBoundingClientRect())`))
  const live = await js(`document.querySelector('.ap-frame').src.split('#')[0]`)
  const reader = (await fetch(`${live}live`)).body.getReader()
  let text = ''
  while (!/"t":"win".*\n/.test(text) || !text.includes('"t":"frame"')) text += Buffer.from((await reader.read()).value).toString()
  const win = JSON.parse(/data: (\{"t":"win".*)/.exec(text)[1])
  await reader.cancel()
  check(win.framed && win.title === 'Notes' && win.width > 580, 'its window has a bar with its name')
  check((await fetch(live.replace(/\/\w{48}\//, '/wrong/'))).status === 404, 'its address cannot be guessed')
  // Clicked once a person could see it: a busy computer draws it later.
  const drawn = async () => {
    const frame = (await cmd('Target.getTargets')).targetInfos.find((t) => t.type === 'iframe')
    const { sessionId } = frame ? await cmd('Target.attachToTarget', { targetId: frame.targetId, flatten: true }) : {}
    return sessionId && (await cmd('Runtime.evaluate', { expression: `document.body.dataset.ready === '1'` }, sessionId))?.result?.value
  }
  check(await until(drawn, 20_000), 'its window is drawn')
  await sleep(300)
  const at = { x: box.x + (box.width - win.width) / 2, y: box.y + (box.height - win.height - 32) / 2 }
  const click = async (x, y) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
  }
  const inApp = (x, y) => click(at.x + x, at.y + 32 + y)

  await inApp(100, 35)
  for (const c of 'Hej å') {
    await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c })
    await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: c })
  }
  check(await until(() => /text Hej å\n/.test(seen())), 'typing reaches it')
  await inApp(100, 85)
  await sleep(600)
  await shot('electron-list')
  await inApp(60, 146)
  check(await until(() => /list Two/.test(seen())), 'a choice from a list reaches it')
  await inApp(100, 135)
  await sleep(1500)
  await shot('electron-second')
  // The second window is on top, with a row of two above it: closing it shows the first again.
  const again = await fetch(`${live}do`, { method: 'POST', body: JSON.stringify([{ t: 'close' }]) })
  await sleep(700)
  check(again.status === 204 && !/quit/.test(seen()), 'closing its second window leaves the first')
  await shot('electron-back')
  await click(at.x + win.width - 23, at.y + 16)
  check(await until(() => js(`/You closed the app/.test(document.querySelector('.ap-error')?.innerText ?? '')`)), 'its own close button closes it, and App says so')
  await js(`[...document.querySelectorAll('.ap-error button')].find((b) => /Open it again/.test(b.textContent)).click()`)
  check(await until(() => js(`Boolean(document.querySelector('.ap-frame'))`), 20_000), 'and it opens again')
  const was = seen().length
  await js(`document.querySelector('.pm-close').click()`)
  await sleep(4000)
  const list = process.platform === 'win32' ? spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | % CommandLine`], { encoding: 'utf8' }).stdout : spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).stdout
  check(seen().length >= was && !list.includes(path.join('notes', 'data')), 'leaving App stops it')
} catch (err) {
  check(false, `ran to the end: ${err.stack ?? err}`)
} finally {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGTERM')
  await sleep(500)
  // The link first: only it goes, never what it points at.
  fs.rmdirSync(path.join(app, 'node_modules', 'electron'))
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
console.log(failures ? `${failures} failed` : 'all passed')
process.exit(failures ? 1 : 0)
