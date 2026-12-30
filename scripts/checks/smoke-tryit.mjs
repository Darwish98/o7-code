// End-to-end check of "Try it" against the REAL Electron app (needs `npm run build` first). Isolated: its own
// user-data dir, a throwaway git repo holding a plan and a plain HTML app, and a FAKE `claude` CLI, so no
// tokens are spent.
//
// It opens the plan, starts the app through the proxy, picks a button inside the app with X-ray on (a real
// mouse click inside the frame), checks the card shows a picture of it, asks for a change, and checks the
// picture was committed with the plan and named in what the planner was asked.
//
//   npm run build && node scripts/checks/smoke-tryit.mjs
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CDP_PORT = 9337
const HOOK_PORT = 8994

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-tryit-'))
const userData = path.join(tmp, 'userdata')
const project = path.join(tmp, 'corner-shop')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(path.join(project, 'planning'), { recursive: true })

const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim()
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'smoke')
git('config', 'user.email', 'smoke@example.com')
git('config', 'core.autocrlf', 'false')
// A site with no server and no Vite: the case Try it could not open before. Its button was built by task 1 and
// landed the way o7 Code lands work, so X-ray can follow the button's line to that task.
const shop = (body) => `<!doctype html>\n<html><head><meta charset="utf-8"><title>Corner Shop</title></head>\n<body style="margin:0;background:#f6f4ef">\n${body}</body></html>\n`
fs.writeFileSync(path.join(project, 'index.html'), shop(''))
// Nobody asked for it ("Covers: none"), so X-ray marks it on the page as soon as it knows which task built it.
fs.writeFileSync(path.join(project, 'planning', 'PLAN.md'), '# Plan\n\n- [ ] 1. **Shop page.** A page with a buy button.\n      Needs: none\n      Covers: none\n')
git('add', '-A')
git('commit', '-q', '-m', 'init')
git('checkout', '-q', '-b', 'o7/t1-build')
fs.writeFileSync(
  path.join(project, 'index.html'),
  shop('<button id="buy" class="btn checkout" style="position:fixed;left:30px;top:30px;width:220px;height:70px;background:#e4572e;color:#fff;border:0;font:600 20px system-ui">Buy now</button>\n')
)
git('commit', '-q', '-am', 'o7: Builder (Plan task)')
git('checkout', '-q', 'main')
git('merge', '-q', '--no-ff', 'o7/t1-build', '-m', 'Land task 1: Shop page\n\nO7-Task: 1')
fs.writeFileSync(path.join(userData, 'shipyard.json'), JSON.stringify([{ id: 'shop1', name: 'corner-shop', path: project }]))

// The fake CLI: records what the planner was asked, and changes nothing.
const asked = path.join(tmp, 'asked.txt')
const fake = path.join(tmp, 'fake-claude.cjs')
fs.writeFileSync(
  fake,
  `const fs = require('fs')
const a = process.argv.slice(2)
if (a[0] === 'agents') { process.stdout.write('[]'); process.exit(0) }
let input = ''
process.stdin.on('data', (d) => (input += d))
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(asked)}, input + '\\n----\\n')
  const at = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : '' }
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', structured_output: { action: 'extended', id: '1', title: 'Shop page', summary: 'Folded into task 1.' }, session_id: at('--session-id'), total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } }))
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
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await evalJs(expression)) return true
    return false
  }
  // Reads the page inside the app's frame. It runs in a process of its own, so it is attached to as its own target.
  const sendIn = (sessionId, method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, (msg) => (msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)))
      ws.send(JSON.stringify({ id, method, params, sessionId }))
    })
  let frameSession = ''
  const frameEval = async (expression) => {
    if (!frameSession) {
      const { targetInfos } = await send('Target.getTargets')
      const frame = targetInfos.find((t) => t.type === 'iframe')
      if (!frame) return undefined
      frameSession = (await send('Target.attachToTarget', { targetId: frame.targetId, flatten: true })).sessionId
    }
    const r = await sendIn(frameSession, 'Runtime.evaluate', { expression, returnByValue: true })
    return r.result.value
  }
  const untilFrame = async (expression, ms = 20_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await frameEval(expression).catch(() => false)) return true
    return false
  }
  const clickText = (selector, text) =>
    evalJs(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true })()`)

  await until(`document.readyState === 'complete' && document.body.innerText.includes('corner-shop')`)
  check(await clickText('button.fl-proj', 'corner-shop'), 'opened the project')
  await sleep(500)
  check(await clickText('.rail-btn', 'App'), 'opened App from the rail')

  check(await until(`!!document.querySelector('iframe.ap-frame')`, 30_000), 'the app started and shows in the pane')
  check(await evalJs(`document.querySelector('.ap-via')?.textContent`) === 'Static site', 'the pane says what the app is made with')

  // Usage is read while the app runs: it opens above the app, and a click in the app puts it away.
  await evalJs(`document.querySelector('.ur').closest('button').click()`)
  check(await until(`(() => { const p = document.querySelector('.ur-pop'); if (!p) return false; const b = p.getBoundingClientRect(); return p.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)) })()`), 'the usage popup is above the running app')
  const away = await evalJs(`(() => { const r = document.querySelector('iframe.ap-frame').getBoundingClientRect(); return { x: r.right - 60, y: r.top + r.height / 2 } })()`)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...away, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...away, button: 'left', clickCount: 1 })
  check(await until(`!document.querySelector('.ur-pop')`), 'and a click in the app closes it')

  const src = await evalJs(`document.querySelector('iframe.ap-frame').src`)
  const page = await (await fetch(src, { headers: { accept: 'text/html' } })).text()
  check(page.includes('/__agentship/xray.js'), 'the proxy added X-ray to the page')

  // With X-ray on and nothing pointed at, every part is found at once, and what nobody asked for is marked.
  check(await untilFrame(`document.getElementById('buy')?.getAttribute('data-xray-found') === 'index.html:4'`), 'X-ray found the whole page before anything was pointed at')
  check(await untilFrame(`[...document.querySelectorAll('style')].some(s => s.textContent.includes('[data-xray-found="' + CSS.escape('index.html:4') + '"]') && s.textContent.includes('dashed'))`), 'and marked the part nobody asked for')

  // A real click inside the frame, on the app's button, with X-ray on.
  await sleep(1500)
  const box = await evalJs(`(() => { const r = document.querySelector('iframe.ap-frame').getBoundingClientRect(); return { x: r.left, y: r.top } })()`)
  const x = box.x + 140
  const y = box.y + 65
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await sleep(200)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  check(await until(`!!document.querySelector('.ap-card-picked')`), 'clicking the button inside the app picked it')
  // Not built with Vite, so nothing tagged it: its line is found by what it says, then the task that wrote it.
  check(await until(`(document.querySelector('.ap-found code')?.textContent ?? '') === 'index.html:4'`), 'the card says where it is written')
  check(await until(`[...document.querySelectorAll('.ap-chip')].some(c => c.textContent.includes('1. Shop page'))`), 'and which task built it')
  // `CARD_OUT=file.png` keeps a picture of the whole window at this point, to look at.
  if (process.env.CARD_OUT) {
    await sleep(800)
    fs.writeFileSync(process.env.CARD_OUT, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }
  check(await until(`(document.querySelector('.ap-shot')?.src ?? '').startsWith('data:image/png;base64,')`, 10_000), 'the card shows a picture of it')
  const shotBytes = await evalJs(`atob((document.querySelector('.ap-shot')?.src ?? '').split(',')[1] ?? '').length`)
  check(shotBytes > 500, `the picture is a real image (${shotBytes} bytes)`)
  // `SHOT_OUT=file.png` keeps the picture, to look at.
  if (process.env.SHOT_OUT) fs.writeFileSync(process.env.SHOT_OUT, Buffer.from((await evalJs(`document.querySelector('.ap-shot').src`)).split(',')[1], 'base64'))

  // Ask for a change: the planner (fake) is told about the picture, and it is committed with the plan.
  await evalJs(`(() => { const i = document.querySelector('.ap-change input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'Make it green'); i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await sleep(200)
  await clickText('.ap-change button', 'Change this')
  check(await until(`/Folded into task 1|Added task/.test(document.querySelector('.ap-card')?.textContent ?? '')`, 30_000), 'the change was placed in the plan')
  const prompt = fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8') : ''
  const named = /planning\/shots\/[\w-]+\.png/.exec(prompt)?.[0]
  check(Boolean(named), `the planner was told where the picture is (${named ?? 'not named'})`)
  check(prompt.includes('#buy') && prompt.includes('Make it green'), 'and how to find the button, and what to change')
  check(prompt.includes('probably written at index.html:4') && prompt.includes('built by task 1'), 'and where it is written, and by which task')
  const committed = git('ls-files', 'planning/shots')
  check(Boolean(named) && committed.includes(path.basename(named ?? 'x')), 'the picture is committed with the plan')

  // Snap: a picture of the app as it looks now goes onto its Launch card.
  check(await clickText('.pv button', 'Snap'), 'pressed Snap')
  check(await until(`!!document.querySelector('.lh') && [...document.querySelectorAll('.lh-card button')].some(b => b.textContent.includes('Retake'))`, 10_000), 'Launch opened with the picture on its card')
  if (process.env.LAUNCH_OUT) {
    await sleep(1200)
    fs.writeFileSync(process.env.LAUNCH_OUT, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }
} catch (err) {
  console.error(err)
  failures++
} finally {
  killApp()
  await sleep(1000)
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
console.log(failures ? `\n${failures} Try it check(s) failed` : '\nAll Try it checks passed')
process.exit(failures ? 1 : 0)
