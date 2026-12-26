// A whole plan task built by the REAL Codex CLI through the REAL Agent Ship app (needs `npm run build`, and
// Codex installed and signed in). It spends Codex usage. Every job goes to Codex (Settings, Models); Claude is a
// stand-in that notes any call, so a step that still goes to Claude shows up. Isolated: its own user-data dir,
// a throwaway project; nothing of yours is touched.
//
//   npm run build && node scripts/checks/e2e-codex.mjs [--minutes 25]
//
// Passes when the task is built on its own branch, passes its tests and the independent review, and lands on
// main, all by Codex.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The session-to-thread map in Agent Ship's codex-threads.json (older files are the map alone). */
const sessionsOf = (v) => (v && typeof v.threads === 'object' ? v.threads : v) ?? {}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const minutes = Number(process.argv[process.argv.indexOf('--minutes') + 1]) || 25
const CDP_PORT = 9337
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-e2e-codex-'))
const userData = path.join(tmp, 'userdata')
const project = path.join(tmp, 'slug-tool')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(path.join(project, 'planning'), { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim()
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'e2e')
git('config', 'user.email', 'e2e@example.com')
git('config', 'core.autocrlf', 'false')
fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'slug-tool', version: '0.1.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2))
fs.writeFileSync(path.join(project, '.gitignore'), 'node_modules\n')
fs.writeFileSync(
  path.join(project, 'planning', 'PLAN.md'),
  `# Slug tool - Plan

- [ ] 1. **Slugify.** Add \`src/slug.js\` exporting \`slugify(text)\` (lower-case, runs of non-alphanumerics become one "-", no leading or trailing "-") and \`test/slug.test.js\` using node:test.
      Why: the core of the tool.
      Done when: \`npm test\` passes, including a test that \`slugify("  Hello, World!! ")\` is \`"hello-world"\`.
`
)
git('add', '-A')
git('commit', '-q', '-m', 'init')
fs.writeFileSync(path.join(userData, 'shipyard.json'), JSON.stringify([{ id: 'p1', name: 'slug-tool', path: project }]))
fs.writeFileSync(path.join(userData, 'models.json'), JSON.stringify({ primary: 'openai', jobs: {}, models: {} }))
const claudeAsked = path.join(tmp, 'claude.txt')
fs.writeFileSync(
  path.join(tmp, 'fake-claude.cjs'),
  `const fs = require('fs'); const a = process.argv.slice(2)
if (a[0] === 'agents') { process.stdout.write('[]'); process.exit(0) }
let input = ''; process.stdin.on('data', (d) => (input += d)); process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(claudeAsked)}, input.slice(0, 300) + '\\n----\\n')
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK', total_cost_usd: 0, usage: {} }))
})\n`
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const child = spawn(electron, [root, `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userData}`], {
  env: { ...process.env, AGENT_SHIP_PORT: '8996', AGENT_SHIP_SKIP_HOOKS: '1', AGENT_SHIP_CLAUDE_CMD: JSON.stringify([process.execPath, path.join(tmp, 'fake-claude.cjs')]) },
  stdio: 'ignore'
})
let failures = 0
const check = (ok, what) => {
  console.log(`${ok ? '  ok ' : ' FAIL'}  ${what}`)
  if (!ok) failures++
}

try {
  let target = ''
  for (let i = 0; i < 60 && !target; i++) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl ?? ''
    } catch {
      /* not up yet */
    }
    if (!target) await sleep(500)
  }
  if (!target) throw new Error('Electron never exposed a CDP page')
  const ws = new WebSocket(target)
  await new Promise((r) => (ws.onopen = r))
  let seq = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    pending.get(msg.id)?.(msg)
  }
  const evalJs = (expression) =>
    new Promise((resolve) => {
      const id = ++seq
      pending.set(id, (msg) => resolve(msg.result?.result?.value))
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
    })
  for (let i = 0; i < 40 && !(await evalJs('Boolean(window.agentShip)')); i++) await sleep(250)

  const started = await evalJs(`window.agentShip.startPlanRun({ projectId: 'p1', base: 'main', test: 'npm test', landVia: 'local', parallel: 1, limitUsd: 5, quality: 'fast' })`)
  check(started?.ok === true, `the plan run started (${started?.ok ? 'ok' : started?.error})`)
  const t0 = Date.now()
  let last = ''
  let state
  for (;;) {
    state = (await evalJs('window.agentShip.listPlanRuns()'))?.find((r) => r.projectId === 'p1')
    const task = state?.tasks?.[0]
    const line = `${state?.status} | task: ${task?.status}${task?.phase ? ` (${task.phase})` : ''}${task?.reason ? ` - ${String(task.reason).slice(0, 160)}` : ''}`
    if (line !== last) console.log(`  ${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s  ${line}`)
    last = line
    if (!state || ['finished', 'blocked', 'budget', 'stopped', 'interrupted'].includes(state.status) || ['landed', 'failed'].includes(task?.status) || Date.now() - t0 > minutes * 60_000) break
    await sleep(3000)
  }

  const task = state?.tasks?.[0]
  check(task?.status === 'landed' || task?.status === 'done', `the task landed (${task?.status})`)
  const onMain = (f) => {
    try {
      return git('show', `main:${f}`)
    } catch {
      return ''
    }
  }
  check(onMain('src/slug.js').includes('slugify'), 'main has src/slug.js')
  check(onMain('test/slug.test.js').includes('hello-world'), 'main has its test')
  let testsPass = false
  try {
    git('checkout', '-q', 'main')
    execFileSync('npm', ['test'], { cwd: project, stdio: 'ignore', shell: true })
    testsPass = true
  } catch {
    testsPass = false
  }
  check(testsPass, 'npm test passes on main')
  const threads = fs.existsSync(path.join(userData, 'codex-threads.json')) ? Object.keys(sessionsOf(JSON.parse(fs.readFileSync(path.join(userData, 'codex-threads.json'), 'utf8')))).length : 0
  check(threads >= 2, `the steps ran in Codex (${threads} Codex sessions)`)
  const toClaude = (fs.existsSync(claudeAsked) ? fs.readFileSync(claudeAsked, 'utf8') : '').split('\n----\n').filter((x) => x.trim() && !/single word OK/.test(x))
  check(toClaude.length === 0, `no step went to Claude${toClaude.length ? ` (${toClaude.length}: ${JSON.stringify(toClaude[0].slice(0, 120))})` : ''}`)
  console.log(`  log on main: ${git('log', '--oneline', '-6', 'main').split('\n').join(' | ')}`)
  console.log(`  estimated cost: $${(state?.tasks ?? []).reduce((n, t) => n + (t.costUsd ?? 0), 0).toFixed(3)} in ${Math.round((Date.now() - t0) / 60_000)} min`)
} catch (err) {
  console.error(err)
  failures++
} finally {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGTERM')
  await sleep(1500)
  if (!process.env.KEEP) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  else console.log(`  kept: ${tmp}`)
}
console.log(failures ? `\n${failures} check(s) failed` : '\nCodex built, reviewed and landed the task')
process.exit(failures ? 1 : 0)
