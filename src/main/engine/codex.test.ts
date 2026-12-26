import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_MODEL_SETTINGS, parseModelSettings, providerFor, type ModelSettings } from '../../shared/models/providers'
import type { AgentAdapter, StepRequest, StepResult } from './adapter'
import { buildCodexArgs, CodexAdapter, codexEffort, codexMcpArgs, codexSkillsIndex, codexTokens, usageSince, codexPrice, codexCost, CODEX_PRICE, looseNulls, readCodexLine, strictSchema } from './codex'
import { mcpConfigJson } from '../../shared/toolkit'
import { DispatchAdapter } from './dispatch'

// A stand-in for `codex exec --json`, speaking the event stream OpenAI documents: thread.started with a
// thread_id, item events, and turn.completed with token usage. It notes how it was called.
let dir = ''
let calls = ''
const FAKE = `
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const args = process.argv.slice(2)
let input = ''
process.stdin.on('data', (d) => (input += d))
process.stdin.on('end', () => {
  fs.appendFileSync(process.env.FAKE_CODEX_CALLS, JSON.stringify({ args, input, gitConfig: process.env.GIT_CONFIG_GLOBAL && fs.existsSync(process.env.GIT_CONFIG_GLOBAL) ? fs.readFileSync(process.env.GIT_CONFIG_GLOBAL, 'utf8') : null }) + '\\n')
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
  if (process.env.FAKE_CODEX_SIGNED_OUT) { process.stderr.write('Error: Not logged in. Please run codex login\\n'); process.exit(1) }
  const r = args.indexOf('resume')
  const thread = r >= 0 ? args[r + 1] : crypto.randomUUID()
  say({ type: 'thread.started', thread_id: thread })
  say({ type: 'turn.started' })
  say({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: 'bash -lc ls', status: 'in_progress' } })
  if (args.includes('workspace-write')) fs.writeFileSync(path.join(args[args.indexOf('-C') + 1], 'made-by-codex.txt'), 'hi')
  const schema = args.includes('--output-schema')
  const text = schema ? JSON.stringify({ verdict: 'yes', reason: 'looks right' }) : 'Done: added the file.'
  say({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text } })
  const o = args.indexOf('-o'); if (o >= 0) fs.writeFileSync(args[o + 1], text)
  const big = Number(process.env.FAKE_CODEX_OUTPUT || 122)
  say({ type: 'turn.completed', usage: { input_tokens: 24763, cached_input_tokens: 24448, output_tokens: big, reasoning_output_tokens: 0 } })
  // Seen with the real CLI on Windows: done, but the process stays up.
  if (process.env.FAKE_CODEX_LINGER) setInterval(() => {}, 1000)
})
`

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-codex-test-'))
  fs.writeFileSync(path.join(dir, 'fake-codex.cjs'), FAKE)
  calls = path.join(dir, 'calls.jsonl')
  process.env.AGENT_SHIP_CODEX_CMD = JSON.stringify([process.execPath, path.join(dir, 'fake-codex.cjs')])
  process.env.FAKE_CODEX_CALLS = calls
})
afterAll(() => {
  delete process.env.AGENT_SHIP_CODEX_CMD
  fs.rmSync(dir, { recursive: true, force: true })
})
afterEach(() => {
  delete process.env.FAKE_CODEX_SIGNED_OUT
  delete process.env.FAKE_CODEX_OUTPUT
  delete process.env.FAKE_CODEX_LINGER
  fs.rmSync(calls, { force: true })
})

const lastCall = (): { args: string[]; input: string; gitConfig: string | null } => {
  const lines = fs.readFileSync(calls, 'utf8').trim().split('\n')
  return JSON.parse(lines[lines.length - 1])
}

const step = (over: Partial<StepRequest> = {}): StepRequest => ({
  prompt: 'Add a file.',
  cwd: dir,
  sessionId: 'engine-session-1',
  resume: false,
  model: 'opus',
  access: 'edit',
  tools: [],
  maxUsd: 1,
  jsonSchema: '',
  env: {},
  timeoutMs: 30_000,
  signal: new AbortController().signal,
  ...over
})

describe('Codex as an agent', () => {
  it('runs a step headless: prompt on stdin, its own folder writable, nothing ever asked', () => {
    const edit = buildCodexArgs(step(), {})
    expect(edit.slice(0, 2)).toEqual(['exec', '--json'])
    expect(edit).toEqual(expect.arrayContaining(['--sandbox', 'workspace-write', '-C', dir, '-c', 'approval_policy="never"', '-c', 'sandbox_workspace_write.network_access=false']))
    expect(edit[edit.length - 1]).toBe('-')
    expect(edit.join(' ')).not.toContain('Add a file')
    // Never the switch that turns the sandbox off.
    expect(edit.join(' ')).not.toMatch(/yolo|dangerously|bypass/)
    expect(buildCodexArgs(step({ access: 'read' }), {})).toEqual(expect.arrayContaining(['--sandbox', 'read-only']))
  })

  it("runs Codex's own model at the step's effort, unless a model is named", () => {
    expect(codexEffort({ model: 'haiku' })).toBe('low')
    expect(codexEffort({ model: 'sonnet' })).toBe('medium')
    expect(codexEffort({ model: 'opus', effort: 'max' })).toBe('high')
    // As high as the model takes, and never a level it would refuse.
    const luna = ['low', 'medium', 'high', 'xhigh', 'max']
    expect(codexEffort({ model: 'opus', effort: 'max' }, luna)).toBe('max')
    expect(codexEffort({ model: 'opus', effort: 'xhigh' }, ['low', 'medium', 'high'])).toBe('high')
    expect(codexEffort({ model: 'haiku', effort: 'low' }, ['medium', 'high'])).toBe('medium')
    expect(buildCodexArgs(step({ effort: 'xhigh' }), { efforts: luna })).toContain('model_reasoning_effort="xhigh"')
    expect(buildCodexArgs(step({ model: 'opus' }), {})).not.toContain('-m')
    expect(buildCodexArgs(step(), { model: 'gpt-5-codex' })).toEqual(expect.arrayContaining(['-m', 'gpt-5-codex']))
    expect(buildCodexArgs(step(), { thread: 't-1' }).slice(-3)).toEqual(['resume', 't-1', '-'])
  })

  it("gives Codex the step's MCP servers (the browser, docs) as settings, their tools approved", () => {
    const args = codexMcpArgs(mcpConfigJson(['browser'], 'win32', 'msedge'))
    expect(args).toEqual(expect.arrayContaining(['mcp_servers.playwright.command="cmd"', 'mcp_servers.playwright.startup_timeout_sec=60', 'mcp_servers.playwright.default_tools_approval_mode="approve"']))
    const list = args.find((a) => a.startsWith('mcp_servers.playwright.args='))!
    expect(JSON.parse(list.slice(list.indexOf('=') + 1))).toEqual(['/c', 'npx', '-y', '@playwright/mcp@0.0.83', '--headless', '--isolated', '--viewport-size', '1280,800', '--browser', 'msedge'])
    expect(buildCodexArgs(step({ mcpConfig: mcpConfigJson(['docs'], 'linux') }), {})).toContain('mcp_servers.context7.command="npx"')
    expect(codexMcpArgs(undefined)).toEqual([])
    expect(codexMcpArgs('{bad json')).toEqual([])
  })

  it('starts the servers by full path, with Agent Ship’s own PATH, never the project’s node_modules/.bin first', () => {
    const launch = { command: '/usr/local/bin/npx', prefix: [], path: '/usr/local/bin:/usr/bin' }
    const json = JSON.parse(mcpConfigJson(['docs'], 'linux', null, launch)) as { mcpServers: Record<string, { command: string; args: string[]; env: { PATH: string } }> }
    expect(json.mcpServers.context7).toMatchObject({ command: '/usr/local/bin/npx', env: { PATH: '/usr/local/bin:/usr/bin' } })
    expect(json.mcpServers.context7.args[0]).toBe('-y')
    const args = codexMcpArgs(mcpConfigJson(['docs'], 'linux', null, launch))
    expect(args).toEqual(expect.arrayContaining(['mcp_servers.context7.command="/usr/local/bin/npx"', 'mcp_servers.context7.env.PATH="/usr/local/bin:/usr/bin"']))
  })

  it("gives Codex Agent Ship's skills as an index it reads from, copying nothing into the project", async () => {
    const brain = path.join(dir, 'brain')
    fs.mkdirSync(path.join(brain, 'skills', 'spec-first'), { recursive: true })
    fs.writeFileSync(path.join(brain, 'skills', 'spec-first', 'SKILL.md'), '---\nname: spec-first\ndescription: Use when starting a task with a Done when line.\n---\n\n# Spec first\n')
    fs.mkdirSync(path.join(brain, 'skills', 'no-frontmatter'), { recursive: true })
    fs.writeFileSync(path.join(brain, 'skills', 'no-frontmatter', 'SKILL.md'), '# Nothing to index\n')
    const index = codexSkillsIndex([brain])
    expect(index).toContain("- spec-first: Use when starting a task with a Done when line. (" + path.join(brain, 'skills', 'spec-first', 'SKILL.md') + ')')
    expect(index).not.toContain('no-frontmatter')
    expect(codexSkillsIndex([])).toBe('')
    await new CodexAdapter().run(step({ access: 'read', pluginDirs: [brain] }))
    expect(lastCall().input).toContain('- spec-first:')
    expect(fs.existsSync(path.join(dir, '.agents'))).toBe(false)
  })

  it('reads the documented event stream', () => {
    expect(readCodexLine('{"type":"thread.started","thread_id":"0199a213"}')).toEqual({ thread: '0199a213' })
    expect(readCodexLine('{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","status":"in_progress"}}').said).toBe('Running bash -lc ls')
    expect(readCodexLine('{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"Repo contains docs."}}').message).toBe('Repo contains docs.')
    expect(readCodexLine('{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122,"reasoning_output_tokens":0}}').usage).toEqual({ input: 24763, cached: 24448, output: 122 })
    expect(readCodexLine('not json')).toEqual({})
  })

  it('does the work, says what it did, counts what it used, and keeps the engine its own session id', async () => {
    const threads = path.join(dir, 'threads.json')
    const codex = new CodexAdapter({ threadsFile: threads })
    const seen: string[] = []
    const r = await codex.run(step({ onActivity: (l) => seen.push(l) }))
    expect(r).toMatchObject({ ok: true, result: 'Done: added the file.', sessionId: 'engine-session-1' })
    // Billed tokens leave out cache reads, as for Claude: Codex's input counts them too.
    expect(r.tokens).toBe(24763 - 24448 + 122)
    expect(r.costUsd).toBeGreaterThan(0)
    expect(fs.existsSync(path.join(dir, 'made-by-codex.txt'))).toBe(true)
    expect(seen).toContain('Running bash -lc ls')
    // The folder is named first: Codex's shell has been seen starting elsewhere.
    expect(lastCall().input).toBe(`You are working in the folder ${dir}. Every file you read, create or change is inside it: use paths inside that folder.

Add a file.`)
    expect(codex.owns('engine-session-1')).toBe(true)
    // Git trusts the folder for this step (its sandbox runs as another user), and only for this step.
    expect(lastCall().gitConfig).toContain('[safe]')
    expect(lastCall().gitConfig).toContain('directory = *')

    // Resuming the engine's session resumes Codex's thread, even after a restart.
    const thread = JSON.parse(fs.readFileSync(threads, 'utf8')).threads['engine-session-1']
    const again = new CodexAdapter({ threadsFile: threads })
    // A resumed thread reports its running total: the run is charged what grew, not the first turn again.
    process.env.FAKE_CODEX_OUTPUT = '500'
    const resumed = await again.run(step({ resume: true, prompt: 'The tests failed. Fix them.' }))
    delete process.env.FAKE_CODEX_OUTPUT
    expect(resumed.ok).toBe(true)
    expect(resumed.tokens).toBe(500 - 122)
    expect(lastCall().args.slice(-3)).toEqual(['resume', thread, '-'])
    // A session Codex never started is not one it can carry on.
    expect((await again.run(step({ sessionId: 'a-claude-session', resume: true }))).error).toMatch(/cannot resume/)
  })

  it('charges a resumed thread what grew since its last total, and reads an older threads file', () => {
    const first = { input: 3_006_449, cached: 2_891_648, output: 74_725 }
    const both = { input: 8_146_717, cached: 7_964_800, output: 138_470 }
    expect(usageSince(first, undefined)).toEqual(first)
    expect(usageSince(both, first)).toEqual({ input: 8_146_717 - 3_006_449, cached: 7_964_800 - 2_891_648, output: 138_470 - 74_725 })
    // A smaller total is the turn's own.
    expect(usageSince(first, both)).toEqual(first)
    expect(codexTokens(both)).toBe(8_146_717 - 7_964_800 + 138_470)
    const old = path.join(dir, 'old-threads.json')
    fs.writeFileSync(old, JSON.stringify({ 'engine-session-9': 'thread-9' }))
    expect(new CodexAdapter({ threadsFile: old }).threadOf('engine-session-9')).toBe('thread-9')
  })

  it("prices each model at OpenAI's rate, an unknown one cautiously, and a step by the model that runs", async () => {
    expect(codexPrice('gpt-6-luna')).toEqual({ input: 0.1, cached: 0.01, output: 0.5 })
    expect(codexPrice('gpt-5.6-luna')).toEqual({ input: 0.2, cached: 0.02, output: 1.2 })
    expect(codexPrice('gpt-6.2-sol')).toEqual({ input: 2, cached: 0.1, output: 10 })
    expect(codexPrice('gpt-6-sol')).toEqual({ input: 2, cached: 0.2, output: 10 })
    expect(codexPrice('gpt-6.2-astra')).toEqual({ input: 8, cached: 0.4, output: 40 })
    expect(codexPrice('gpt-5.6-terra')).toEqual({ input: 2, cached: 0.2, output: 12 })
    expect(codexPrice('gpt-9-nova')).toEqual(CODEX_PRICE)
    expect(codexPrice(undefined)).toEqual(CODEX_PRICE)
    // The second real calculator run (0.5M fresh, 14M cached, 0.15M out on GPT-6 Luna): about 6.7 credits, $0.27.
    expect(codexCost({ input: 14_517_322, cached: 14_017_024, output: 154_689 }, codexPrice('gpt-6-luna'))).toBeCloseTo(0.267, 2)
    // The fake reports 24763 in (24448 cached) and 122 out.
    const luna = await new CodexAdapter({ runs: () => 'gpt-6-luna' }).run(step({ access: 'read' }))
    expect(luna.costUsd).toBeCloseTo((315 * 0.1 + 24448 * 0.01 + 122 * 0.5) / 1e6, 12)
    const unknown = await new CodexAdapter().run(step({ access: 'read' }))
    expect(unknown.costUsd).toBeCloseTo(codexCost({ input: 24763, cached: 24448, output: 122 }), 12)
  })

  it("runs each step on the rung of OpenAI's ladder its tier asks for, priced as that model, unless one is named", async () => {
    const offered = [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high', 'xhigh'] },
      { id: 'gpt-6-luna', name: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }
    ]
    const codex = new CodexAdapter({ ladder: () => offered })
    const plan = await codex.run(step({ access: 'read', model: 'opus', effort: 'max' }))
    expect(lastCall().args).toEqual(expect.arrayContaining(['-m', 'gpt-6.2-sol', 'model_reasoning_effort="xhigh"']))
    expect(plan.costUsd).toBeCloseTo(codexCost({ input: 24763, cached: 24448, output: 122 }, codexPrice('gpt-6.2-sol')), 12)
    const rename = await codex.run(step({ access: 'read', model: 'sonnet', effort: 'medium' }))
    expect(lastCall().args).toEqual(expect.arrayContaining(['-m', 'gpt-6-luna', 'model_reasoning_effort="medium"']))
    expect(rename.costUsd).toBeLessThan(plan.costUsd)
    // A model named in settings runs every step.
    await new CodexAdapter({ ladder: () => offered, model: () => 'gpt-6-luna' }).run(step({ access: 'read', model: 'opus' }))
    expect(lastCall().args).toEqual(expect.arrayContaining(['-m', 'gpt-6-luna']))
  })

  it('is done when its turn is done, even if the process stays up after it', async () => {
    process.env.FAKE_CODEX_LINGER = '1'
    const started = Date.now()
    const r = await new CodexAdapter({ settleMs: 300 }).run(step({ access: 'read', timeoutMs: 20_000 }))
    expect(r).toMatchObject({ ok: true, timedOut: false, result: 'Done: added the file.' })
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it("makes a step's schema strict, as OpenAI requires, and gives the step back the shape it asked for", () => {
    // The planner's schema, refused by the real Codex as it was: no additionalProperties.
    const planner = { type: 'object', properties: { action: { type: 'string', enum: ['added', 'extended'] }, id: { type: 'string' } }, required: ['action', 'id'] }
    expect(strictSchema(planner)).toEqual({ ...planner, additionalProperties: false })
    // Optional fields, nested objects and lists of objects.
    const loose = {
      type: 'object',
      properties: {
        ok: { type: 'boolean', default: true },
        note: { type: 'string' },
        level: { type: 'string', enum: ['low', 'high'] },
        tasks: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, needs: { type: 'array', items: { type: 'string' } } }, required: ['id'] } }
      },
      required: ['ok']
    }
    const strict = strictSchema(loose)
    expect(strict.required).toEqual(['ok', 'note', 'level', 'tasks'])
    expect(strict.additionalProperties).toBe(false)
    expect(strict.properties.ok).toEqual({ type: 'boolean' })
    expect(strict.properties.note.type).toEqual(['string', 'null'])
    expect(strict.properties.level.enum).toEqual(['low', 'high', null])
    expect(strict.properties.tasks.type).toEqual(['array', 'null'])
    expect(strict.properties.tasks.items).toMatchObject({ required: ['id', 'needs'], additionalProperties: false })
    // An answer to the strict form: the nulls that mean "left out" go.
    expect(looseNulls({ ok: true, note: null, level: null, tasks: [{ id: 't1', needs: null }] }, loose)).toEqual({ ok: true, tasks: [{ id: 't1' }] })
  })

  it('gives a structured answer when the step asks for one', async () => {
    const r = await new CodexAdapter().run(step({ access: 'read', jsonSchema: '{"type":"object"}' }))
    expect(r.structured).toEqual({ verdict: 'yes', reason: 'looks right' })
    expect(lastCall().args).toContain('--output-schema')
  })

  it('stops at its cap, counted from the tokens it reports, and says plainly when it is signed out', async () => {
    process.env.FAKE_CODEX_OUTPUT = '2000000'
    expect(await new CodexAdapter().run(step({ maxUsd: 0.5 }))).toMatchObject({ ok: false, budgetExhausted: true })
    delete process.env.FAKE_CODEX_OUTPUT
    process.env.FAKE_CODEX_SIGNED_OUT = '1'
    expect((await new CodexAdapter().run(step())).error).toMatch(/not signed in/)
  })
})

describe('which company does a step', () => {
  const claudeDid: StepRequest[] = []
  const claude: AgentAdapter = { run: async (req) => (claudeDid.push(req), { ok: true, result: 'claude', costUsd: 0, tokens: 0, sessionId: req.sessionId, budgetExhausted: false, timedOut: false, cancelled: false } as StepResult) }

  it('is the one chosen for its job, Claude otherwise, and the one that started a session it resumes', async () => {
    let settings: ModelSettings = { ...DEFAULT_MODEL_SETTINGS, jobs: { review: 'openai' } }
    const codex = new CodexAdapter()
    const d = new DispatchAdapter({ claude, others: { openai: codex }, settings: () => settings })
    expect(d.which({ role: 'build', resume: false, sessionId: 'x' })).toBe('anthropic')
    expect(d.which({ role: 'review', resume: false, sessionId: 'x' })).toBe('openai')
    expect(d.which({ resume: false, sessionId: 'x' })).toBe('anthropic')
    const reviewed = await d.run(step({ role: 'review', sessionId: 'review-1', access: 'read' }))
    expect(reviewed.result).not.toBe('claude')
    // The person moves reviews back to Claude: the Codex session still resumes in Codex.
    settings = DEFAULT_MODEL_SETTINGS
    expect(d.which({ role: 'review', resume: true, sessionId: 'review-1' })).toBe('openai')
    expect(d.which({ role: 'build', resume: true, sessionId: 'some-claude-session' })).toBe('anthropic')
  })

  it('reads settings safely: unknown companies, and ones not drivable yet, are dropped', () => {
    expect(parseModelSettings({ primary: 'google', jobs: { build: 'openai', review: 'nobody' }, models: { openai: 'gpt-5-codex', anthropic: 'bad name!' } })).toEqual({ primary: 'anthropic', jobs: { build: 'openai' }, models: { openai: 'gpt-5-codex' } })
    expect(providerFor({ primary: 'openai', jobs: { plan: 'anthropic' }, models: {} }, 'interview')).toBe('anthropic')
    expect(providerFor({ primary: 'openai', jobs: {}, models: {} }, 'qa')).toBe('openai')
  })
})
