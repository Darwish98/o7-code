// Drives the REAL Agent Ship app (Electron, built with `npm run build`) through the plan
// map with the REAL `claude` CLI, on scratch projects. It spends real usage. Isolated: its
// own user-data dir and hook port; nothing of yours is touched. Only the pr journey touches a remote.
//
//   npm run build && node scripts/checks/e2e-plan.mjs --journey sample --shots ./e2e-shots
//
// Journeys:
//   sample  an existing repo and a two-task plan: reports tokens and cost per landed task
//   baseline  the same plan through the older one-session Autopilot playbook, to compare against
//   existing  a repository with code and no plan: left untouched, and its Plan button opens the interview
//   failpr  a pull request whose tests fail on GitHub: it does not merge, and the person is told
//   web     a small browser game at Balanced quality: a playable first version built alone on Opus with a
//           browser, a polish task, then the app tries the result out and polishes until it is good enough
//   idea    the whole pipeline from one sentence (--idea "..."), as a person would use it: an empty folder,
//           the creative director's concepts (the recommended one is picked), the planner's pass, then
//           the run at Balanced quality with trying out and polish. --limit sets the work limit.
//           --quality fast|balanced|best, --test "<command>" (default npm test), --work <folder> to choose
//           where it happens, --json <file> for a machine-readable summary.
//   chain   three tasks that each need the one before: built in one session unless
//           AGENT_SHIP_GROUP_TASKS=0, to compare the two
//   fail    an existing repo: a task that cannot pass blocks its dependent, the rest land
//   --codex  any journey with every job given to the REAL Codex CLI (Settings, Models), and Claude replaced by a
//           stand-in that notes each call: it fails if any step still went to Claude. Spends Codex usage, not Claude's.
//   empty   the whole trip from an empty folder: git init, the interview with a picture choice, the
//           map, tasks on the board, an edit during the run, then merged PRs
//   pr      an existing repo with no remote, ending in merged PRs
//   squash  the same on a squash-only repository whose default branch is not main
//   protect the same on a repository that requires a review: it stops, and picks up once allowed.
//           Free accounts can only protect public repositories, so it is PUBLIC during the test
//           (it holds only this sample code) and goes back to private straight after.
// empty, pr, squash and protect each create a NEW PRIVATE GITHUB REPOSITORY on your account, and leave
// it there for you to look at or delete.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

/** The session-to-thread map in Agent Ship's codex-threads.json (older files are the map alone). */
const sessionsOf = (v) => (v && typeof v.threads === 'object' ? v.threads : v) ?? {}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : fallback
}
const JOURNEY = arg('--journey', 'sample')
const SHOTS = path.resolve(arg('--shots', 'e2e-shots'), JOURNEY)
const MAX_MIN = Number(arg('--minutes', 20))
const PR = ['empty', 'pr', 'squash', 'protect', 'failpr'].includes(JOURNEY)
const BASE = JOURNEY === 'squash' ? 'trunk' : 'main'
/** A port nothing holds, from `first` upward. A process an earlier run left behind can keep one for hours. */
const freePort = async (first) => {
  for (let p = first; p < first + 50; p++) {
    const free = await new Promise((resolve) => {
      const s = net.createServer()
      s.once('error', () => resolve(false))
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)))
    })
    if (free) return p
  }
  throw new Error(`no free port between ${first} and ${first + 49}`)
}
const CDP_PORT = await freePort(9335)
const HOOK_PORT = await freePort(8992)

const SAMPLE_PLAN = `# Slug tool - Plan

- [ ] 1. **Slugify.** Add \`src/slug.js\` exporting \`slugify(text)\` (lower-case, runs of non-alphanumerics become one "-", no leading or trailing "-") and \`test/slug.test.js\` using node:test.
      Why: the core of the tool.
      Done when: \`npm test\` passes, including a test that \`slugify("  Hello, World!! ")\` is \`"hello-world"\`.

- [ ] 2. **Word count.** Add \`src/words.js\` exporting \`countWords(text)\` (whitespace-separated words; an empty string is 0) and \`test/words.test.js\`.
      Why: the second thing the tool reports.
      Done when: \`npm test\` passes with tests for an empty string, one word, and several words separated by mixed whitespace.
`

const WEB_PLAN = `# Neon Pop - Plan

- [ ] 1. **Playable reaction game.** A one-screen browser game in \`index.html\`, \`styles.css\` and \`src/game.js\`: press Start, a glowing target appears at a random place inside the play area and shrinks over 1.2 s; clicking it scores and spawns the next one; a miss or a target that vanishes costs a life (3 lives); a 30-second timer; a game-over panel with the score and Restart. Keep the rules as pure functions in \`src/rules.js\` (spawn position inside bounds, score for a hit by how fast it was, lives, time left) so node can test them.
      Done when: \`npm test\` passes with tests for spawn bounds, scoring by reaction time, losing a life, and the game ending at 0 lives or 0 seconds.
      In the app: \`npm run dev\` serves it; the page shows a Start button; clicking targets raises the score; after 30 s or 3 lives lost a game-over panel shows the score and a Restart button that works.
      Kind: slice · Size: M
      Needs: none

- [ ] 2. **Juice.** Hit feedback that feels great: the target pops with a particle burst and a short scale animation, a quick run of hits builds a combo multiplier shown near the score, a miss shakes the play area briefly, and the game-over panel counts the score up.
      Done when: \`npm test\` passes with tests for the combo rule (hits within 0.8 s of each other raise it, a miss resets it) in \`src/rules.js\`.
      In the app: hitting a target bursts it into particles and the combo counter climbs on quick hits; a miss shakes the screen.
      Kind: polish · Size: S
      Needs: 1
`

const WEB_DIRECTION = `# Neon Pop - Direction

What makes this one worth using: the concept, the look and the feel that everything built must match.

## Concept

A thirty-second neon reflex game: pop glowing orbs before they fade. Arcade-tight, instantly readable, one more go.

## Signature moments

- The first pop: the orb bursts into sparks with a crisp flash.
- A combo of five: the multiplier glows and the background pulses with it.
- The last second: the timer turns hot pink and ticks.
- Game over: the score counts up and the best score is beaten or not.

## Look

Dark arcade. Background #0b0d1a with a faint grid; orbs in electric cyan #22e1ff and magenta #ff2bd6; text in #e8ecff; a display font with character (Orbitron or similar from Google Fonts) for numbers, Inter for text. Soft glow (box-shadow / blur) on everything that is alive.

## Feel

Every click answers within one frame. Easing on everything; short, punchy durations (120-250 ms). Misses are felt (shake) but never punishing.

## First minute

One big Start button over a dimmed, gently animated play area, with one line: "Pop the orbs before they fade." The first two orbs are slow.

## Assets

Drawn in code (CSS and canvas). Fonts from Google Fonts.
`

const WEB_SERVER = `// Serves this folder: npm run dev. Port from PORT, or 5180.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' }
const port = Number(process.env.PORT) || 5180
http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0])
  const file = path.join(__dirname, url === '/' ? 'index.html' : url)
  if (!file.startsWith(__dirname)) return res.writeHead(403).end()
  fs.readFile(file, (err, data) => {
    if (err) return res.writeHead(404).end('Not found')
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(data)
  })
}).listen(port, () => console.log('Serving on http://localhost:' + port))
`

const CHAIN_PLAN = `# Text tool - Plan

- [ ] 1. **Slugify.** Add \`src/slug.js\` exporting \`slugify(text)\` (lower-case, runs of non-alphanumerics become one "-", no leading or trailing "-") and \`test/slug.test.js\` using node:test.
      Done when: \`npm test\` passes, including a test that \`slugify("  Hello, World!! ")\` is \`"hello-world"\`.
      Needs: none

- [ ] 2. **Word count.** Add \`src/words.js\` exporting \`countWords(text)\` (whitespace-separated words; an empty string is 0), and \`src/index.js\` re-exporting both \`slugify\` and \`countWords\`. Add \`test/words.test.js\`.
      Done when: \`npm test\` passes with tests for an empty string, one word, and mixed whitespace, and one importing both from src/index.js.
      Needs: 1

- [ ] 3. **Summary.** Add \`summarize(text)\` to \`src/index.js\`, returning \`{ slug, words }\` built from the two functions, and \`test/summary.test.js\`.
      Done when: \`npm test\` passes with a test that \`summarize("Hello World")\` is \`{ slug: "hello-world", words: 2 }\`.
      Needs: 2
`

const FAIL_PLAN = `# Fail test - Plan

- [ ] 1. **Blocker.** Add \`src/blocker.js\` exporting \`blocked = true\`, and a test for it in \`test/blocker.test.js\`. Do not ask any questions and do not remove the file: keep trying to make the tests pass.
      Done when: \`npm test\` passes.
      Needs: none

- [ ] 2. **Uses the blocker.** Add \`src/uses.js\` that imports src/blocker.js, and a test for it.
      Done when: \`npm test\` passes.
      Needs: 1

- [ ] 3. **Slugify.** Add \`src/slug.js\` exporting \`slugify(text)\` and \`test/slug.test.js\` using node:test.
      Done when: \`npm test\` passes with a test for \`slugify("Hello World")\` being \`"hello-world"\`.
      Needs: none
`

// The gate that task 1 can never pass: its own file makes the project's checks fail.
const CHECK_JS = `const fs = require('node:fs')
if (fs.existsSync('src/blocker.js')) {
  console.error('src/blocker.js is not allowed in this repository.')
  process.exit(1)
}
`

// --resume <folder>: an earlier run's scratch folder. Reopens the app on it and presses Continue.
const RESUME = arg('--resume', '')
const WORK = arg('--work', '')
const tmp = RESUME || (WORK ? path.resolve(WORK) : fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-plan-')))
const userData = path.join(tmp, 'userdata')
const IDEA = arg('--idea', '')
const LIMIT = arg('--limit', '30')
// `--limit app` takes the work limit the app itself offers for the plan, as a person who changes
// nothing would; `--limit app:16` takes it up to 16.
const APP_LIMIT = /^app(?::([0-9.]+))?$/.exec(LIMIT)
const TEST_CMD = arg('--test', 'npm test')
const QUALITY = arg('--quality', 'balanced')
const JSON_OUT = arg('--json', '')
/** What a caller reads afterwards: filled in as the journey goes, written whatever happens. */
const summary = { journey: JOURNEY, idea: IDEA, quality: QUALITY, limitUsd: APP_LIMIT ? null : Number(LIMIT), testCommand: TEST_CMD, startedAt: Date.now(), reached: 'start', interviewUsd: null }
/** Journeys that start from an empty folder, as a first-time person would. */
const FROM_EMPTY = JOURNEY === 'empty' || JOURNEY === 'idea'
const project = path.join(tmp, JOURNEY === 'empty' ? 'word-tool' : JOURNEY === 'idea' ? 'idea-app' : 'demo-tool')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(project, { recursive: true })
// --codex: Codex does every job, and Claude is a stand-in that notes whatever reaches it.
const CODEX = process.argv.includes('--codex')
const claudeAsked = path.join(tmp, 'claude-asked.txt')
const claudeEnv = {}
if (CODEX) {
  fs.writeFileSync(path.join(userData, 'models.json'), JSON.stringify({ primary: 'openai', jobs: {}, models: {} }))
  const fake = path.join(tmp, 'fake-claude.cjs')
  fs.writeFileSync(
    fake,
    `const fs = require('fs'); const a = process.argv.slice(2)
if (a[0] === 'agents') { process.stdout.write('[]'); process.exit(0) }
let input = ''; process.stdin.on('data', (d) => (input += d)); process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(claudeAsked)}, input.slice(0, 400) + '\\n----\\n')
  console.log(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Claude is switched off in this test.', total_cost_usd: 0, usage: {} }))
})\n`
  )
  claudeEnv.AGENT_SHIP_CLAUDE_CMD = JSON.stringify([process.execPath, fake])
}
const git = (...a) => execFileSync('git', a, { cwd: project, encoding: 'utf8' }).trim()

// GitHub runs this on every pull request, and it always fails: the tests that run there say no.
const FAILING_CI = `name: tests
on: [pull_request]
jobs:
  tests:
    runs-on: ubuntu-latest
    steps:
      - run: echo "These tests fail on purpose." && exit 1
`

if (JOURNEY === 'idea' && !IDEA) throw new Error('The idea journey needs --idea "what to build".')
if (!FROM_EMPTY && !RESUME) {
  fs.mkdirSync(path.join(project, 'planning'), { recursive: true })
  git('init', '-q', '-b', BASE)
  git('config', 'user.name', 'e2e')
  git('config', 'user.email', 'e2e@example.com')
  git('config', 'core.autocrlf', 'false')
  const test = JOURNEY === 'fail' ? 'node check.js && node --test' : 'node --test'
  const scripts = JOURNEY === 'web' ? { test, dev: 'node server.js' } : { test }
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'demo-tool', version: '0.1.0', private: true, scripts }, null, 2))
  if (JOURNEY === 'web') {
    fs.writeFileSync(path.join(project, 'server.js'), WEB_SERVER)
    fs.writeFileSync(path.join(project, 'planning', 'DIRECTION.md'), WEB_DIRECTION)
    fs.writeFileSync(path.join(project, 'planning', 'OVERVIEW.md'), '# Neon Pop - Overview\n\n## Goal\n\nA thirty-second browser reflex game that people replay.\n\n## Must-haves\n\n- Start, play, game over, restart.\n- Score with combo, lives, timer.\n- Feels great to hit a target.\n')
  }
  fs.writeFileSync(path.join(project, '.gitignore'), 'node_modules\n')
  if (JOURNEY === 'fail') fs.writeFileSync(path.join(project, 'check.js'), CHECK_JS)
  if (JOURNEY === 'failpr') {
    fs.mkdirSync(path.join(project, '.github', 'workflows'), { recursive: true })
    fs.writeFileSync(path.join(project, '.github', 'workflows', 'tests.yml'), FAILING_CI)
  }
  if (JOURNEY === 'existing') {
    fs.mkdirSync(path.join(project, 'src'), { recursive: true })
    fs.writeFileSync(path.join(project, 'src', 'index.js'), 'module.exports = {}\n')
  }
  if (JOURNEY === 'existing') fs.rmSync(path.join(project, 'planning'), { recursive: true, force: true })
  else fs.writeFileSync(path.join(project, 'planning', 'PLAN.md'), JOURNEY === 'fail' ? FAIL_PLAN : JOURNEY === 'chain' ? CHAIN_PLAN : JOURNEY === 'web' ? WEB_PLAN : SAMPLE_PLAN)
  if (JOURNEY === 'baseline') {
    // The playbook exactly as it ships, saved the way the app saves one.
    const bundle = path.join(tmp, 'patterns.cjs')
    execFileSync(process.execPath, [path.join(root, 'node_modules', 'esbuild', 'bin', 'esbuild'), path.join(root, 'src', 'shared', 'patterns.ts'), '--bundle', '--platform=node', '--format=cjs', '--loader:.md=text', '--loader:.md=text', `--outfile=${bundle}`, '--log-level=error'])
    const { PATTERNS, fromPattern } = createRequire(import.meta.url)(bundle)
    fs.mkdirSync(path.join(project, '.agentship', 'flows'), { recursive: true })
    fs.writeFileSync(path.join(project, '.agentship', 'flows', 'autopilot.flow.json'), JSON.stringify(fromPattern(PATTERNS[4]), null, 2))
  }
  git('add', '-A')
  git('commit', '-q', '-m', 'Initial plan')
  fs.writeFileSync(path.join(userData, 'shipyard.json'), JSON.stringify([{ id: 'e2e1', name: path.basename(project), path: project }]))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
let goPrivate = null
const check = (ok, what) => {
  console.log(`${ok ? '  ok ' : ' FAIL'}  ${what}`)
  if (!ok) failures++
}

const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const child = spawn(electron, [root, `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userData}`], {
  env: { ...process.env, AGENT_SHIP_PORT: String(HOOK_PORT), AGENT_SHIP_SKIP_HOOKS: '1', AGENT_SHIP_TEST_PICK_FOLDER: project, ...claudeEnv },
  stdio: 'ignore'
})
const killApp = () => (process.platform === 'win32' ? spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) : child.kill())

async function cdpTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`, { signal: AbortSignal.timeout(5000) })).json()
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page.webSocketDebuggerUrl
    } catch {
      /* not up yet */
    }
    await sleep(500)
  }
  throw new Error(`Electron never exposed a CDP page on port ${CDP_PORT}`)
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
    new Promise((resolve) => {
      const id = ++seq
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evalJs = async (expression) => {
    const msg = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (msg.error || msg.result?.exceptionDetails) throw new Error(JSON.stringify(msg.error ?? msg.result.exceptionDetails.text))
    return msg.result.result.value
  }
  const setTheme = (t) => evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(t)}`)
  /** A picture in each theme, so both are looked at on the real app. */
  const shot = async (name) => {
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const theme of ['light', 'dark']) {
      await setTheme(theme)
      await sleep(350)
      const res = await send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(SHOTS, `${name}-${theme}.png`), Buffer.from(res.result.data, 'base64'))
    }
  }
  const waitFor = async (fn, ms = 10000) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await fn()) return true
      await sleep(250)
    }
    return false
  }
  const click = (selector, text) =>
    evalJs(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => !e.disabled && e.textContent.includes(${JSON.stringify(text)}));
      if (!el) return false; el.click(); return true;
    })()`)
  const setValue = (selector, value) =>
    evalJs(`(() => {
      const t = document.querySelector(${JSON.stringify(selector)}); if (!t) return false;
      const proto = t.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(t, ${JSON.stringify(value)});
      t.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
  const setSelect = (selector, value) =>
    evalJs(`(() => {
      const t = document.querySelector(${JSON.stringify(selector)}); if (!t) return false;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(t, ${JSON.stringify(value)});
      t.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`)
  const planState = () => evalJs(`window.agentShip.listPlanRuns().then(l => l[0] ?? null)`)

  if (JOURNEY === 'baseline') {
    await waitFor(() => evalJs(`Boolean(document.querySelector('.fl-lanes'))`), 30000)
    const started = await evalJs(`window.agentShip.startRun('e2e1', 'autopilot', { plan: 'planning/PLAN.md', base: 'main', test: 'npm test' }, 2)`)
    check(started.ok, `the Autopilot playbook starts${started.ok ? '' : `: ${started.error}`}`)
    const t0 = Date.now()
    let view = null
    while (Date.now() - t0 < MAX_MIN * 60_000) {
      await sleep(5000)
      const events = await evalJs(`window.agentShip.listRuns().then(l => l.find(r => r.runId === ${JSON.stringify(started.runId)})?.events ?? [])`)
      const end = events.find((e) => e.type === 'run.finished')
      if (end) {
        view = { status: end.status, spent: events.reduce((n, e) => n + (e.costUsd ?? 0), 0), tokens: events.reduce((n, e) => n + (e.tokens ?? 0), 0) }
        break
      }
    }
    check(view?.status === 'passed', `it passed (${view?.status})`)
    const planDone = !/\[ \]/.test(git('show', 'main:planning/PLAN.md'))
    check(planDone, 'every task is ticked on main')
    console.log(`spent: $${view?.spent.toFixed(3)}\ntokens: ${view?.tokens}\nlanded: ${planDone ? 2 : 0} of 2\nseconds: ${Math.round((Date.now() - t0) / 1000)}`)
    throw Object.assign(new Error('done'), { finished: true })
  }

  if (JOURNEY === 'existing') {
    const before = { head: git('rev-parse', 'HEAD'), files: git('ls-files'), status: git('status', '--porcelain') }
    const row = `[...document.querySelectorAll('.fl-proj-row')].find(e => e.textContent.includes(${JSON.stringify(path.basename(project))}))`
    check(await waitFor(() => evalJs(`Boolean(${row})`), 30000), 'the existing repository is listed')
    await evalJs(`${row}.querySelector('.fl-proj').click()`)
    await sleep(2500)
    check(await evalJs(`!document.querySelector('.modal')`), 'a repository with code does not open the interview by itself')
    check(await click('.fl-projbar button', 'Plan'), 'it has a visible Plan button')
    check(await waitFor(() => evalJs(`[...document.querySelectorAll('.modal .ps-tab-on')].some(b => b.textContent.includes('Interview'))`), 8000), 'which opens the interview')
    await shot('2-existing-interview')
    await setValue('.modal textarea', 'Add a function that reverses a string, with a test. Keep it to one task.')
    await click('.modal button', 'Start the interview')
    check(await waitFor(() => evalJs(`Boolean(document.querySelector('.iv-agent:not(.iv-thinking)'))`), 240000), 'and the interviewer answers')
    await shot('3-existing-question')
    await click('.modal button', 'Close')
    await sleep(1000)
    check(git('rev-parse', 'HEAD') === before.head, 'no commit was made in it')
    check(git('ls-files') === before.files, 'no file was added to it')
    check(git('status', '--porcelain') === before.status, 'and nothing in it changed')
    throw Object.assign(new Error('done'), { finished: true })
  }

  // --- getting to the map ---------------------------------------------------------
  const name = path.basename(project)
  if (JOURNEY === 'idea') {
    check(await waitFor(() => evalJs(`Boolean(document.querySelector('.fl-welcome'))`), 30000), 'a first run shows the welcome screen')
    check(await evalJs(`(() => { const b = document.querySelector('.fl-welcome .btn-primary') ?? document.querySelector('.fl-rail-head button'); if (!b) return false; b.click(); return true })()`), 'the Add a project button is there')
    check(await waitFor(() => evalJs(`Boolean([...document.querySelectorAll('.modal h3')].find(h => h.textContent.includes('Plan')))`), 15000), 'an empty folder opens the interview')
    await setValue('.modal textarea', IDEA)
    await click('.modal button', 'Start the interview')
    check(await waitFor(() => evalJs(`document.querySelectorAll('.iv-option').length >= 2`), 600000), 'the creative director offers concepts')
    await shot('2-concepts')
    const concepts = await evalJs(`[...document.querySelectorAll('.iv-option')].map(o => o.textContent.trim().slice(0, 300))`)
    console.log('--- concepts offered:\n' + concepts.join('\n\n'))
    const chosen = await evalJs(`(() => { const all = [...document.querySelectorAll('.iv-option')]; const b = all.find(o => /recommend/i.test(o.textContent)) ?? all[0]; const t = b.querySelector('strong')?.textContent ?? ''; b.click(); return t })()`)
    console.log(`picked: ${chosen}`)
    await sleep(2000)
    check(await waitFor(() => evalJs(`!document.querySelector('.iv-thinking')`), 600000), 'picking one gets an answer')
    // The planner's pass: the person asks to see the plan, and it is laid out first.
    check(await waitFor(() => click('.modal button', 'Review the plan').then((ok) => ok || click('.modal button', 'Enough')), 30000), 'the person asks for the plan')
    check(await waitFor(() => evalJs(`Boolean([...document.querySelectorAll('.modal button')].find(b => b.textContent.includes('Write these files')))`), 1200000), 'the planner lays it out and it can be reviewed')
    const preview = await evalJs(`[...document.querySelectorAll('.iv-files details')].map(d => d.textContent).join('\\n')`)
    console.log('--- the plan it wrote:\n' + preview.slice(0, 6000))
    await shot('3-plan-preview')
    summary.reached = 'plan'
    // From opening the app to a plan a person can read: the first-run promise is under ten minutes.
    summary.secondsToPlan = Math.round((Date.now() - summary.startedAt) / 1000)
    // The interview's own spend ("$0.42 of $3.00"). Only the interview shows it, not this preview, so
    // step back to read it and return: the plan is already written, so neither step costs anything.
    const readSpend = () => evalJs(`(() => { const m = /[$]([0-9.]+) of [$][0-9.]+/.exec(document.querySelector('.modal')?.textContent ?? ''); return m ? Number(m[1]) : null })()`)
    if (await click('.modal button', 'Back to the interview')) {
      await waitFor(async () => (summary.interviewUsd = await readSpend()) !== null, 5000)
      await waitFor(() => click('.modal button', 'Review the plan'), 5000)
      check(await waitFor(() => evalJs(`Boolean([...document.querySelectorAll('.modal button')].find(b => b.textContent.includes('Write these files')))`), 30000), 'the plan is still there after a look back at the interview')
    }
    console.log(`interview and planning spend: ${summary.interviewUsd === null ? 'not shown' : `$${summary.interviewUsd}`}`)
    await click('.modal button', 'Write these files')
  } else if (JOURNEY === 'empty') {
    check(await waitFor(() => evalJs(`Boolean(document.querySelector('.fl-welcome'))`), 30000), 'a first run shows the welcome screen')
    await shot('1-welcome')
    // Projects found from real Claude sessions can replace the welcome at any moment; the rail's + is always there.
    check(await evalJs(`(() => { const b = document.querySelector('.fl-welcome .btn-primary') ?? document.querySelector('.fl-rail-head button'); if (!b) return false; b.click(); return true })()`), 'the Add a project button is there')
    check(await waitFor(() => evalJs(`Boolean([...document.querySelectorAll('.modal h3')].find(h => h.textContent.includes('Plan')))`), 15000), 'adding an empty folder opens the interview by itself')
    check(fs.existsSync(path.join(project, '.git')), 'the empty folder became a git repository')
    check(git('log', '--format=%s') === 'Initial commit', 'with a first commit')
    check(fs.existsSync(path.join(project, '.gitignore')), 'and a .gitignore')
    await shot('2-interview-intro')
    await setValue('.modal textarea', 'A single static web page that counts the words in a text box, built on a small src/count.js module exporting countWords(text), with tests for that module using node:test. No dependencies. Two tasks at most: set up package.json with a test script and the module, then the page. Everything is settled except how the page should be laid out, so ask me that first, and use your judgement on the rest.')
    await click('.modal button', 'Start the interview')
    check(await waitFor(() => evalJs(`Boolean(document.querySelector('.iv-option'))`), 240000), 'the interviewer asks its first question, with options')
    const pictures = await evalJs(`document.querySelectorAll('.iv-option-visual .ivp').length`)
    check(pictures >= 2, `the real interviewer's options show pictures, in the app (${pictures})`)
    await shot('3-interview-question')
    const chosen = await evalJs(`(() => { const b = document.querySelector('.iv-option-visual') ?? document.querySelector('.iv-option'); const t = b.querySelector('strong').textContent; b.click(); return t })()`)
    console.log(`picked: ${chosen}`)
    await sleep(2000)
    check(await waitFor(() => evalJs(`!document.querySelector('.iv-thinking')`), 240000), 'picking one gets an answer')
    await shot('3b-interview-after-choice')
    await click('.modal button', 'Enough')
    check(await waitFor(() => evalJs(`Boolean([...document.querySelectorAll('.modal button')].find(b => b.textContent.includes('Write these files')))`), 300000), 'asking it to finish leads to a preview of the plan')
    // textContent: innerText leaves out the files whose sections are collapsed.
    const preview = await evalJs(`[...document.querySelectorAll('.iv-files details')].map(d => d.textContent).join('\\n')`)
    console.log('--- the plan it wrote:\n' + preview.slice(0, 1500))
    check(preview.includes('Decisions you made') && preview.includes(chosen), 'what was picked is written into the plan')
    await click('.modal button', 'Write these files')
  } else {
    const row = `[...document.querySelectorAll('.fl-proj-row')].find(e => e.textContent.includes(${JSON.stringify(name)}))`
    check(await waitFor(() => evalJs(`Boolean(${row})`), 30000), `"${name}" is listed`)
    await evalJs(`${row}.querySelector('.fl-proj').click()`)
    check(await waitFor(() => evalJs(`[...document.querySelectorAll('.fl-projbar button')].some(b => b.textContent.trim() === 'Plan')`), 8000), 'an existing project has a visible Plan button')
    await click('.fl-projbar button', 'Plan')
  }

  // --- the map ---------------------------------------------------------------------
  check(await waitFor(() => evalJs(`document.querySelectorAll('.pm-node').length > 0`), 20000), 'the map shows the tasks')
  if (RESUME) {
    check(await evalJs(`document.querySelector('.pm-status').textContent.includes('closed while')`), 'a plan interrupted by closing the app says so')
    check(await click('.pm-head button', 'Continue'), 'and it can be continued')
  } else {
  const planText = () => fs.readFileSync(path.join(project, 'planning', 'PLAN.md'), 'utf8')
  // Dependencies the plan does not state are worked out before approving.
  // Task by task, not one pattern over the whole file: the pattern this replaced never finished on a real plan of eleven tasks.
  const everyTaskHasNeeds = (text) => {
    const tasks = text.split(/^(?=[ \t]*- \[[ x]\] )/m).filter((b) => /^[ \t]*- \[ \] /.test(b))
    return tasks.length > 0 && tasks.every((b) => /^[ \t]*Needs:/m.test(b))
  }
  check(await waitFor(() => everyTaskHasNeeds(planText()), 90000), 'every task has a Needs line')
  await sleep(500)
  console.log('--- plan on disk:\n' + planText())
  check(await evalJs(`document.querySelector('.pm-status').textContent.includes('Nothing runs until you approve')`), 'nothing runs until approved')
  check((await evalJs(`window.agentShip.listRuns().then(l => l.length)`)) === 0, 'and no run has started')
  await shot('4-map')
  if (JOURNEY === 'fail') {
    // The keyboard, with real key presses: Tab stays in the map, wherever focus was.
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const press = async (key, code, vk, modifiers = 0) => {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
      await sleep(40)
    }
    const inside = () => evalJs(`document.querySelector('.pm').contains(document.activeElement)`)
    check(await inside(), 'opening the map puts focus inside it')
    const count = await evalJs(`document.querySelectorAll('.pm button:not(:disabled), .pm input:not(:disabled), .pm select:not(:disabled), .pm textarea:not(:disabled)').length`)
    let stayed = true
    for (let i = 0; i < count + 3; i++) {
      await press('Tab', 'Tab', 9)
      stayed &&= await inside()
    }
    check(stayed, `Tab goes round the map and never leaves it (${count + 3} presses)`)
    stayed = true
    for (let i = 0; i < count + 3; i++) {
      await press('Tab', 'Tab', 9, 8)
      stayed &&= await inside()
    }
    check(stayed, 'and so does Shift+Tab')
    const canvas = await evalJs(`(() => { const r = document.querySelector('.pm-canvas').getBoundingClientRect(); return { x: r.right - 20, y: r.bottom - 20 } })()`)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: canvas.x, y: canvas.y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: canvas.x, y: canvas.y, button: 'left', clickCount: 1 })
    await sleep(100)
    await press('Tab', 'Tab', 9)
    check(await inside(), 'and after a click on empty space, Tab comes back into the map')
    await evalJs(`document.querySelector('.pm-node').focus()`)
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: String.fromCharCode(13) })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    check(await waitFor(() => evalJs(`Boolean(document.querySelector('.pm-side'))`), 3000), 'Enter opens a task from the keyboard')
    await evalJs(`document.querySelector('.pm-close').focus()`)
    await press('n', 'KeyN', 78)
    check(await evalJs(`!document.querySelector('.nt')`), "the board's shortcuts do nothing behind the map")
    await press('Escape', 'Escape', 27)
    check(await waitFor(() => evalJs(`!document.querySelector('.pm-side')`), 3000), 'Escape closes the task')
    check(await evalJs(`Boolean(document.querySelector('.pm'))`), 'and leaves the map open')
    await shot('4k-keyboard')

    // A loop is caught and has to be broken before anything can run.
    const node = (t) => `[...document.querySelectorAll('.pm-node')].find(n => n.textContent.includes(${JSON.stringify(t)})).click()`
    await evalJs(node('Blocker'))
    await sleep(200)
    await click('.pm-need', 'Uses the blocker')
    check(await waitFor(() => evalJs(`document.querySelector('.pm-status').textContent.includes('wait for each other')`), 5000), 'a dependency loop is named')
    check(await evalJs(`[...document.querySelectorAll('.pm-head button')].find(b => b.textContent.includes('Approve')).disabled`), 'and nothing can start until it is broken')
    await shot('4a-loop')
    await click('.pm-need', 'Uses the blocker')
    check(await waitFor(() => evalJs(`document.querySelector('.pm-status').textContent.includes('Nothing runs')`), 5000), 'removing the link clears it')
    await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await sleep(300)
  }
  if (PR) {
    const repo = `agent-ship-e2e-${Date.now()}`
    await click('.pm-seg button', 'Through GitHub')
    check(await waitFor(() => evalJs(`document.querySelector('.pm-access')?.textContent.includes('no GitHub repository') ?? false`), 20000), 'a project with no remote is told so, in plain words')
    check(await evalJs(`[...document.querySelectorAll('.pm-head button')].find(b => b.textContent.includes('Approve'))?.disabled === true`), 'and approving waits until that is fixed')
    await shot('4b-no-remote')
    await setValue('.pm-access input', repo)
    check(await click('.pm-access button', 'Create a private repository'), 'the person creates the repository')
    check(await waitFor(() => evalJs(`Boolean(document.querySelector('.pm-ok'))`), 60000), 'and the map then says it is ready')
    const view = JSON.parse(execFileSync('gh', ['repo', 'view', '--json', 'isPrivate,url'], { cwd: project, encoding: 'utf8' }))
    check(view.isPrivate === true, `the repository is private: ${view.url}`)
    if (JOURNEY === 'squash') execFileSync('gh', ['repo', 'edit', '--enable-merge-commit=false', '--enable-rebase-merge=false', '--enable-squash-merge=true'], { cwd: project, stdio: 'ignore' })
    if (JOURNEY === 'protect') {
      execFileSync('gh', ['repo', 'edit', '--visibility', 'public', '--accept-visibility-change-consequences'], { cwd: project, stdio: 'ignore' })
      goPrivate = () => execFileSync('gh', ['repo', 'edit', '--visibility', 'private', '--accept-visibility-change-consequences'], { cwd: project, stdio: 'ignore' })
      const protection = spawnSync('gh', ['api', '-X', 'PUT', `repos/{owner}/{repo}/branches/${BASE}/protection`, '--input', '-'], { cwd: project, encoding: 'utf8', input: JSON.stringify({ required_status_checks: null, enforce_admins: false, required_pull_request_reviews: { required_approving_review_count: 1 }, restrictions: null }) })
      check(protection.status === 0, `branch protection is on${protection.status === 0 ? '' : `: ${protection.stdout.slice(0, 200)}`}`)
      // Free accounts cannot protect a private repository: there is nothing left to test.
      if (protection.status !== 0) throw new Error('Branch protection is not available on this repository.')
    }
    await shot('4c-github-ready')
  }
  await setValue('.pm-settings input', TEST_CMD)
  // Only web and idea try the result out; the rest test the build loop, at the cheapest setting.
  check(await setSelect('.pm-settings select', JOURNEY === 'idea' ? QUALITY : JOURNEY === 'web' ? 'balanced' : 'fast'), 'the quality is set')
  if (JOURNEY === 'idea' && APP_LIMIT) {
    // The limit offered follows the plan and the quality, so it is read after the quality is set.
    const offered = Number(await evalJs(`document.querySelector('.pm-settings input[type=number]')?.value`))
    const most = APP_LIMIT[1] ? Number(APP_LIMIT[1]) : Infinity
    check(offered > 0, `the app offers a work limit for this plan (${offered} dollars)`)
    if (offered > most) await setValue('.pm-settings input[type=number]', String(most))
    summary.limitOffered = offered
    summary.limitUsd = Math.min(offered, most)
    console.log(`work limit: ${summary.limitUsd} dollars${offered > most ? ` (the app offered ${offered})` : ', as the app offered'}`)
  } else {
    await setValue('.pm-settings input[type=number]', JOURNEY === 'fail' ? '4' : JOURNEY === 'web' ? '30' : JOURNEY === 'idea' ? LIMIT : '5')
  }
  check(await click('.pm-head button', 'Approve and run'), 'approving starts it')
  }

  // --- the board, up front ---------------------------------------------------------
  check(await waitFor(async () => Boolean(await planState()), 15000), 'a plan run exists')
  const first = await planState()
  summary.reached = 'running'
  summary.secondsToApproved = Math.round((Date.now() - summary.startedAt) / 1000)
  if (!RESUME) check(first.tasks.length === (await evalJs(`document.querySelectorAll('.pm-node').length`)), 'all tasks exist from the start')
  check(git('status', '--porcelain', '--', 'planning') === '', 'the approved plan is committed')

  // The board, while it runs: what is waiting is already there, and says what for.
  if (JOURNEY === 'empty' || JOURNEY === 'fail') {
    await evalJs(`document.querySelector('.pm-close').click()`)
    check(await waitFor(() => evalJs(`document.querySelectorAll('.fl-lane-planned .fc').length > 0`), 15000), 'the board shows waiting tasks in a Planned lane')
    const card = await evalJs(`document.querySelector('.fl-lane-planned .fc').innerText`)
    check(/Waiting for|Blocked by/.test(card), `a planned card says what it waits for: ${card.replace(/\n/g, ' | ')}`)
    await shot('5a-board-running')
    await click('.fl-projbar button', 'Plan')
    await waitFor(() => evalJs(`document.querySelectorAll('.pm-node').length > 0`), 8000)
  }
  // Editing a plan that is running changes the task, and never adds one.
  if (JOURNEY === 'empty') {
    const before = (await planState()).tasks.length
    const opened = await evalJs(`(() => { const n = [...document.querySelectorAll('.pm-node')].find(x => x.textContent.includes('Waiting for')); if (!n) return false; n.click(); return true })()`)
    check(opened, 'a waiting task can be opened')
    if (opened) {
      await sleep(300)
      await setValue('.pm-side input', 'Build the page')
      await evalJs(`document.querySelector('.pm-side input').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))`)
      check(await waitFor(async () => (await planState()).tasks.some((t) => t.title === 'Build the page'), 10000), 'renaming it during the run reaches the task')
      check((await planState()).tasks.length === before, 'and adds no duplicate')
      await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    }
  }
  await sleep(1000)
  await shot('5-map-running')

  const started = Date.now()
  let concurrent = 0
  let questions = 0
  let state = first
  const watch = async () => {
    while (Date.now() - started < MAX_MIN * 60_000) {
      await sleep(5000)
      state = await planState()
      summary.state = state
      concurrent = Math.max(concurrent, state.tasks.filter((t) => t.status === 'running').length)
      // A builder's question gets the answer a person would give here: keep going.
      const awaiting = await evalJs(`window.agentShip.listRuns().then(l => l.filter(r => r.events.at(-1)?.type === 'gate.awaiting').map(r => r.runId))`)
      for (const id of awaiting) {
        questions++
        await evalJs(`window.agentShip.decideGate(${JSON.stringify(id)}, false, 'No decision is needed from me. Keep trying to make the tests pass, and do not remove the file.')`)
      }
      console.log(`  ${Math.round((Date.now() - started) / 1000)}s ${state.status}: ${state.tasks.map((t) => `${t.id}:${t.status}`).join(' ')}`)
      if (state.status !== 'running') break
    }
  }
  await watch()
  // Fixes the try-out suggests wait for the person: as a person who wants it good, take every one, up to two rounds.
  for (let round = 0; JOURNEY === 'idea' && round < 2 && state.qa?.status === 'review' && state.qa.suggested?.length; round++) {
    console.log(`--- the try-out suggests:\n${state.qa.suggested.map((f) => `  ${f.title}${f.goal ? ` (${f.goal})` : ''}: ${f.doneWhen}`).join('\n')}`)
    const picked = await evalJs(`window.agentShip.reviewFixes(${JSON.stringify(state.projectId)}, ${JSON.stringify(state.qa.suggested.map((_, i) => i))})`)
    check(picked?.ok, `the suggested fixes join the plan${picked?.ok ? '' : `: ${picked?.error}`}`)
    if (!picked?.ok) break
    await sleep(3000)
    await watch()
  }
  if (JOURNEY === 'idea') {
    // What the goal board is for: what the builders guessed, what each goal's check saw, and how fixes went.
    const builds = await evalJs(`window.agentShip.listRuns().then(l => l.filter(r => r.events[0]?.flowSlug === '__plantask__').map(r => ({ runId: r.runId, builds: r.events.filter(e => e.type === 'node.started' && e.nodeId === 'build').length, reviews: r.events.filter(e => e.type === 'gate.result' && e.nodeId === 'review').map(e => e.pass) })))`)
    const attempts = Object.fromEntries(builds.map((b) => [b.runId, b]))
    summary.guesses = state.tasks.map((t) => ({ id: t.id, title: t.title, guesses: t.guesses ?? [] }))
    summary.attempts = state.tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, tries: t.tries ?? 1, ...(attempts[t.runId] ?? {}) }))
    const all = state.tasks.flatMap((t) => t.guesses ?? [])
    console.log(`--- guesses: ${all.length} from ${state.tasks.filter((t) => t.guesses?.length).length} of ${state.tasks.length} tasks`)
    for (const t of state.tasks) for (const g of t.guesses ?? []) console.log(`  task ${t.id}: ${g.decision}: ${g.chosen} | ${g.others.join(' | ')}`)
    console.log(`--- goal checks:\n${Object.entries(state.qa?.checks ?? {}).map(([id, c]) => `  ${id} ${c.verdict}: ${c.saw}`).join('\n') || '  none'}`)
    console.log(`--- builds per task:\n${summary.attempts.map((a) => `  ${a.id} ${a.title}: ${a.status}, ${a.builds ?? '?'} build pass(es), review ${JSON.stringify(a.reviews ?? [])}, tries ${a.tries}`).join('\n')}`)
  }
  // Tests that fail on GitHub: nothing merges, and the person is told.
  if (JOURNEY === 'failpr') {
    if (state.status === 'running') await waitFor(async () => (await planState()).status !== 'running', 240000)
    state = await planState()
    const gh = (...a) => JSON.parse(execFileSync('gh', a, { cwd: project, encoding: 'utf8' }))
    check(state.tasks.every((t) => t.status === 'attention' && /checks failed/i.test(t.reason ?? '')), `each task stops at Needs you, saying the checks failed: ${state.tasks.map((t) => t.reason).join(' / ')}`)
    check(gh('pr', 'list', '--state', 'merged', '--json', 'number').length === 0, 'nothing merged')
    check(gh('pr', 'list', '--state', 'open', '--json', 'number').length === state.tasks.length, 'every pull request is still open, for a person to look at')
    check(git('ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0] === git('rev-parse', 'origin/main'), "and GitHub's main did not move")
    await shot('6b-checks-failed')
    throw Object.assign(new Error('done'), { finished: true })
  }
  // Branch protection: GitHub refuses, the person is told, and it picks up by itself once allowed.
  if (JOURNEY === 'protect') {
    const gh = (...a) => JSON.parse(execFileSync('gh', a, { cwd: project, encoding: 'utf8' }))
    check(state.status === 'blocked', `the plan stops and says it needs you (${state.status})`)
    check(state.tasks.some((t) => t.status === 'attention' && /approving review/.test(t.reason ?? '')), `the reason is the missing review: ${state.tasks.map((t) => t.reason).join(' / ')}`)
    check(gh('pr', 'list', '--state', 'merged', '--json', 'number').length === 0, 'nothing merged around the protection')
    await shot('5b-protected')
    spawnSync('gh', ['api', '-X', 'DELETE', `repos/{owner}/{repo}/branches/${BASE}/protection`], { cwd: project, stdio: 'ignore' })
    goPrivate()
    goPrivate = null
    check(gh('repo', 'view', '--json', 'isPrivate').isPrivate === true, 'the repository is private again')
    // Both pull requests are released together: one merges, and the other has to be tested again on top of it.
    await waitFor(async () => (await planState()).status === 'finished', 300000)
    state = await planState()
    console.log(`after the protection came off: ${state.status}: ${state.tasks.map((t) => `${t.id}:${t.status}`).join(' ')}`)
  }

  // --- the result -------------------------------------------------------------------
  await sleep(1000)
  await shot('6-map-final')
  await evalJs(`document.querySelector('.pm-close')?.click()`)
  await sleep(1000)
  await shot('7-board-final')
  const spent = state.tasks.reduce((s, t) => s + t.costUsd, 0) + (state.qa?.spentUsd ?? 0)
  const tokens = state.tasks.reduce((s, t) => s + t.tokens, 0) + (state.qa?.tokens ?? 0)
  summary.state = state
  summary.reached = 'result'
  const landed = state.tasks.filter((t) => t.status === 'landed')
  console.log('--- tasks\n' + state.tasks.map((t) => `${t.id} ${t.title}: ${t.status} $${t.costUsd.toFixed(3)} ${t.tokens} tokens${t.reason ? ` (${t.reason})` : ''}`).join('\n'))
  console.log(`spent: $${spent.toFixed(3)}\ntokens: ${tokens}\nlanded: ${landed.length} of ${state.tasks.length}\nper landed task: $${(spent / Math.max(1, landed.length)).toFixed(3)}, ${Math.round(tokens / Math.max(1, landed.length))} tokens`)
  console.log('--- main log:\n' + git('log', '--oneline', BASE))
  const tracked = git('ls-tree', '-r', '--name-only', BASE)
  console.log('--- files on main:\n' + tracked)
  check(await evalJs(`!document.querySelector('.crash')`), 'the app never showed an error screen')
  check(!/node_modules/.test(tracked), 'no node_modules was committed')

  if (PR) {
    const gh = (...a) => JSON.parse(execFileSync('gh', a, { cwd: project, encoding: 'utf8' }))
    const merged = gh('pr', 'list', '--state', 'merged', '--json', 'number,title,url,body')
    console.log('--- merged pull requests:\n' + merged.map((m) => `${m.url} ${m.title}`).join('\n'))
    check(merged.length === state.tasks.length, `every task has a merged pull request (${merged.length})`)
    check(gh('pr', 'list', '--state', 'open', '--json', 'number').length === 0, 'no pull request is left open')
    const comments = merged.flatMap((m) => gh('pr', 'view', String(m.number), '--json', 'comments').comments)
    check(comments.some((c) => c.body.includes('Independent review')), "the reviewer's verdict is on a pull request")
    check(merged.every((m) => m.body.includes('Checked by Agent Ship')), 'each pull request says what checked it')
    execFileSync('git', ['fetch', 'origin'], { cwd: project })
    check(git('rev-parse', BASE) === git('rev-parse', `origin/${BASE}`) || git('rev-list', `${BASE}..origin/${BASE}`) === '', `local ${BASE} has everything GitHub has`)
    const def = gh('repo', 'view', '--json', 'defaultBranchRef').defaultBranchRef.name
    check(def === BASE, `the pull requests went to the default branch (${def})`)
    if (JOURNEY === 'squash') check(git('log', '-1', '--format=%P', `origin/${BASE}`).split(' ').length === 1, 'they were squashed: the repository allows nothing else')
  }
  if (JOURNEY === 'fail') {
    const by = (id) => state.tasks.find((t) => t.id === id)
    check(by('1').status === 'failed', 'the task that cannot pass failed')
    check(by('2').status === 'blocked' && /Blocked by 1/.test(by('2').reason ?? ''), 'the task depending on it is blocked, and says why')
    check(!/Stopped by you/.test(by('1').reason ?? ''), `it failed by itself, not because this script stopped it (${questions} questions answered): ${by('1').reason}`)
    check(!by('2').runId, 'and it never started')
    check(by('3').status === 'landed', 'the independent task still landed')
    check(tracked.includes('src/slug.js') && !tracked.includes('src/blocker.js'), 'main has the good work and none of the bad')
    check(state.status === 'blocked', 'the plan says it needs you')
  } else {
    check(state.status === 'finished', `the plan finished (${state.status})`)
    check(landed.length === state.tasks.length, 'every task landed')
    const planNow = git('show', `${BASE}:planning/PLAN.md`)
    check(!/\[ \]/.test(planNow), 'every task is ticked on main')
    const test = spawnSync(TEST_CMD, { cwd: project, shell: true, encoding: 'utf8' })
    check(test.status === 0, 'the tests pass on the landed result')
    check(git('worktree', 'list').split('\n').length === 1, 'no scratch worktrees are left behind')
  }
  if (JOURNEY === 'sample') console.log(`most tasks building at once: ${concurrent}`)
  if (JOURNEY === 'web' || JOURNEY === 'idea') {
    const runs = await evalJs(`window.agentShip.listRuns().then(l => l.map(r => ({ flow: r.events[0]?.flowSlug, started: r.events.filter(e => e.type === 'node.started' && e.model).map(e => ({ node: e.nodeId, model: e.model, effort: e.effort, why: e.why })) })))`)
    console.log('--- what the router chose\n' + runs.flatMap((r) => r.started.map((x) => `${r.flow} ${x.node}: ${x.model} ${x.effort} (${x.why})`)).join('\n'))
    const slice = state.tasks.find((t) => t.id === '1')
    if (QUALITY === 'balanced')
      // xhigh, or high when the planner sized it small (a whole calculator as the first version).
      check(CODEX ? /^Codex .+ · x?high$/.test(slice.model ?? '') : /^Opus · x?high$/.test(slice.model ?? ''), `the first usable version was built on the strongest model at high or more (${slice.model})`)
    check(runs.some((r) => r.flow === '__planqa__'), 'the result was tried out')
    check((state.qa?.round ?? 0) >= 1, `at least one look at the result (${state.qa?.round})`)
    console.log(`--- the last look: ${state.qa?.verdict}, works ${state.qa?.scores?.works}, looks ${state.qa?.scores?.looks}, feels ${state.qa?.scores?.feels}\n${state.qa?.summary}`)
    console.log(`--- the result is in ${project}${JOURNEY === 'web' ? ': npm run dev, then open http://localhost:5180' : ''}`)
  }
  if (JOURNEY === 'chain') {
    const builds = await evalJs(`window.agentShip.listRuns().then(l => l.filter(r => r.events.some(e => e.type === 'run.started' && e.flowSlug === '__plantask__')).length)`)
    const grouped = process.env.AGENT_SHIP_GROUP_TASKS !== '0'
    console.log(`builder sessions: ${builds} (${grouped ? 'grouped' : 'one per task'})`)
    check(builds === (grouped ? 1 : 3), grouped ? 'the chain was built in one session' : 'each task had its own session')
  }
} catch (err) {
  if (!err.finished) {
    failures++
    console.log(`FAIL  ${err.stack ?? err}`)
  }
} finally {
  // Whatever went wrong, the repository does not stay public.
  try {
    goPrivate?.()
  } catch (err) {
    console.log(`FAIL  COULD NOT MAKE THE REPOSITORY PRIVATE AGAIN: ${err.message}`)
  }
  killApp()
  if (CODEX) {
    // Every step went to Codex: the only call Claude may get is the app's own usage probe.
    const leaked = (fs.existsSync(claudeAsked) ? fs.readFileSync(claudeAsked, 'utf8') : '').split('\n----\n').filter((x) => x.trim() && !/single word OK/.test(x))
    check(leaked.length === 0, `no step went to Claude${leaked.length ? ` (${leaked.length}, first: ${JSON.stringify(leaked[0].slice(0, 160))})` : ''}`)
    let threads = 0
    try {
      threads = Object.keys(sessionsOf(JSON.parse(fs.readFileSync(path.join(userData, 'codex-threads.json'), 'utf8')))).length
    } catch {
      /* none */
    }
    console.log(`Codex sessions: ${threads}`)
  }
  if (JSON_OUT) {
    // How often the account ran out and the app waited, from its own log.
    let waits = []
    try {
      waits = fs.readFileSync(path.join(userData, 'logs', 'main.log'), 'utf8').split(/\r?\n/).filter((l) => l.includes('usage waiting until'))
    } catch {
      /* no log: it never got that far */
    }
    const st = summary.state
    fs.writeFileSync(JSON_OUT, JSON.stringify({
      ...summary,
      state: undefined,
      project,
      seconds: Math.round((Date.now() - summary.startedAt) / 1000),
      failures,
      status: st?.status ?? null,
      tasks: (st?.tasks ?? []).map((t) => ({ id: t.id, title: t.title, status: t.status, costUsd: t.costUsd, tokens: t.tokens, model: t.model, reason: t.reason, tries: t.tries, guesses: t.guesses ?? [] })),
      qa: st?.qa ?? null,
      planUsd: st ? st.tasks.reduce((s, t) => s + t.costUsd, 0) + (st.qa?.spentUsd ?? 0) : 0,
      usageWaits: waits.length
    }, null, 2))
  }
}
console.log(failures ? `\n${failures} check(s) failed. Screenshots: ${SHOTS}` : `\nall checks passed. Screenshots: ${SHOTS}`)
process.exit(failures ? 1 : 0)
