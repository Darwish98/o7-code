// End-to-end check of the demo video and the picture in Launch against the REAL Electron app (needs `npm run build` first).
// Isolated: its own user-data dir, a throwaway git repo holding a plan and a plain HTML app, and a FAKE `claude`
// CLI, so no tokens are spent.
//
// The stand-in filmmaker first writes a film that breaks and asks the network for something. o7 Code must see
// both, send it back with pictures, film the repaired one (sample-film/) and play it. Then a change, Stop, and
// going back. The same for the picture to share.
//
//   npm run build && node scripts/checks/smoke-film.mjs        FILM_OUT=file.mp4 keeps the video
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const CDP_PORT = 9341
const HOOK_PORT = 8991

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-film-'))
const userData = path.join(tmp, 'userdata')
const project = path.join(tmp, 'corner-shop')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(path.join(project, 'planning'), { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim()
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'smoke')
git('config', 'user.email', 'smoke@example.com')
fs.writeFileSync(path.join(project, 'index.html'), '<!doctype html><title>Corner Shop</title><body style="margin:0;background:#f6f4ef"><h1 style="color:#e4572e">Bread, still warm</h1></body>')
fs.writeFileSync(path.join(project, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="5"/></svg>')
fs.writeFileSync(path.join(project, 'planning', 'PLAN.md'), '# Plan\n\n- [ ] 1. **Shop page.** A page with a buy button.\n      Needs: none\n      Covers: none\n')
git('add', '-A')
git('commit', '-q', '-m', 'init')
fs.writeFileSync(path.join(userData, 'shipyard.json'), JSON.stringify([{ id: 'shop1', name: 'corner-shop', path: project }]))

// The stand-in filmmaker: a broken film, then the sample, then the sample again with another ending.
const asked = path.join(tmp, 'asked.jsonl')
const fake = path.join(tmp, 'fake-claude.cjs')
fs.writeFileSync(
  fake,
  `const fs = require('fs')
const path = require('path')
const a = process.argv.slice(2)
if (a[0] === 'agents') { process.stdout.write('[]'); process.exit(0) }
let input = ''
process.stdin.on('data', (d) => (input += d))
process.stdin.on('end', async () => {
  const at = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : '' }
  const sample = fs.readFileSync(${JSON.stringify(path.join(here, 'sample-film', 'index.html'))}, 'utf8')
  const film = process.cwd().includes('films')
  const picture = process.cwd().includes('pictures')
  if (film) {
    fs.appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ prompt: input, args: a, files: fs.readdirSync('.', { recursive: true }).map(String) }) + '\\n')
    if (input.includes('Never finish')) await new Promise((r) => setTimeout(r, 60000))
    if (input.startsWith('Make the demo video')) fs.writeFileSync('index.html', sample.replace('<script src="film.js">', '<img src="https://example.com/logo.png"><script src="film.js">').replace("words('#n1', t, 0.6)", "words('#nothing-here', t, 0.6)"))
    else if (input.startsWith('Here is your film')) fs.writeFileSync('index.html', sample)
    else fs.writeFileSync('index.html', fs.readFileSync('index.html', 'utf8').replace('Yours is behind the counter.', 'Open at seven.').replace("id: 'name', length: 2.6", "id: 'name', length: 1.6"))
  }
  if (picture) {
    fs.appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ prompt: input, args: a, files: fs.readdirSync('.', { recursive: true }).map(String) }) + '\\n')
    const page = (inside) => '<!doctype html><style>body{margin:0;width:1200px;height:630px;overflow:hidden;background:#e4572e;color:#fff6ec;font-family:Georgia}h1{font-size:90px;margin:0;padding:60px}img{position:absolute;right:0;top:120px;width:640px}</style>' + inside
    if (input.startsWith('Design the picture')) fs.writeFileSync('index.html', page('<h1>Corner Shop</h1><img src="assets/not-there.png"><div style="position:absolute;top:0;width:1500px;height:9px"></div>').replace('overflow:hidden;', ''))
    else if (input.startsWith('Here is your picture')) fs.writeFileSync('index.html', page('<h1>Corner Shop</h1><img src="shots/app-wide.jpg">'))
    else fs.writeFileSync('index.html', fs.readFileSync('index.html', 'utf8').replace('#e4572e', '#1f6f5c'))
  }
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: at('--session-id') || at('--resume'), total_cost_usd: film ? 0.5 : picture ? 0.2 : 0, usage: { input_tokens: 10, output_tokens: 5 } }))
})
`
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
const check = (ok, what) => {
  console.log(`${ok ? '  ok ' : ' FAIL'}  ${what}`)
  if (!ok) failures++
}

const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const child = spawn(electron, [root, '--disable-features=CalculateNativeWinOcclusion', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userData}`], {
  env: { ...process.env, AGENT_SHIP_PORT: String(HOOK_PORT), AGENT_SHIP_SKIP_HOOKS: '1', AGENT_SHIP_CLAUDE_CMD: JSON.stringify([process.execPath, fake]) },
  stdio: 'ignore'
})
const killApp = () => {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGTERM')
}

async function cdpTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page.webSocketDebuggerUrl
    } catch {
      /* not up yet */
    }
    await sleep(500)
  }
  throw new Error('Electron never exposed a CDP page')
}

try {
  const ws = new WebSocket(await cdpTarget())
  await new Promise((r) => (ws.onopen = r))
  let seq = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg)
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, (msg) => (msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)))
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
    return r.result.value
  }
  const until = async (expression, ms = 20_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await evalJs(expression)) return true
    return false
  }
  const clickText = (selector, text) =>
    evalJs(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.includes(${JSON.stringify(text)})); if (!el || el.disabled) return false; el.click(); return true })()`)
  const write = (words) =>
    evalJs(`(() => { const i = document.querySelector('.lf-bar input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(words)}); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  const video = `(() => { const v = document.querySelector('.lf video'); return v && v.readyState >= 1 ? { w: v.videoWidth, h: v.videoHeight, s: Math.round(v.duration * 10) / 10, error: v.error && v.error.message } : null })()`
  const calls = () => (fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
  const films = path.join(userData, 'films', 'shop1')

  await until(`document.readyState === 'complete' && document.body.innerText.includes('corner-shop')`)
  await clickText('button.fl-proj', 'corner-shop')
  await sleep(500)
  check(await clickText('.rail-btn', 'Launch'), 'opened Launch from the rail')
  check(await until(`document.querySelector('.lf-foot')?.textContent.includes('Never more than $')`), 'the most it may use is said before anything starts')
  await write('Show the bread')
  await sleep(150)
  check(await clickText('.lf button', 'Make the video'), 'asked for the video')

  check(await until(`document.querySelector('.lf-now b') !== null && document.querySelector('.lf-screen img')?.src.startsWith('data:image/jpeg')`, 60_000), 'each frame shows as it is filmed')
  const [first, look] = calls()
  check(first.prompt.includes('Show the bread') && first.prompt.includes('corner-shop'), 'the filmmaker was told what to show and where the code is')
  check(['film.js', 'brief.md', 'logo.svg'].every((f) => first.files.some((x) => x.endsWith(f))), 'it had the kit, the brief and the logo')
  check(first.files.some((f) => f.endsWith('app-wide.jpg')) && first.files.some((f) => f.endsWith('app-phone.jpg')), 'and pictures of the running app')
  const list = first.args.slice(first.args.indexOf('--allowedTools') + 1)
  check(!list.some((t) => /^(Bash|Web|mcp__)/.test(t)) && first.args.includes('acceptEdits'), 'it may write in its folder, and run nothing')
  check(look.args.includes('--resume') && look.files.filter((f) => /stills.at-.*\.jpg$/.test(f)).length >= 6, 'it was shown pictures of its own film')
  check(look.prompt.includes('#nothing-here') && look.prompt.includes('https://example.com/logo.png'), 'and told what broke, and what it may not load')

  check(await until(video, 90_000), 'the video plays in Launch')
  const v1 = await evalJs(video)
  check(v1.w === 1920 && v1.h === 1080 && v1.s === 10.4 && !v1.error, `it is 1080p and as long as the film (${JSON.stringify(v1)})`)
  check(await evalJs(`document.querySelector('.lf-foot').textContent.includes('$1.00 used')`), 'what it used is said')
  check(git('status', '--porcelain') === '', 'the project was not touched')
  if (process.env.FILM_OUT) fs.copyFileSync(path.join(films, 'film.mp4'), process.env.FILM_OUT)
  if (process.env.SHOT_OUT) {
    await sleep(500)
    fs.writeFileSync(process.env.SHOT_OUT, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }

  await write('Never finish')
  await sleep(150)
  await clickText('.lf button', 'Change it')
  check(await until(`document.querySelector('.lf-steps') !== null`), 'a change starts')
  await sleep(1500)
  await clickText('.lf button', 'Stop')
  check(await until(`(${video})?.s === 10.4 && !document.querySelector('.lf-steps')`), 'Stop leaves the video there was')

  await write('A shorter ending')
  await sleep(150)
  await clickText('.lf button', 'Change it')
  check(await until(`(${video})?.s === 9.4`, 60_000), 'a change in words makes a new version')
  check(await clickText('.lf-foot button', 'Other version') && (await until(`(${video})?.s === 10.4`)), 'and the one before it comes back')
  check(!fs.existsSync(path.join(films, 'hold')) && !fs.existsSync(path.join(films, 'stills')), 'nothing half-done is left behind')

  // The picture to share, by its own agent.
  const before = calls().length
  const shown = `(async () => { const i = document.querySelector('.lf-picture .lf-in'); if (!i) return null; await i.decode(); const c = document.createElement('canvas'); c.width = c.height = 1; const g = c.getContext('2d'); g.drawImage(i, 20, 1200, 1, 1, 0, 0, 1, 1); return { w: i.naturalWidth, h: i.naturalHeight, red: g.getImageData(0, 0, 1, 1).data[0] } })()`
  check(await evalJs(`[...document.querySelectorAll('.lf-picture button')].some((b) => b.textContent.includes('Picture of the app'))`), 'a picture of the app can be taken for it')
  check(await clickText('.lf-picture button', 'Design it'), 'asked for the picture')
  check(await until(`(${shown}).then((p) => p !== null)`, 60_000), 'the picture shows in Launch')
  const p1 = await evalJs(shown)
  check(p1.w === 2400 && p1.h === 1260 && p1.red > 200, `at twice the size a link's picture is shown at (${JSON.stringify(p1)})`)
  const [draw, fix] = calls().slice(before)
  check(draw.files.some((f) => f.endsWith('app-wide.jpg')) && !draw.files.some((f) => f.endsWith('film.js')), 'its agent had pictures of the running app, and no film kit')
  check(['not-there.png', '1500', 'no real picture of the app'].every((w) => fix.prompt.includes(w)), 'it was told what was missing, spilling over, and that the app must be in it')
  check(fix.files.some((f) => f.endsWith('in-a-feed.jpg')), 'and shown it as small as in a feed')
  await evalJs(`(() => { const i = document.querySelector('.lf-picture input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Make it green'); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await sleep(150)
  await clickText('.lf-picture button', 'Change it')
  check(await until(`(${shown}).then((p) => p !== null && p.red < 60)`, 40_000), 'a change in words makes a new one')
  check((await clickText('.lf-picture .lf-foot button', 'Other version')) && (await until(`(${shown}).then((p) => p !== null && p.red > 200)`)), 'and the one before it comes back')
  check((await evalJs(video))?.s === 10.4, 'the video was left alone')
  if (process.env.PICTURE_OUT) fs.copyFileSync(path.join(userData, 'pictures', 'shop1', 'picture.png'), process.env.PICTURE_OUT)
} catch (e) {
  check(false, `the check itself failed: ${e.message}`)
} finally {
  if (failures) {
    console.log(calls_())
    const log = path.join(userData, 'logs', 'main.log')
    if (fs.existsSync(log)) console.log(fs.readFileSync(log, 'utf8').split('\n').slice(-15).join('\n'))
  }
  killApp()
  await sleep(800)
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
function calls_() {
  return fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8').slice(0, 1500) : 'the filmmaker was never called'
}
console.log(failures ? `\n${failures} failed` : '\nAll good')
process.exit(failures ? 1 : 0)
