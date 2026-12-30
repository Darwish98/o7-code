// End-to-end check of Settings, Models against the REAL Electron app (needs `npm run build` first). Isolated:
// its own user-data dir, a throwaway project, and FAKE `claude` and `codex` CLIs, so no tokens are spent.
//
// With planning given to Codex, asking for a change to the plan must reach Codex and not Claude; the panel's
// status call must answer for every company; and moving the job back to Claude must send the next ask there.
//
//   npm run build && node scripts/checks/smoke-models.mjs
//   REAL_CODEX=1 node scripts/checks/smoke-models.mjs   # the real, signed-in Codex CLI instead of the fake (spends usage)
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The session-to-thread map in o7 Code's codex-threads.json (older files are the map alone). */
const sessionsOf = (v) => (v && typeof v.threads === 'object' ? v.threads : v) ?? {}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CDP_PORT = 9336
const HOOK_PORT = 8993
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-models-'))
const userData = path.join(tmp, 'userdata')
const project = path.join(tmp, 'bakery')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(path.join(project, 'planning'), { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim()
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'smoke')
git('config', 'user.email', 'smoke@example.com')
fs.writeFileSync(path.join(project, 'planning', 'PLAN.md'), '# Plan\n\n- [ ] 1. **Shop page.** A page with a buy button.\n      Needs: none\n')
git('add', '-A')
git('commit', '-q', '-m', 'init')
fs.writeFileSync(path.join(userData, 'shipyard.json'), JSON.stringify([{ id: 'p1', name: 'bakery', path: project }]))
fs.writeFileSync(path.join(userData, 'models.json'), JSON.stringify({ primary: 'anthropic', jobs: { plan: 'openai' }, models: {} }))
// Settings, Advanced: a change saved before the start (and one that does not fit, which must be left out).
fs.writeFileSync(path.join(userData, 'config-overrides.json'), JSON.stringify({ 'limits.MONEY.interviewCapUsd': 12, 'limits.PARALLEL.liveRuns': -1 }))
// A Codex step the Live tab can show: its log in a Codex home of its own, and which engine session it is.
const codexHome = path.join(tmp, 'codex-home')
const logDay = path.join(codexHome, 'sessions', '2026', '11', '27')
fs.mkdirSync(logDay, { recursive: true })
const logLine = (payload) => JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload })
const logItem = (item) => logLine({ type: 'item_completed', item })
fs.writeFileSync(
  path.join(logDay, 'rollout-2026-11-27T09-00-00-live-thread-0001.jsonl'),
  [
    logLine({ type: 'thread_settings_applied', thread_settings: { model: 'gpt-6-luna', cwd: project } }),
    logItem({ type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'Build the footer.' }] }),
    logItem({ type: 'CommandExecution', id: 'c1', command: ['sh', '-c', 'npm test'], parsed_cmd: [{ type: 'unknown', cmd: 'npm test' }], status: 'completed', exit_code: 0, aggregated_output: 'ok' }),
    logItem({ type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'Footer added.' }] }),
    // Codex's own limit report, as it writes one with each token count.
    logLine({ type: 'token_count', info: null, rate_limits: { primary: { used_percent: 42, window_minutes: 10080, resets_at: Math.floor(Date.now() / 1000) + 86400 * 3 }, secondary: null, plan_type: 'plus' } })
  ].join('\n') + '\n'
)
fs.writeFileSync(path.join(userData, 'codex-threads.json'), JSON.stringify({ 'live-session-1': 'live-thread-0001' }))
// The models Codex offers, as Codex keeps them: one hidden, two listed (the first is its default).
fs.writeFileSync(
  path.join(codexHome, 'models_cache.json'),
  JSON.stringify({
    models: [
      { slug: 'hidden-one', display_name: 'Hidden', visibility: 'hide', priority: 1, supported_reasoning_levels: [{ effort: 'low' }] },
      { slug: 'model-a', display_name: 'Model A', visibility: 'list', priority: 2, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }] },
      { slug: 'model-b', display_name: 'Model B', visibility: 'list', priority: 3, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }] }
    ]
  })
)
const codexArgs = path.join(tmp, 'codex-args.txt')

// Both fakes note what they were asked, in their own files.
const claudeAsked = path.join(tmp, 'claude.txt')
const codexAsked = path.join(tmp, 'codex.txt')
const answer = JSON.stringify({ action: 'extended', id: '1', title: 'Shop page', summary: 'Folded into task 1.' })
fs.writeFileSync(
  path.join(tmp, 'fake-claude.cjs'),
  `const fs = require('fs'); const a = process.argv.slice(2)
if (a[0] === 'agents') { process.stdout.write('[]'); process.exit(0) }
let input = ''; process.stdin.on('data', (d) => (input += d)); process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(claudeAsked)}, input + '\\n----\\n')
  const at = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : '' }
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', structured_output: ${answer}, session_id: at('--session-id'), total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } }))
})\n`
)
fs.writeFileSync(
  path.join(tmp, 'fake-codex.cjs'),
  `const fs = require('fs'); const a = process.argv.slice(2)
if (a[0] === 'login') process.exit(a[1] === 'status' ? 0 : 1)
let input = ''; process.stdin.on('data', (d) => (input += d)); process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(codexAsked)}, input + '\\n----\\n')
  fs.appendFileSync(${JSON.stringify(codexArgs)}, JSON.stringify(a) + '\\n')
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
  say({ type: 'thread.started', thread_id: 'thread-' + Date.now() })
  const text = ${JSON.stringify(answer)}
  say({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text } })
  const o = a.indexOf('-o'); if (o >= 0) fs.writeFileSync(a[o + 1], text)
  say({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 20, reasoning_output_tokens: 0 } })
})\n`
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
const check = (ok, what) => {
  console.log(`${ok ? '  ok ' : ' FAIL'}  ${what}`)
  if (!ok) failures++
}
const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const child = spawn(electron, [root, '--disable-features=CalculateNativeWinOcclusion', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userData}`], {
  env: {
    ...process.env,
    AGENT_SHIP_PORT: String(HOOK_PORT),
    AGENT_SHIP_SKIP_HOOKS: '1',
    // The real Codex keeps its sign-in in its own home: only the stand-in gets one of its own.
    ...(process.env.REAL_CODEX ? {} : { CODEX_HOME: codexHome }),
    AGENT_SHIP_CLAUDE_CMD: JSON.stringify([process.execPath, path.join(tmp, 'fake-claude.cjs')]),
    ...(process.env.REAL_CODEX ? {} : { AGENT_SHIP_CODEX_CMD: JSON.stringify([process.execPath, path.join(tmp, 'fake-codex.cjs')]) })
  },
  stdio: 'ignore'
})
const killApp = () => {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGTERM')
}
const asked = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')

try {
  let target = ''
  for (let i = 0; i < 60 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl ?? ''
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
    if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg)
  }
  const evalJs = (expression) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, (msg) => (msg.error || msg.result?.exceptionDetails ? reject(new Error(JSON.stringify(msg.error ?? msg.result.exceptionDetails))) : resolve(msg.result.result.value)))
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
    })
  for (let i = 0; i < 40 && !(await evalJs('Boolean(window.agentShip)').catch(() => false)); i++) await sleep(250)

  // Updates: the app knows its own version, and that a development run cannot replace itself.
  const upd = await evalJs('window.agentShip.updateState()')
  check(upd?.current === JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version && Boolean(upd?.manual) && upd?.auto === false, `the Updates panel knows this version (${JSON.stringify(upd && { current: upd.current, auto: upd.auto, manual: Boolean(upd.manual) })})`)

  // Settings, Advanced: the saved change was applied at start, in the window too; the one that did not fit was not.
  const running = await evalJs('window.agentShip.configRunning')
  check(JSON.stringify(running) === JSON.stringify({ 'limits.MONEY.interviewCapUsd': 12 }), `the saved config change was applied at start (${JSON.stringify(running)})`)
  const resaved = await evalJs("window.agentShip.saveConfig({ 'router.ROLES.planner.balanced': 'opus|high', 'router.ROLES.planner.fast': 'gpt|high' })")
  const onDisk = JSON.parse(fs.readFileSync(path.join(userData, 'config-overrides.json'), 'utf8'))
  check(JSON.stringify(onDisk) === JSON.stringify({ 'router.ROLES.planner.balanced': 'opus|high' }) && resaved?.rejected?.length === 1, `a config change is saved, and one that does not fit is refused (${JSON.stringify(onDisk)})`)

  const settings = await evalJs('window.agentShip.getModels()')
  check(settings?.jobs?.plan === 'openai', 'the app read who does each job')
  const status = await evalJs('window.agentShip.modelStatus()')
  check(Array.isArray(status) && status.length === 5 && status.some((s) => s.id === 'google' && s.state === 'coming') && status.some((s) => s.id === 'openai' && s.state === 'ready'), `the panel hears about every company (${JSON.stringify(status?.map((s) => `${s.id}:${s.state}`))})`)

  const first = await evalJs(`window.agentShip.addTaskToPlan('p1', 'Add a footer with the opening hours')`)
  if (process.env.REAL_CODEX) {
    console.log('   real Codex answered:', JSON.stringify(first), '\n   plan now:', JSON.stringify(fs.readFileSync(path.join(project, 'planning', 'PLAN.md'), 'utf8')))
    // Live's view of that real step, read from the log the real Codex wrote.
    const real = Object.keys(sessionsOf(JSON.parse(fs.readFileSync(path.join(userData, 'codex-threads.json'), 'utf8')))).find((k) => k !== 'live-session-1')
    const seen = real ? await evalJs(`window.agentShip.readMind(${JSON.stringify(real)})`) : null
    console.log(`   Live sees the real step: model=${seen?.model} steps=${seen?.steps?.length}`)
    for (const st of seen?.steps ?? []) console.log(`     ${st.kind} ${st.tool ?? ''} ${(st.text || '(thought, no words kept)').replace(/\s+/g, ' ').slice(0, 90)}${st.ok === false ? ' ✗' : ''}`)
    check(Boolean(seen?.found && seen.steps.length >= 2), 'Live reads the real Codex step')
  }
  else check(asked(codexAsked).includes('opening hours'), 'planning went to Codex')
  check(!asked(claudeAsked).includes('opening hours'), 'and not to Claude')
  check(first?.ok === true, `the plan change came back from Codex (${JSON.stringify(first)})`)

  if (!process.env.REAL_CODEX) {
    // The models Codex lists, its default first, the hidden one left out.
    const list = await evalJs("window.agentShip.listModels('openai')")
    check(JSON.stringify(list?.map((m) => m.id)) === JSON.stringify(['model-a', 'model-b']), `the panel lists the models Codex offers (${JSON.stringify(list?.map((m) => m.id))})`)
    // Model B chosen: Codex is asked for it by name, at an effort it takes (it has nothing above medium).
    await evalJs("window.agentShip.setModels({ primary: 'anthropic', jobs: { plan: 'openai' }, models: { openai: 'model-b' } })")
    await evalJs("window.agentShip.addTaskToPlan('p1', 'Add a newsletter sign-up')")
    const last = fs.readFileSync(codexArgs, 'utf8').trim().split('\n').pop()
    const args = JSON.parse(last)
    check(args[args.indexOf('-m') + 1] === 'model-b', 'the chosen model reaches Codex')
    check(args.includes('model_reasoning_effort="medium"') || args.includes('model_reasoning_effort="low"'), `at an effort that model takes (${args.find((x) => x.startsWith('model_reasoning_effort'))})`)
  }

  await evalJs(`window.agentShip.setModels({ primary: 'anthropic', jobs: {}, models: {} })`)
  await evalJs(`window.agentShip.addTaskToPlan('p1', 'Add a contact form')`)
  check(asked(claudeAsked).includes('contact form'), 'moved back to Claude, the next ask went to Claude')
  check(!asked(codexAsked).includes('contact form'), 'and not to Codex')
  check(JSON.parse(fs.readFileSync(path.join(userData, 'models.json'), 'utf8')).jobs.plan === undefined, 'the choice was saved')

  if (!process.env.REAL_CODEX) {
    // The usage bars: what is left of the Codex plan, read from Codex's own logs.
    const usage = await evalJs('window.agentShip.codexUsage()')
    const w = usage?.windows?.[0]
    check(w?.label === 'Week' && Math.abs(w.used - 0.42) < 0.001 && usage.plan === 'plus', `the Codex bars read Codex's own limit report (${JSON.stringify(w && { label: w.label, used: w.used, plan: usage.plan })})`)
  }

  // The Live tab reads a Codex step from its own log, and does not pretend it can be paused.
  if (!process.env.REAL_CODEX) {
  const mind = await evalJs("window.agentShip.readMind('live-session-1')")
  check(mind?.agent === 'codex' && mind.model === 'gpt-6-luna', 'Live reads a Codex step from its own log')
  check(JSON.stringify(mind?.steps?.map((x) => [x.kind, x.tool ?? '', x.text])) === JSON.stringify([['prompt', '', 'Build the footer.'], ['tool', 'Shell', 'npm test'], ['say', '', 'Footer added.']]), `and shows what it was asked, ran and said (${JSON.stringify(mind?.steps?.map((x) => x.text))})`)
  check((await evalJs("window.agentShip.controlSession('live-session-1', { kind: 'pause' })")) === false, 'a Codex step is not offered a pause it cannot take')
  }
} catch (err) {
  console.error(err)
  failures++
} finally {
  killApp()
  await sleep(1000)
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
console.log(failures ? `\n${failures} Models check(s) failed` : '\nAll Models checks passed')
process.exit(failures ? 1 : 0)
