// Autopilot v8's new pieces in the engine: an independent reviewer whose
// rejection is a REPAIR of the builder's own session, a question gate that
// costs nothing unless the builder asked, and the brain and MCP servers a step
// can be given. Fake CLI, real git.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { emptyBlueprint } from '../../shared/flows/patterns'
import { foldRun, type RunEvent } from '../../shared/flows/runs'
import type { Blueprint, BlueprintNode } from '../../shared/flows/schema'
import { AGENT_DENIED, buildClaudeArgs, NO_LEAN, type AgentAdapter, type StepRequest, type StepResult } from './adapter'
import { questionIn, RunEngine } from './runner'

let root: string
let repo: string
const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim()

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-test-'))
  repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'core.autocrlf', 'false')
  git(repo, 'config', 'user.name', 't')
  git(repo, 'config', 'user.email', 't@t')
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'init')
})

// A process a test started can hold the folder a moment longer on a busy Windows machine: never fail over a temp folder.
afterEach(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  } catch {
    // The system clears its temp folder.
  }
})

const ok = (over: Partial<StepResult> = {}): StepResult => ({ ok: true, result: 'done', costUsd: 0.05, tokens: 100, sessionId: 's', budgetExhausted: false, timedOut: false, cancelled: false, ...over })

class Fake implements AgentAdapter {
  reqs: StepRequest[] = []
  constructor(private readonly handler: (req: StepRequest, n: number) => StepResult) {}
  async run(req: StepRequest): Promise<StepResult> {
    this.reqs.push(req)
    // The real CLI reports back the session it ran, which is the one asked for.
    return { ...this.handler(req, this.reqs.length), sessionId: req.sessionId }
  }
}

function harness(adapter: AgentAdapter, brainDir?: string): { engine: RunEngine; events: RunEvent[] } {
  const events: RunEvent[] = []
  const engine = new RunEngine({ adapter, worktreeRoot: path.join(root, 'wt'), emit: (e) => events.push(e), brainDir })
  return { engine, events }
}

/** build (brain, docs) → ask (only on a question) → review (repairs the builder). */
function flow(): Blueprint {
  const bp = emptyBlueprint('v8 core')
  bp.defaultBudget = { maxUsd: 1 }
  const node = (n: BlueprintNode): BlueprintNode => n
  bp.nodes.push(
    node({ id: 'build', kind: 'agent', label: 'Builder', position: { x: 1, y: 0 }, config: { role: 'Builder', model: 'default', prompt: 'Build {{task}}', worktree: true, access: 'edit', tools: [], outputSchema: '', brain: true, mcp: ['docs'] } }),
    node({ id: 'ask', kind: 'gate', label: 'Question?', position: { x: 2, y: 0 }, budget: { maxRetries: 3 }, config: { check: 'human', askOnly: true, command: '', instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] } }),
    node({ id: 'review', kind: 'gate', label: 'Reviewer', position: { x: 3, y: 0 }, budget: { maxRetries: 2 }, config: { check: 'agent', repairOnFail: true, command: '', instructions: '', agentPrompt: 'Review the diff against {{task}}.', agentModel: 'sonnet', agentTools: ['Bash(git diff*)'] } })
  )
  bp.edges.push(
    { id: 'e1', from: 'start', to: 'build', type: 'control', condition: 'always' },
    { id: 'e2', from: 'build', to: 'ask', type: 'branch', condition: 'always' },
    { id: 'e3', from: 'ask', to: 'review', type: 'verdict', condition: 'pass' },
    { id: 'e4', from: 'ask', to: 'build', type: 'verdict', condition: 'fail' },
    { id: 'e5', from: 'review', to: 'build', type: 'verdict', condition: 'fail' }
  )
  return bp
}

const start = (engine: RunEngine, bp: Blueprint) =>
  engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: 'v8', blueprint: bp, inputs: { task: 'a login page' } })

const isReview = (r: StepRequest): boolean => Boolean(r.jsonSchema)
const isBuild = (r: StepRequest): boolean => r.access === 'edit'

describe('the reviewer gate', () => {
  it('a rejection goes back to the builder as a repair of its OWN session, and acceptance passes the run', async () => {
    let reviews = 0
    const fake = new Fake((req) => {
      if (isBuild(req)) {
        fs.appendFileSync(path.join(req.cwd, 'login.ts'), `// edit ${Date.now()}\n`)
        return ok({ result: 'Built the login page.' })
      }
      reviews++
      return reviews === 1 ? ok({ structured: { done: false, reason: 'BLOCKER: login.ts has no test for a wrong password.' } }) : ok({ structured: { done: true, reason: 'No blockers.' } })
    })
    const { engine, events } = harness(fake)
    const s = await start(engine, flow())
    if (!s.ok) throw new Error(s.error)
    await engine.whenDone(s.runId)

    expect(foldRun(events)!.status).toBe('passed')
    const builds = fake.reqs.filter(isBuild)
    expect(builds).toHaveLength(2)
    expect(builds[1].resume).toBe(true)
    expect(builds[1].sessionId).toBe(builds[0].sessionId)
    expect(builds[1].prompt).toMatch(/independent reviewer/)
    expect(builds[1].prompt).toContain('no test for a wrong password')
    // The reviewer reads the builder's branch, read-only, with git diff allowed.
    const review = fake.reqs.find(isReview)!
    expect(review.cwd).toBe(builds[0].cwd)
    expect(review.access).toBe('read')
    expect(review.tools).toContain('Bash(git diff*)')
  })

  it('stops, saying what the reviewer last said, when it never accepts', async () => {
    const fake = new Fake((req) => {
      if (isBuild(req)) {
        fs.appendFileSync(path.join(req.cwd, 'x.ts'), `${Math.random()}\n`)
        return ok()
      }
      return ok({ structured: { done: false, reason: 'Still no test.' } })
    })
    const { engine, events } = harness(fake)
    const s = await start(engine, flow())
    if (!s.ok) throw new Error(s.error)
    await engine.whenDone(s.runId)
    const v = foldRun(events)!
    expect(v.status).toBe('failed')
    expect(v.reason).toMatch(/reviewer still did not accept the work after 3 rounds.*Still no test/)
  })
})

describe('the question gate', () => {
  it('costs nothing and asks nobody when the builder did not ask', async () => {
    const fake = new Fake((req) => (isReview(req) ? ok({ structured: { done: true, reason: 'ok' } }) : ok({ result: 'Built it.' })))
    const { engine, events } = harness(fake)
    const s = await start(engine, flow())
    if (!s.ok) throw new Error(s.error)
    await engine.whenDone(s.runId)
    expect(events.some((e) => e.type === 'gate.awaiting')).toBe(false)
    expect(foldRun(events)!.status).toBe('passed')
  })

  it('a QUESTION parks the run with the question; the answer resumes the same builder session', async () => {
    let builds = 0
    const fake = new Fake((req) => {
      if (isReview(req)) return ok({ structured: { done: true, reason: 'ok' } })
      builds++
      return builds === 1
        ? ok({ result: 'I built the form.\nQUESTION: Should a wrong password return 401 or redirect to /login? I recommend 401.' })
        : ok({ result: 'Used 401 as you said.' })
    })
    const { engine, events } = harness(fake)
    const s = await start(engine, flow())
    if (!s.ok) throw new Error(s.error)
    for (let i = 0; i < 200 && !events.some((e) => e.type === 'gate.awaiting'); i++) await new Promise((r) => setTimeout(r, 25))
    const waiting = foldRun(events)!
    expect(waiting.status).toBe('awaiting')
    expect(waiting.nodes.ask.detail).toMatch(/401 or redirect to \/login/)

    engine.decide(s.runId, true, '401, the API is used by the mobile app too.')
    await engine.whenDone(s.runId)
    const second = fake.reqs.filter(isBuild)[1]
    expect(second.resume).toBe(true)
    expect(second.prompt).toMatch(/You asked a question/)
    expect(second.prompt).toContain('A: 401, the API is used by the mobile app too.')
    expect(foldRun(events)!.status).toBe('passed')
  })

  it('reads a QUESTION line anywhere in the reply, and only that', () => {
    expect(questionIn('Done.\n\nQUESTION: Postgres or SQLite?\nI lean Postgres.')).toBe('Postgres or SQLite?\nI lean Postgres.')
    expect(questionIn('question: lower case too')).toBe('lower case too')
    expect(questionIn('No question here; the word QUESTION: is mid-line.')).toBeNull()
    expect(questionIn('')).toBeNull()
  })
})

describe('what a step is given beyond its prompt', () => {
  it('a brain step loads the plugin and its MCP servers, and may use skills, subagents and those servers', async () => {
    const fake = new Fake((req) => (isReview(req) ? ok({ structured: { done: true, reason: 'ok' } }) : ok()))
    const { engine } = harness(fake, '/opt/agent-ship/brain')
    const s = await start(engine, flow())
    if (!s.ok) throw new Error(s.error)
    await engine.whenDone(s.runId)
    const build = fake.reqs.find(isBuild)!
    expect(build.pluginDirs).toEqual(['/opt/agent-ship/brain'])
    expect(JSON.parse(build.mcpConfig!).mcpServers.context7.args).toContain('@upstash/context7-mcp@4.4.4')
    expect(build.tools).toEqual(expect.arrayContaining(['Skill', 'Agent', 'mcp__context7']))
    // The reviewer is given neither.
    const review = fake.reqs.find(isReview)!
    expect(review.pluginDirs).toBeUndefined()
    expect(review.mcpConfig).toBeUndefined()
  })

  it('without an installed brain, the step runs without it rather than failing', async () => {
    const fake = new Fake((req) => (isReview(req) ? ok({ structured: { done: true, reason: 'ok' } }) : ok()))
    const { engine } = harness(fake)
    const s = await start(engine, flow())
    if (!s.ok) throw new Error(s.error)
    await engine.whenDone(s.runId)
    expect(fake.reqs.find(isBuild)!.pluginDirs).toBeUndefined()
  })

  it('turns them into CLI flags: the plugin, only these servers, and skills left on', () => {
    const lean = { ...NO_LEAN, excludeDynamic: true, noSlash: true, strictMcp: true, tools: true }
    const base: StepRequest = { prompt: '', cwd: '/w', sessionId: 'id', resume: false, model: 'default', access: 'edit', tools: [], maxUsd: 1, jsonSchema: '', env: {}, timeoutMs: 1, signal: new AbortController().signal }
    const plain = buildClaudeArgs(base, lean)
    expect(plain).toContain('--disable-slash-commands')
    expect(plain).toContain('--strict-mcp-config')
    const given = buildClaudeArgs({ ...base, pluginDirs: ['/b'], mcpConfig: '{"mcpServers":{}}', tools: ['Skill', 'mcp__context7'] }, lean)
    expect(given).not.toContain('--disable-slash-commands')
    expect(given.slice(given.indexOf('--plugin-dir'), given.indexOf('--plugin-dir') + 2)).toEqual(['--plugin-dir', '/b'])
    expect(given.slice(given.indexOf('--mcp-config'), given.indexOf('--mcp-config') + 3)).toEqual(['--mcp-config', '{"mcpServers":{}}', '--strict-mcp-config'])
  })
})

describe('the brain’s test guard', () => {
  const guard = path.resolve(import.meta.dirname, '../../../agents/toolkit/hooks/guard-tests.js')
  const run = (payload: object): string => spawnSync(process.execPath, [guard], { input: JSON.stringify(payload), encoding: 'utf8' }).stdout

  it('refuses an edit that adds a skip, a focus or pass-with-no-tests, and says why', () => {
    const out = JSON.parse(run({ tool_name: 'Edit', tool_input: { file_path: 'a.test.ts', old_string: "it('x', () => {", new_string: "it.skip('x', () => {" } }))
    expect(out.hookSpecificOutput.permissionDecision).toBe('deny')
    expect(out.hookSpecificOutput.permissionDecisionReason).toMatch(/switch tests off.*a\.test\.ts/)
    expect(run({ tool_name: 'Write', tool_input: { file_path: 'package.json', content: '"test": "vitest --passWithNoTests"' } })).toMatch(/deny/)
    expect(run({ tool_name: 'MultiEdit', tool_input: { file_path: 't.py', edits: [{ old_string: 'def test_a', new_string: '@pytest.mark.skip\ndef test_a' }] } })).toMatch(/deny/)
  })

  it('lets through edits that keep an existing skip, and everything else', () => {
    expect(run({ tool_name: 'Edit', tool_input: { file_path: 'a.test.ts', old_string: "it.skip('old', f)", new_string: "it.skip('old', g)" } })).toBe('')
    expect(run({ tool_name: 'Edit', tool_input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } })).toBe('')
    expect(run({ tool_name: 'Read', tool_input: { file_path: 'a.ts' } })).toBe('')
  })
})

describe('routed steps', () => {
  /** The same flow, with the router choosing for builder and reviewer, and the reviewer given a browser. */
  function routed(): Blueprint {
    const bp = flow()
    for (const n of bp.nodes) {
      if (n.kind === 'agent') n.config = { ...n.config, route: { role: 'build', kind: 'feature' } }
      if (n.kind === 'gate' && n.id === 'review') n.config = { ...n.config, agentRoute: { role: 'review', kind: 'ui' }, agentMcp: ['browser'] }
    }
    return bp
  }

  it('picks each attempt\'s model and effort, climbing after a rejection, and says why', async () => {
    let reviews = 0
    const fake = new Fake((req) => {
      if (isBuild(req)) {
        fs.appendFileSync(path.join(req.cwd, 'login.ts'), `// edit ${Date.now()}\n`)
        return ok({ result: 'Built it.' })
      }
      reviews++
      return ok({ structured: reviews === 1 ? { done: false, reason: 'BLOCKER: no test.' } : { done: true, reason: 'Fine.' } })
    })
    const { engine, events } = harness(fake)
    const s = await start(engine, routed())
    if (!s.ok) throw new Error(s.error)
    await engine.whenDone(s.runId)

    expect(foldRun(events)!.status).toBe('passed')
    const builds = fake.reqs.filter(isBuild)
    expect(builds.map((b) => [b.model, b.effort])).toEqual([
      ['sonnet', 'high'],
      ['sonnet', 'xhigh']
    ])
    const started = events.filter((e): e is Extract<RunEvent, { type: 'node.started' }> => e.type === 'node.started' && e.nodeId === 'build')
    expect(started[1]).toMatchObject({ model: 'sonnet', effort: 'xhigh' })
    expect(started[1].why).toMatch(/second try/)

    // The reviewer of something people see: a stronger model, and a browser to look with.
    const review = fake.reqs.find(isReview)!
    expect(review).toMatchObject({ model: 'opus', effort: 'medium', fallbackModels: ['sonnet'] })
    expect(review.mcpConfig).toContain('@playwright/mcp')
    expect(review.tools).toContain('mcp__playwright')
  })
})

describe('the CLI arguments for routing', () => {
  it('names the fallback models, and keeps server tools out of the built-in tool list', () => {
    const lean = { ...NO_LEAN, tools: true, fallback: true }
    const args = buildClaudeArgs({ prompt: 'x', cwd: '.', sessionId: 's', resume: false, model: 'opus', fallbackModels: ['sonnet'], access: 'read', tools: ['Bash(npm run *)', 'mcp__playwright'], maxUsd: 1, jsonSchema: '', env: {}, timeoutMs: 1, signal: new AbortController().signal, mcpConfig: '{}' }, lean)
    expect(args.join(' ')).toContain('--fallback-model sonnet')
    const tools = args.slice(args.indexOf('--tools') + 1, args.indexOf('--permission-mode'))
    // A step with Bash can stop the server it starts: a headless session waits for every background task.
    expect(tools).toEqual(['Read', 'Glob', 'Grep', 'Bash', 'TaskOutput', 'TaskStop', 'ToolSearch'])
    expect(args.slice(args.indexOf('--allowedTools') + 1)).toContain('mcp__playwright')
  })

  it('denies every step what only Agent Ship may do, and keeps the allow-list last', () => {
    const args = buildClaudeArgs({ prompt: 'x', cwd: '.', sessionId: 's', resume: false, model: 'opus', access: 'edit', tools: ['Bash'], maxUsd: 1, jsonSchema: '', env: {}, timeoutMs: 1, signal: new AbortController().signal })
    const denied = args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--allowedTools'))
    expect(denied).toEqual(AGENT_DENIED)
    expect(denied).toEqual(expect.arrayContaining(['PowerShell', 'Bash(git push*)', 'Bash(git checkout*)', 'Bash(gh *)']))
    expect(args.slice(args.indexOf('--allowedTools') + 1)).toEqual(['Read', 'Glob', 'Grep', 'Bash', 'TaskOutput', 'TaskStop'])
  })

  it('leaves no saved session for a one-shot helper call, but never drops one that is being resumed', () => {
    const lean = { ...NO_LEAN, noPersist: true }
    const req = { prompt: 'x', cwd: '.', sessionId: 's', resume: false, model: 'haiku', access: 'read' as const, tools: [], maxUsd: 0.05, jsonSchema: '', env: {}, timeoutMs: 1, signal: new AbortController().signal }
    expect(buildClaudeArgs({ ...req, ephemeral: true }, lean)).toContain('--no-session-persistence')
    expect(buildClaudeArgs(req, lean)).not.toContain('--no-session-persistence')
    expect(buildClaudeArgs({ ...req, ephemeral: true, resume: true }, lean)).not.toContain('--no-session-persistence')
    // An older CLI without the flag is never handed it.
    expect(buildClaudeArgs({ ...req, ephemeral: true }, NO_LEAN)).not.toContain('--no-session-persistence')
  })

  it('a helper call reads only the person’s own Claude settings, never a repository’s hooks', () => {
    const lean = { ...NO_LEAN, settingSources: true }
    const req = { prompt: 'x', cwd: '.', sessionId: 's', resume: false, model: 'haiku', access: 'read' as const, tools: [], maxUsd: 0.05, jsonSchema: '', env: {}, timeoutMs: 1, signal: new AbortController().signal }
    const helper = buildClaudeArgs({ ...req, ephemeral: true }, lean)
    expect(helper.slice(helper.indexOf('--setting-sources'), helper.indexOf('--setting-sources') + 2)).toEqual(['--setting-sources', 'user'])
    // A step the person started works in their project as Claude Code would there.
    expect(buildClaudeArgs(req, lean)).not.toContain('--setting-sources')
    expect(buildClaudeArgs({ ...req, ephemeral: true }, NO_LEAN)).not.toContain('--setting-sources')
  })

  it('gives a builder web lookups only when its step allows them, and subagents with the brain', () => {
    const lean = { ...NO_LEAN, tools: true }
    const req = { prompt: 'x', cwd: '.', sessionId: 's', resume: false, model: 'opus', access: 'edit' as const, tools: ['WebSearch', 'Bash(npm *)'], maxUsd: 1, jsonSchema: '', env: {}, timeoutMs: 1, signal: new AbortController().signal, leanTools: true, pluginDirs: ['brain'] }
    const tools = (a: string[]): string[] => a.slice(a.indexOf('--tools') + 1, a.indexOf('--permission-mode'))
    expect(tools(buildClaudeArgs(req, lean))).toEqual(expect.arrayContaining(['WebSearch', 'Skill', 'Agent']))
    expect(tools(buildClaudeArgs(req, lean))).not.toContain('WebFetch')
    expect(tools(buildClaudeArgs({ ...req, tools: [], pluginDirs: undefined }, lean))).not.toContain('WebSearch')
  })
})
