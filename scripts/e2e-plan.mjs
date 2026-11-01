// Drives the REAL Agent Ship app (Electron, built with `npm run build`) through the plan
// map with the REAL `claude` CLI, on scratch projects. It spends real usage. Isolated: its
// own user-data dir and hook port; nothing of yours is touched. Only the pr journey touches a remote.
//
//   npm run build && node scripts/e2e-plan.mjs --journey sample --shots ./e2e-shots
//
// Journeys:
//   sample  an existing repo and a two-task plan: reports tokens and cost per landed task
//   fail    an existing repo: a task that cannot pass blocks its dependent, the rest land
//   empty   an empty folder: git init, the interview, the map, tasks on the board, landed code
//   pr      an existing repo with no remote: creates a NEW PRIVATE GITHUB REPOSITORY on your
//           account (it is left there for you to look at or delete), and ends in merged PRs
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : fallback
}
const JOURNEY = arg('--journey', 'sample')
const SHOTS = path.resolve(arg('--shots', 'e2e-shots'), JOURNEY)
const MAX_MIN = Number(arg('--minutes', 20))
const CDP_PORT = 9335
const HOOK_PORT = 8992

const SAMPLE_PLAN = `# Slug tool - Plan

- [ ] 1. **Slugify.** Add \`src/slug.js\` exporting \`slugify(text)\` (lower-case, runs of non-alphanumerics become one "-", no leading or trailing "-") and \`test/slug.test.js\` using node:test.
      Why: the core of the tool.
      Done when: \`npm test\` passes, including a test that \`slugify("  Hello, World!! ")\` is \`"hello-world"\`.

- [ ] 2. **Word count.** Add \`src/words.js\` exporting \`countWords(text)\` (whitespace-separated words; an empty string is 0) and \`test/words.test.js\`.
      Why: the second thing the tool reports.
      Done when: \`npm test\` passes with tests for an empty string, one word, and several words separated by mixed whitespace.
`

const FAIL_PLAN = `# Fail test - Plan

- [ ] 1. **Blocker.** Add \`src/blocker.js\` exporting \`blocked = true\`, and a test for it in \`test/blocker.test.js\`.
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
const tmp = RESUME || fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-plan-'))
const userData = path.join(tmp, 'userdata')
const project = path.join(tmp, JOURNEY === 'empty' ? 'word-tool' : 'demo-tool')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(project, { recursive: true })
const git = (...a) => execFileSync('git', a, { cwd: project, encoding: 'utf8' }).trim()

if (JOURNEY !== 'empty' && !RESUME) {
  fs.mkdirSync(path.join(project, 'planning'), { recursive: true })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'e2e')
  git('config', 'user.email', 'e2e@example.com')
  git('config', 'core.autocrlf', 'false')
  const test = JOURNEY === 'fail' ? 'node check.js && node --test' : 'node --test'
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'demo-tool', version: '0.1.0', private: true, scripts: { test } }, null, 2))
  fs.writeFileSync(path.join(project, '.gitignore'), 'node_modules\n')
  if (JOURNEY === 'fail') fs.writeFileSync(path.join(project, 'check.js'), CHECK_JS)
  fs.writeFileSync(path.join(project, 'planning', 'PLAN.md'), JOURNEY === 'fail' ? FAIL_PLAN : SAMPLE_PLAN)
  git('add', '-A')
  git('commit', '-q', '-m', 'Initial plan')
  fs.writeFileSync(path.join(userData, 'shipyard.json'), JSON.stringify([{ id: 'e2e1', name: path.basename(project), path: project }]))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
const check = (ok, what) => {
  console.log(`${ok ? '  ok ' : ' FAIL'}  ${what}`)
  if (!ok) failures++
}

const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const child = spawn(electron, [root, `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userData}`], {
  env: { ...process.env, AGENT_SHIP_PORT: String(HOOK_PORT), AGENT_SHIP_SKIP_HOOKS: '1', AGENT_SHIP_TEST_PICK_FOLDER: project },
  stdio: 'ignore'
})
const killApp = () => (process.platform === 'win32' ? spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) : child.kill())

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
  const planState = () => evalJs(`window.agentShip.listPlanRuns().then(l => l[0] ?? null)`)

  // --- getting to the map ---------------------------------------------------------
  const name = path.basename(project)
  if (JOURNEY === 'empty') {
    check(await waitFor(() => evalJs(`Boolean(document.querySelector('.fl-welcome'))`), 30000), 'a first run shows the welcome screen')
    await shot('1-welcome')
    // Projects found from real Claude sessions can replace the welcome at any moment; the rail's + is always there.
    check(await evalJs(`(() => { const b = document.querySelector('.fl-welcome .btn-primary') ?? document.querySelector('.fl-rail-head button'); if (!b) return false; b.click(); return true })()`), 'the Add a project button is there')
    check(await waitFor(() => evalJs(`Boolean([...document.querySelectorAll('.modal h3')].find(h => h.textContent.includes('Plan')))`), 15000), 'adding an empty folder opens the interview by itself')
    check(fs.existsSync(path.join(project, '.git')), 'the empty folder became a git repository')
    check(git('log', '--format=%s') === 'Initial commit', 'with a first commit')
    check(fs.existsSync(path.join(project, '.gitignore')), 'and a .gitignore')
    await shot('2-interview-intro')
    await setValue('.modal textarea', 'A tiny Node library with one function, countWords(text), that returns the number of whitespace-separated words. No CLI, no dependencies, tests with node:test. Two tasks at most: set up package.json with a test script, then the function. That is everything; use your judgement on the rest.')
    await click('.modal button', 'Start the interview')
    check(await waitFor(() => evalJs(`Boolean(document.querySelector('.iv-agent:not(.iv-thinking)'))`), 240000), 'the interviewer asks its first question')
    await shot('3-interview-question')
    await click('.modal button', 'Enough')
    check(await waitFor(() => evalJs(`Boolean([...document.querySelectorAll('.modal button')].find(b => b.textContent.includes('Write these files')))`), 300000), 'asking it to finish leads to a preview of the plan')
    const preview = await evalJs(`document.querySelector('.iv-files')?.innerText ?? ''`)
    console.log('--- the plan it wrote:\n' + preview.slice(0, 1500))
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
  check(await waitFor(() => /Needs:/.test(planText()) && !/^\s*- \[ \][^\n]*\n(?:(?!\s*Needs:)[^\n]*\S[^\n]*\n)*\s*\n/m.test(`${planText()}\n\n`), 90000), 'every task has a Needs line')
  await sleep(500)
  console.log('--- plan on disk:\n' + planText())
  check(await evalJs(`document.querySelector('.pm-status').textContent.includes('Nothing runs until you approve')`), 'nothing runs until approved')
  check((await evalJs(`window.agentShip.listRuns().then(l => l.length)`)) === 0, 'and no run has started')
  await shot('4-map')
  if (JOURNEY === 'pr') {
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
    await shot('4c-github-ready')
  }
  await setValue('.pm-settings input', 'npm test')
  await setValue('.pm-settings input[type=number]', JOURNEY === 'fail' ? '4' : '5')
  check(await click('.pm-head button', 'Approve and run'), 'approving starts it')
  }

  // --- the board, up front ---------------------------------------------------------
  check(await waitFor(async () => Boolean(await planState()), 15000), 'a plan run exists')
  const first = await planState()
  if (!RESUME) check(first.tasks.length === (await evalJs(`document.querySelectorAll('.pm-node').length`)), 'all tasks exist from the start')
  check(git('status', '--porcelain', '--', 'planning') === '', 'the approved plan is committed')
  await sleep(1000)
  await shot('5-map-running')

  const started = Date.now()
  const seenWaiting = new Set()
  let concurrent = 0
  let state = first
  while (Date.now() - started < MAX_MIN * 60_000) {
    await sleep(5000)
    state = await planState()
    concurrent = Math.max(concurrent, state.tasks.filter((t) => t.status === 'running').length)
    for (const t of state.tasks) if (t.status === 'waiting') seenWaiting.add(t.id)
    // A builder stuck on a question has no one to answer it here: that task has failed.
    const awaiting = await evalJs(`window.agentShip.listRuns().then(l => l.filter(r => r.events.at(-1)?.type === 'gate.awaiting').map(r => r.runId))`)
    for (const id of awaiting) await evalJs(`window.agentShip.cancelRun(${JSON.stringify(id)})`)
    console.log(`  ${Math.round((Date.now() - started) / 1000)}s ${state.status}: ${state.tasks.map((t) => `${t.id}:${t.status}`).join(' ')}`)
    if (state.status !== 'running') break
  }

  // --- the result -------------------------------------------------------------------
  await sleep(1000)
  await shot('6-map-final')
  await evalJs(`document.querySelector('.pm-close').click()`)
  await sleep(1000)
  await shot('7-board-final')
  const spent = state.tasks.reduce((s, t) => s + t.costUsd, 0)
  const tokens = state.tasks.reduce((s, t) => s + t.tokens, 0)
  const landed = state.tasks.filter((t) => t.status === 'landed')
  console.log('--- tasks\n' + state.tasks.map((t) => `${t.id} ${t.title}: ${t.status} $${t.costUsd.toFixed(3)} ${t.tokens} tokens${t.reason ? ` (${t.reason})` : ''}`).join('\n'))
  console.log(`spent: $${spent.toFixed(3)}\ntokens: ${tokens}\nlanded: ${landed.length} of ${state.tasks.length}\nper landed task: $${(spent / Math.max(1, landed.length)).toFixed(3)}, ${Math.round(tokens / Math.max(1, landed.length))} tokens`)
  console.log('--- main log:\n' + git('log', '--oneline', 'main'))
  const tracked = git('ls-tree', '-r', '--name-only', 'main')
  console.log('--- files on main:\n' + tracked)
  check(await evalJs(`!document.querySelector('.crash')`), 'the app never showed an error screen')
  check(!/node_modules/.test(tracked), 'no node_modules was committed')

  if (JOURNEY === 'pr') {
    const gh = (...a) => JSON.parse(execFileSync('gh', a, { cwd: project, encoding: 'utf8' }))
    const merged = gh('pr', 'list', '--state', 'merged', '--json', 'number,title,url,body')
    console.log('--- merged pull requests:\n' + merged.map((m) => `${m.url} ${m.title}`).join('\n'))
    check(merged.length === state.tasks.length, `every task has a merged pull request (${merged.length})`)
    check(gh('pr', 'list', '--state', 'open', '--json', 'number').length === 0, 'no pull request is left open')
    const comments = merged.flatMap((m) => gh('pr', 'view', String(m.number), '--json', 'comments').comments)
    check(comments.some((c) => c.body.includes('Independent review')), "the reviewer's verdict is on a pull request")
    check(merged.every((m) => m.body.includes('Checked by Agent Ship')), 'each pull request says what checked it')
    execFileSync('git', ['fetch', 'origin'], { cwd: project })
    check(git('rev-parse', 'main') === git('rev-parse', 'origin/main'), 'local main matches GitHub')
  }
  if (JOURNEY === 'fail') {
    const by = (id) => state.tasks.find((t) => t.id === id)
    check(by('1').status === 'failed', 'the task that cannot pass failed')
    check(by('2').status === 'blocked' && /Blocked by 1/.test(by('2').reason ?? ''), 'the task depending on it is blocked, and says why')
    check(!by('2').runId, 'and it never started')
    check(by('3').status === 'landed', 'the independent task still landed')
    check(tracked.includes('src/slug.js') && !tracked.includes('src/blocker.js'), 'main has the good work and none of the bad')
    check(state.status === 'blocked', 'the plan says it needs you')
  } else {
    check(state.status === 'finished', `the plan finished (${state.status})`)
    check(landed.length === state.tasks.length, 'every task landed')
    const planNow = git('show', 'main:planning/PLAN.md')
    check(!/\[ \]/.test(planNow), 'every task is ticked on main')
    const test = spawnSync('npm', ['test'], { cwd: project, shell: true, encoding: 'utf8' })
    check(test.status === 0, 'the tests pass on the landed result')
    check(git('worktree', 'list').split('\n').length === 1, 'no scratch worktrees are left behind')
  }
  if (JOURNEY === 'sample') console.log(`most tasks building at once: ${concurrent}`)
} catch (err) {
  failures++
  console.log(`FAIL  ${err.stack ?? err}`)
} finally {
  killApp()
}
console.log(failures ? `\n${failures} check(s) failed. Screenshots: ${SHOTS}` : `\nall checks passed. Screenshots: ${SHOTS}`)
process.exit(failures ? 1 : 0)
