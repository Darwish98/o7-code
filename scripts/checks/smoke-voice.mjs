// Talks to the REAL Electron app (needs `npm run build` first) through a pretend microphone that plays a recording:
// presses Talk in New task, downloads the speech model as a person would (about 35 MB, from Hugging Face), and checks
// that words show while the voice is still talking and that the right ones are left in the box.
//
//   npm run build && npm run smoke:voice                 (Windows: its own voice makes the recording)
//   npm run smoke:voice -- --wav talk.wav --words "a few words it says"
//   npm run smoke:voice -- --exe <dir>/win-unpacked      (the packaged app)
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : ''
}
const CDP_PORT = 9341
const SAID = 'Add a page that lists every order. It should show the newest order first.'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
const check = (ok, what) => {
  console.log(`${ok ? '  ok ' : ' FAIL'}  ${what}`)
  if (!ok) failures++
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-voice-'))
const userData = path.join(tmp, 'userdata')
const project = path.join(tmp, 'demo-project')
fs.mkdirSync(project, { recursive: true })
// The models Agent Ship used before: they go once the new one is here.
fs.mkdirSync(path.join(userData, 'voice', 'whisper-base'), { recursive: true })
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project })
fs.writeFileSync(path.join(userData, 'shipyard.json'), JSON.stringify([{ id: 'v1', name: 'demo-project', path: project }]))

let wav = arg('--wav')
if (wav) wav = path.resolve(wav)
else {
  if (process.platform !== 'win32') {
    console.error('Give a recording: --wav talk.wav --words "a few words it says"')
    process.exit(2)
  }
  wav = path.join(tmp, 'talk.wav')
  // Quiet at both ends, as when someone presses the button and then talks.
  const speak = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${wav}'); $b = New-Object System.Speech.Synthesis.PromptBuilder; $b.AppendBreak([TimeSpan]::FromSeconds(1)); $b.AppendText('${SAID}'); $b.AppendBreak([TimeSpan]::FromSeconds(2)); $s.Speak($b); $s.Dispose()`
  spawnSync('powershell', ['-NoProfile', '-Command', speak], { stdio: 'inherit' })
}
const plain = (t) => t.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean)
const expected = plain(arg('--words') || SAID)

const unpacked = arg('--exe')
const dev = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const child = spawn(
  unpacked ? path.join(unpacked, process.platform === 'win32' ? 'Agent Ship.exe' : 'agent-ship') : dev,
  [...(unpacked ? [] : [root]), '--disable-features=CalculateNativeWinOcclusion', '--lang=en-US', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`, `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userData}`],
  { env: { ...process.env, AGENT_SHIP_PORT: '8996', AGENT_SHIP_SKIP_HOOKS: '1', AGENT_SHIP_CLAUDE_CMD: JSON.stringify([process.execPath, '-e', '0']) }, stdio: 'ignore' }
)

try {
  let url = ''
  for (let i = 0; i < 60 && !url; i++) {
    try {
      url = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl ?? ''
    } catch {
      /* not up yet */
    }
    if (!url) await sleep(500)
  }
  const ws = new WebSocket(url)
  await new Promise((r) => (ws.onopen = r))
  let seq = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    pending.get(msg.id)?.(msg)
  }
  const evalJs = (expression) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, (msg) => (msg.error || msg.result?.exceptionDetails ? reject(new Error(JSON.stringify(msg.error ?? msg.result.exceptionDetails))) : resolve(msg.result.result.value)))
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true, userGesture: true } }))
    })
  const click = (selector, text) =>
    evalJs(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.includes(${JSON.stringify(text)}) && !e.disabled && !e.closest('[hidden]')); if (!el) return false; el.click(); return true })()`)
  const waitFor = async (fn, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await fn()) return true
    return false
  }

  check(await waitFor(() => click('button', 'New task'), 25_000), 'New task opens')
  check(await waitFor(() => click('.cmp .vb', 'Talk'), 5000), 'Talk is pressed')
  check(await waitFor(() => evalJs(`!!document.querySelector('.vb-pop .btn-primary')`), 5000), 'it asks before it downloads')
  console.log(`       ${await evalJs(`document.querySelector('.vb-pop .btn-primary')?.textContent`)}`)
  let t = Date.now()
  await click('.vb-pop .btn-primary', 'Download')
  check(await waitFor(() => evalJs(`!!document.querySelector('.cmp-live')`), 120_000), 'the model arrives and it listens')
  console.log(`       ${((Date.now() - t) / 1000).toFixed(1)} s, download included`)

  // Watch the box: what is settled, and the words that may still change.
  t = Date.now()
  const read = () => evalJs(`({ box: document.querySelector('.cmp-field').value, draft: [...document.querySelectorAll('.ink-w')].map(w => w.textContent).join(''), error: document.querySelector('.vb-pop-error')?.textContent ?? '' })`)
  let firstDraft = 0
  let last = ''
  let now = await read()
  let still = Date.now()
  while (Date.now() - t < 60_000 && !now.error) {
    if (now.draft && !firstDraft) firstDraft = Date.now() - t
    const line = `${now.box}|${now.draft}`
    if (line !== last) {
      console.log(`       ${((Date.now() - t) / 1000).toFixed(1).padStart(5)} s  ${now.box}${now.draft ? `  [${now.draft}]` : ''}`)
      last = line
      still = Date.now()
    }
    if (firstDraft && Date.now() - still > 3000) break
    await sleep(80)
    now = await read()
  }
  t = Date.now()
  await click('.cmp .vb', 'Stop')
  check(await waitFor(() => evalJs(`!document.querySelector('.cmp-live')`), 15_000), 'it stops')
  console.log(`       ${Date.now() - t} ms to write the last words`)
  now = await read()
  console.log(`       ${now.box}`)
  check(!now.error, `no error${now.error ? `: ${now.error}` : ''}`)
  check(firstDraft > 0, 'words show while the voice is talking')
  const got = plain(now.box)
  const right = expected.filter((w) => got.includes(w)).length
  check(right / expected.length >= 0.85, `it writes what was said (${right} of ${expected.length} words)`)
  check(!fs.existsSync(path.join(userData, 'voice', 'whisper-base')), 'the old models are cleared away')
  ws.close()
} catch (e) {
  check(false, String(e?.message ?? e))
} finally {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGTERM')
  await sleep(800)
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch {
    /* still locked: the system clears its temporary folder */
  }
}
console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
