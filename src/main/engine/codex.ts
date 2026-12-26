// OpenAI's Codex CLI as an agent, behind the same interface as Claude Code: one `codex exec --json` per step,
// the prompt on stdin, signed in with the person's own ChatGPT account or key (Agent Ship holds neither).
//
// What differs from Claude Code, and how it is made up for:
// - Codex names its own sessions (thread ids). The engine names a step's session before it starts, so the
//   two are paired here and kept in a file, and resuming the engine's session resumes Codex's thread.
// - There is no per-tool allow-list and no dollar cap. Containment is Codex's sandbox: read-only for a
//   reading step, workspace-write (the step's own folder, no network) for an editing one. No network also
//   means no `git push` and no `gh`, which Agent Ship alone may do. Money is counted from the tokens Codex
//   reports, at OpenAI's rate for the model that runs; a step is stopped once it reports more than it may spend.
// - The router's tiers are Claude's model names: each becomes a rung of OpenAI's own ladder (shared/models/ladder.ts),
//   from the models Codex offers this account, at the effort the step needs. A model the person named in
//   settings runs every step instead.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentAdapter, StepRequest, StepResult } from './adapter'
import { killTree } from './adapter'
import { stopDescendants, treeEnv } from './strays'
import { projectEnv } from './env'
import { findOnPath, notInstalled } from './which'
import { codexModelFor, type LadderModel } from '../../shared/models/ladder'
import { CLAUDE, OPENAI, type TokenPrice } from '../../../config/models'

/** Codex's reasoning efforts, least first (config/models.ts). */
const EFFORTS = OPENAI.efforts

/**
 * Codex's reasoning effort for a step: its own effort, else one from the router's tier; then as close to it
 * as the model takes (`supported`, from Codex's model list), never above, and never one it would refuse.
 * Without a list, nothing above high, which every model takes.
 */
export function codexEffort(req: Pick<StepRequest, 'effort' | 'model'>, supported?: readonly string[]): string {
  const wanted = req.effort ?? (/haiku/i.test(req.model) ? 'low' : /sonnet/i.test(req.model) ? 'medium' : 'high')
  const takes = supported?.length ? supported.filter((e) => EFFORTS.includes(e)) : [...OPENAI.safeEfforts]
  const rank = (e: string): number => EFFORTS.indexOf(e)
  const fits = takes.filter((e) => rank(e) <= rank(wanted)).sort((a, b) => rank(b) - rank(a))
  return fits[0] ?? takes.sort((a, b) => rank(a) - rank(b))[0] ?? 'medium'
}

/** The router's tiers are Claude model names: only a model that is plainly not one is asked for by name. */
const CLAUDE_NAMES: readonly string[] = [...CLAUDE.tiers, ...Object.keys(CLAUDE.retired)]
const CLAUDE_TIER = { test: (m: string): boolean => CLAUDE_NAMES.includes(m.toLowerCase()) || /^claude-/i.test(m) }

/**
 * The step's MCP servers (the browser, current docs), given to Codex as settings: Claude Code takes them as a
 * JSON file, Codex as `mcp_servers.<name>.*` values. Values are TOML, and a JSON string or list of strings is
 * valid TOML. Servers start through npx, which may download them first: a minute to start, not Codex's ten
 * seconds.
 */
export function codexMcpArgs(mcpConfig?: string): string[] {
  if (!mcpConfig) return []
  let servers: Record<string, { command?: unknown; args?: unknown; env?: unknown }> = {}
  try {
    servers = ((JSON.parse(mcpConfig) as { mcpServers?: typeof servers }).mcpServers ?? {}) as typeof servers
  } catch {
    return []
  }
  const out: string[] = []
  for (const [name, s] of Object.entries(servers)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || typeof s.command !== 'string') continue
    const list = Array.isArray(s.args) ? s.args.filter((a): a is string => typeof a === 'string') : []
    out.push('-c', `mcp_servers.${name}.command=${JSON.stringify(s.command)}`)
    out.push('-c', `mcp_servers.${name}.args=${JSON.stringify(list)}`)
    // Agent Ship's own PATH for the server, never the project's node_modules/.bin first (see McpLaunch).
    const envPath = (s.env as { PATH?: unknown } | undefined)?.PATH
    if (typeof envPath === 'string') out.push('-c', `mcp_servers.${name}.env.PATH=${JSON.stringify(envPath)}`)
    out.push('-c', `mcp_servers.${name}.startup_timeout_sec=60`)
    // Agent Ship chose these servers for the step, and Codex runs with nobody to ask: their tools are approved.
    // (Without this, a real run refused the browser's every call: "the browser tool required approval".)
    out.push('-c', `mcp_servers.${name}.default_tools_approval_mode="approve"`)
  }
  return out
}

/**
 * Agent Ship's skills (the brain: test first, verify before done, check in a browser...) for a Codex step, as an
 * index: each skill's name, when to use it, and the full path to its SKILL.md, read when it applies. Claude Code
 * loads them as a plugin; Codex only finds skills in the project's own folders or the person's home, and writing
 * there would put them in the agent's commits or change the person's own Codex. Codex can read anywhere, even in
 * its read-only sandbox, so nothing is copied.
 */
const skillIndexes = new Map<string, string[]>()
export function codexSkillsIndex(pluginDirs: readonly string[]): string {
  const lines: string[] = []
  for (const dir of pluginDirs) {
    let known = skillIndexes.get(dir)
    if (!known) {
      known = []
      const root = path.join(dir, 'skills')
      for (const name of fs.existsSync(root) ? fs.readdirSync(root).sort() : []) {
        const file = path.join(root, name, 'SKILL.md')
        if (!fs.existsSync(file)) continue
        const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? ''
        const field = (k: string): string => new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(head)?.[1]?.trim().replace(/^["']|["']$/g, '') ?? ''
        if (field('name') && field('description')) known.push(`- ${field('name')}: ${field('description')} (${file})`)
      }
      skillIndexes.set(dir, known)
    }
    lines.push(...known)
  }
  if (!lines.length) return ''
  // "When one applies" was read as optional: a real Codex builder had this list and opened none of them.
  return [
    "Agent Ship's skills, ways of working proven for this kind of step. Before your first change, pick every one whose \"Use when\" fits this step (a building step usually fits several), read each one's whole SKILL.md with a shell command, and follow them. Name the ones you followed in your answer:",
    ...lines
  ].join('\n')
}

/** The arguments for one step. The prompt goes on stdin (`-`), never on the command line. */
export function buildCodexArgs(req: StepRequest, o: { thread?: string; schemaFile?: string; lastFile?: string; model?: string; efforts?: readonly string[] }): string[] {
  const args = ['exec', '--json', '--skip-git-repo-check', '--sandbox', req.access === 'edit' ? 'workspace-write' : 'read-only', '-C', req.cwd]
  // Never asks: anything outside the sandbox is refused, the way Claude Code's dontAsk refuses it.
  args.push('-c', 'approval_policy="never"', '-c', 'sandbox_workspace_write.network_access=false')
  args.push('-c', `model_reasoning_effort="${codexEffort(req, o.efforts)}"`)
  const model = o.model ?? (req.model && !CLAUDE_TIER.test(req.model) ? req.model : undefined)
  if (model) args.push('-m', model)
  args.push(...codexMcpArgs(req.mcpConfig))
  if (o.schemaFile) args.push('--output-schema', o.schemaFile)
  if (o.lastFile) args.push('-o', o.lastFile)
  if (req.ephemeral) args.push('--ephemeral')
  if (o.thread) args.push('resume', o.thread)
  args.push('-')
  return args
}

type Schema = Record<string, any>

/**
 * A JSON Schema in the strict form OpenAI requires (found on the first real run: a planner schema with an
 * optional field was refused with "additionalProperties is required to be supplied and to be false"). Every
 * object lists all its properties as required and allows no others; a property that was optional may be null
 * instead, and looseNulls takes those nulls out again, so the step gets the shape it asked for.
 */
export function strictSchema(s: Schema): Schema {
  if (!s || typeof s !== 'object') return s
  if (Array.isArray(s)) return s.map(strictSchema)
  const out: Schema = {}
  for (const [k, v] of Object.entries(s)) {
    if (k === 'default' || k === 'examples') continue
    out[k] = k === 'properties' || k === '$defs' || k === 'definitions' ? Object.fromEntries(Object.entries(v as Schema).map(([n, p]) => [n, strictSchema(p as Schema)])) : typeof v === 'object' ? strictSchema(v as Schema) : v
  }
  const isObject = out.type === 'object' || (Array.isArray(out.type) && out.type.includes('object')) || out.properties
  if (isObject) {
    const props = (out.properties ?? {}) as Schema
    const required = new Set<string>(Array.isArray(s.required) ? s.required : [])
    for (const [name, p] of Object.entries(props)) if (!required.has(name)) props[name] = nullable(p as Schema)
    out.properties = props
    out.required = Object.keys(props)
    out.additionalProperties = false
  }
  return out
}

function nullable(p: Schema): Schema {
  if (typeof p.type === 'string') return { ...p, type: [p.type, 'null'], ...(Array.isArray(p.enum) ? { enum: [...p.enum, null] } : {}) }
  if (Array.isArray(p.type)) return p.type.includes('null') ? p : { ...p, type: [...p.type, 'null'] }
  return { anyOf: [p, { type: 'null' }] }
}

/** An answer to a strict schema, with the nulls that stand for "left out" taken out, where the original allowed it. */
export function looseNulls(value: unknown, s: Schema | undefined): unknown {
  if (!s || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((v) => looseNulls(v, s.items as Schema))
  const props = (s.properties ?? {}) as Schema
  const required = new Set<string>(Array.isArray(s.required) ? s.required : [])
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === null && !required.has(k)) continue
    out[k] = looseNulls(v, props[k] as Schema)
  }
  return out
}

/** What one line of `codex exec --json` says. */
export interface CodexLine {
  thread?: string
  said?: string
  message?: string
  usage?: { input: number; cached: number; output: number }
  failed?: string
}

export function readCodexLine(line: string): CodexLine {
  let e: Record<string, any>
  try {
    e = JSON.parse(line) as Record<string, any>
  } catch {
    return {}
  }
  const type = String(e.type ?? '')
  if ((type === 'thread.started' || type === 'thread.resumed') && typeof e.thread_id === 'string') return { thread: e.thread_id }
  if (type === 'turn.completed' || type === 'turn.failed') {
    const u = e.usage ?? {}
    const usage = { input: Number(u.input_tokens) || 0, cached: Number(u.cached_input_tokens) || 0, output: (Number(u.output_tokens) || 0) + (Number(u.reasoning_output_tokens) || 0) }
    return type === 'turn.failed' ? { usage, failed: String(e.error?.message ?? e.message ?? 'The turn failed.') } : { usage }
  }
  if (type === 'error') return { failed: String(e.message ?? e.error?.message ?? 'Codex reported an error.') }
  if (type.startsWith('item.')) {
    const item = e.item ?? {}
    const kind = String(item.type ?? '')
    if (kind === 'agent_message' && type === 'item.completed') return { message: String(item.text ?? ''), said: String(item.text ?? '').slice(0, 200) }
    if (type !== 'item.started') return {}
    if (kind === 'command_execution') return { said: `Running ${String(item.command ?? '').slice(0, 140)}` }
    if (kind === 'file_change') return { said: 'Changing files' }
    if (kind === 'reasoning') return { said: 'Thinking' }
    if (kind === 'web_search') return { said: 'Searching the web' }
    if (kind === 'mcp_tool_call') return { said: `Using ${String(item.tool ?? 'a tool')}` }
  }
  return {}
}

/** Dollars per million tokens: fresh input, cached input, output. */
export type CodexPrice = TokenPrice

/** The price for a model nobody has published a rate for (config/models.ts). */
export const CODEX_PRICE: CodexPrice = OPENAI.unknownPrice

/**
 * What a model costs, at OpenAI's rate for it (config/models.ts). With a ChatGPT plan a step costs nothing extra;
 * the estimate is still counted, so a run's limit and a step's cap stop runaway work the same way for every company.
 */
export function codexPrice(model: string | undefined): CodexPrice {
  return OPENAI.prices.find((p) => model && p.match.test(model))?.price ?? OPENAI.unknownPrice
}

export const codexCost = (u: { input: number; cached: number; output: number }, price: CodexPrice = CODEX_PRICE): number =>
  (Math.max(0, u.input - u.cached) * price.input + u.cached * price.cached + u.output * price.output) / 1e6

/** Codex is signed out: only the person can sign in again. */
export const CODEX_SIGNED_OUT = /not logged in|please (run )?`?codex login|unauthori[sz]ed|401|invalid api key|authentication/i

/**
 * The command that runs Codex: a test's stand-in, else the CLI's full path on Agent Ship's own PATH (never a bare
 * name, which a project's node_modules/.bin could answer: which.ts). npm installs it on Windows as a .cmd shim,
 * which cannot be started without a shell; its script is run with node, found the same way. Empty when missing.
 */
export function codexCommand(pathValue?: string): string[] {
  const raw = process.env.AGENT_SHIP_CODEX_CMD
  if (raw) {
    try {
      const v: unknown = JSON.parse(raw)
      if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) return v as string[]
    } catch {
      /* the real CLI */
    }
  }
  const where = pathValue ?? process.env.PATH ?? process.env.Path ?? ''
  if (process.platform !== 'win32') {
    const found = findOnPath('codex', where)
    return found ? [found] : []
  }
  for (const dir of where.split(path.delimiter).filter((d) => path.isAbsolute(d))) {
    if (fs.existsSync(path.join(dir, 'codex.exe'))) return [path.join(dir, 'codex.exe')]
    if (fs.existsSync(path.join(dir, 'codex.cmd'))) {
      const script = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
      const node = findOnPath('node', where)
      if (fs.existsSync(script) && node) return [node, script]
    }
  }
  return []
}

const CODEX_MISSING = notInstalled('codex', 'Install it with npm install -g @openai/codex, then sign in with codex login.')

/**
 * A git config for one Codex step: the person's own global config, plus trust for any folder. Codex's Windows
 * sandbox runs commands as another user, and git refuses a folder another user owns ("dubious ownership"),
 * so a Codex agent could not look at its own changes. Only this step's processes read this file; the
 * person's own git config is never changed.
 */
export function trustingGitConfig(dir: string): string {
  const own = process.env.GIT_CONFIG_GLOBAL || path.join(os.homedir(), '.gitconfig')
  const file = path.join(dir, 'gitconfig')
  const lines = [...(fs.existsSync(own) ? ['[include]', `\tpath = ${own.replace(/\\/g, '/')}`] : []), '[safe]', '\tdirectory = *', '']
  fs.writeFileSync(file, lines.join('\n'))
  return file
}

/** The environment with this PATH in place of its own. */
function withPath(env: NodeJS.ProcessEnv, p: string | undefined): NodeJS.ProcessEnv {
  if (!p) return env
  const out = { ...env }
  for (const k of Object.keys(out)) if (k.toLowerCase() === 'path') delete out[k]
  out[process.platform === 'win32' ? 'Path' : 'PATH'] = p
  return out
}

type Usage = { input: number; cached: number; output: number }

/**
 * What one run of a thread used. Codex reports a resumed thread's running total, not the turn's own (a builder
 * told to keep going was charged both its turns again: 3.0M, then 8.2M for the two together), so a run of a thread
 * seen before is charged what grew since. A total smaller than the last one is taken as the turn's own.
 */
export function usageSince(total: Usage, before: Usage | undefined): Usage {
  if (!before || total.input < before.input) return total
  return { input: Math.max(0, total.input - before.input), cached: Math.max(0, total.cached - before.cached), output: Math.max(0, total.output - before.output) }
}

/** Billed tokens, as for Claude: what was read fresh and written. Codex's input counts its cache reads too. */
export const codexTokens = (u: Usage): number => Math.max(0, u.input - u.cached) + u.output

/**
 * Which Codex thread each engine session is, kept across restarts so a stopped step can carry on, and the running
 * total each thread last reported.
 */
class Threads {
  private map: Record<string, string> = {}
  private totals: Record<string, Usage> = {}
  constructor(private readonly file?: string) {
    try {
      if (file && fs.existsSync(file)) {
        const v = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
        // Older files are the session map alone.
        if (v && typeof v.threads === 'object') {
          this.map = (v.threads ?? {}) as Record<string, string>
          this.totals = (v.totals ?? {}) as Record<string, Usage>
        } else this.map = v as Record<string, string>
      }
    } catch {
      this.map = {}
    }
  }
  total(thread: string): Usage | undefined {
    return this.totals[thread]
  }
  setTotal(thread: string, u: Usage): void {
    this.totals[thread] = u
    const keys = Object.keys(this.totals)
    for (const k of keys.slice(0, Math.max(0, keys.length - 2000))) delete this.totals[k]
    this.save()
  }
  get(session: string): string | undefined {
    return this.map[session]
  }
  set(session: string, thread: string): void {
    this.map[session] = thread
    const keys = Object.keys(this.map)
    for (const k of keys.slice(0, Math.max(0, keys.length - 2000))) delete this.map[k]
    this.save()
  }
  private save(): void {
    if (!this.file) return
    try {
      fs.writeFileSync(this.file, JSON.stringify({ threads: this.map, totals: this.totals }))
    } catch {
      // Kept in memory; only a restart loses it.
    }
  }
}

export class CodexAdapter implements AgentAdapter {
  private readonly threads: Threads
  /** `threadsFile` keeps which thread each session is; `model` is a model the person named in settings. */
  constructor(
    private readonly opts: {
      threadsFile?: string
      model?: () => string | undefined
      /** The efforts the model that will run takes (from Codex's model list), so a step never asks for one it refuses. */
      efforts?: () => readonly string[] | undefined
      /** Codex's default model, for pricing a step the ladder had no model for. */
      runs?: () => string | undefined
      /** The models Codex offers this account, its default first: each step's tier picks its rung from these. */
      ladder?: () => readonly LadderModel[]
      freshPath?: () => Promise<string | undefined>
      settleMs?: number
    } = {}
  ) {
    this.threads = new Threads(opts.threadsFile)
  }

  /** True when this session is one of Codex's: a resumed step goes back to the company that started it. */
  owns(session: string): boolean {
    return this.threads.get(session) !== undefined
  }

  /** The Codex thread an engine session is, for reading its log. */
  threadOf(session: string): string | undefined {
    return this.threads.get(session)
  }

  async run(req: StepRequest): Promise<StepResult> {
    const base: StepResult = { ok: false, result: '', costUsd: 0, tokens: 0, sessionId: req.sessionId, budgetExhausted: false, timedOut: false, cancelled: false }
    if (req.signal.aborted) return { ...base, cancelled: true, error: 'Cancelled before it started.' }
    const thread = req.resume ? this.threads.get(req.sessionId) : undefined
    if (req.resume && !thread) return { ...base, error: 'Codex session not found: it cannot resume a session it did not start.' }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-codex-'))
    const schemaFile = req.jsonSchema ? path.join(tmp, 'schema.json') : undefined
    // OpenAI takes only strict schemas: the step's own is made strict, and the answer loosened back.
    let asked: Schema | undefined
    try {
      asked = req.jsonSchema ? (JSON.parse(req.jsonSchema) as Schema) : undefined
    } catch {
      asked = undefined
    }
    if (schemaFile) fs.writeFileSync(schemaFile, asked ? JSON.stringify(strictSchema(asked)) : req.jsonSchema)
    const lastFile = path.join(tmp, 'last.txt')
    const gitConfig = trustingGitConfig(tmp)
    // Codex's shell on Windows has been seen starting outside the folder (a file meant for it written to C:\):
    // the folder is named, in full, before anything else.
    const where = `You are working in the folder ${req.cwd}. Every file you read, create or change is inside it: use paths inside that folder.`
    const prompt = [where, codexSkillsIndex(req.pluginDirs ?? []), req.stableInstructions, req.prompt].filter(Boolean).join('\n\n')
    // Today's PATH on Windows, so Codex installed while Agent Ship is open is found.
    const fresh = await this.opts.freshPath?.()
    const [bin, ...prefix] = codexCommand(fresh)
    if (!bin) {
      fs.rmSync(tmp, { recursive: true, force: true })
      return { ...base, error: CODEX_MISSING }
    }
    // The model for this step: the one named in settings, else the rung of OpenAI's ladder its tier asks for.
    const pick = codexModelFor(req.model, this.opts.model?.(), this.opts.ladder?.() ?? [])
    const args = [...prefix, ...buildCodexArgs(req, { thread, schemaFile, lastFile, model: pick?.id, efforts: pick?.efforts ?? this.opts.efforts?.() })]

    return new Promise((resolve) => {
      const startedAt = Date.now()
      const child = spawn(bin, args, {
        cwd: req.cwd,
        windowsHide: true,
        env: projectEnv({ ...withPath(process.env, fresh), ...req.env, GIT_CONFIG_GLOBAL: gitConfig, ...treeEnv(startedAt), ...(req.ephemeral ? { AGENT_SHIP_QUIET: '1' } : {}) }, req.cwd),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32'
      })
      let partial = ''
      let err = ''
      let threadId = thread
      let message = ''
      let failed = ''
      const used = { input: 0, cached: 0, output: 0 }
      const price = codexPrice(pick?.id ?? this.opts.runs?.())
      /** The thread's running total as last reported: what a run is charged is what grew past it. */
      let lastTotal = thread ? this.threads.total(thread) : undefined
      let over = false
      let timedOut = false
      let cancelled = false
      /** The turn has ended (turn.completed or turn.failed): the work is done, whatever is still running. */
      let turnDone = false
      let finished = false
      let settle: NodeJS.Timeout | undefined

      const onLine = (line: string): void => {
        const r = readCodexLine(line)
        if (r.thread) {
          threadId = r.thread
          if (!req.ephemeral) this.threads.set(req.sessionId, r.thread)
        }
        if (r.message !== undefined) message = r.message
        if (r.failed) failed = r.failed
        if (r.usage || r.failed) {
          turnDone = true
          // A shell Codex started can keep its output open after it is done (seen on Windows: the task finished
          // in 13 s, the process stayed up for minutes). A few seconds to end by itself, then it is stopped.
          settle ??= setTimeout(() => {
            if (!finished) killTree(child.pid)
          }, this.opts.settleMs ?? 8000)
        }
        if (r.said) req.onActivity?.(r.said)
        if (r.usage) {
          const grew = usageSince(r.usage, lastTotal)
          lastTotal = r.usage
          if (threadId && !req.ephemeral) this.threads.setTotal(threadId, r.usage)
          used.input += grew.input
          used.cached += grew.cached
          used.output += grew.output
          // The cap, counted from what Codex reports: past it, the step stops.
          if (req.maxUsd > 0 && codexCost(used, price) > req.maxUsd && !over) {
            over = true
            killTree(child.pid)
          }
        }
      }
      child.stdout.on('data', (d) => {
        partial += d
        const lines = partial.split('\n')
        partial = lines.pop() ?? ''
        for (const l of lines) if (l.trim()) onLine(l)
      })
      child.stderr.on('data', (d) => (err += d))
      const timer = setTimeout(() => {
        timedOut = true
        killTree(child.pid)
      }, req.timeoutMs)
      const onAbort = (): void => {
        cancelled = true
        killTree(child.pid)
      }
      req.signal.addEventListener('abort', onAbort, { once: true })
      const done = (r: StepResult): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        clearTimeout(settle)
        req.signal.removeEventListener('abort', onAbort)
        fs.rmSync(tmp, { recursive: true, force: true })
        resolve(r)
      }

      child.on('error', (e) => done({ ...base, error: `Could not start codex: ${e.message}. Install it with npm install -g @openai/codex, then sign in with codex login.` }))
      // Done when the process ends, even if something it started still holds its output open.
      child.on('exit', (code) => setTimeout(() => finish(code), 500))
      child.on('close', (code) => finish(code))
      const finish = (code: number | null): void => {
        if (finished) return
        void stopDescendants(child.pid, startedAt)
        if (partial.trim()) onLine(partial)
        const costUsd = codexCost(used, price)
        const tokens = codexTokens(used)
        const common = { ...base, costUsd, tokens, sessionId: req.sessionId }
        if (cancelled) return done({ ...common, cancelled: true, error: 'Cancelled.' })
        if (timedOut) return done({ ...common, timedOut: true, error: 'Timed out.' })
        if (over) return done({ ...common, budgetExhausted: true, error: `Stopped at its limit of $${req.maxUsd.toFixed(2)} (estimated from the tokens Codex reported).` })
        let last = message
        try {
          if (fs.existsSync(lastFile)) last = fs.readFileSync(lastFile, 'utf8').trim() || message
        } catch {
          /* the streamed message stands */
        }
        // A turn Codex completed is done, even when the process had to be stopped after it.
        const ok = (code === 0 || turnDone) && !failed && Boolean(threadId)
        let structured: unknown
        if (ok && req.jsonSchema) {
          try {
            structured = looseNulls(JSON.parse(last), asked)
          } catch {
            const m = /\{[\s\S]*\}/.exec(last)
            try {
              structured = m ? looseNulls(JSON.parse(m[0]), asked) : undefined
            } catch {
              structured = undefined
            }
          }
        }
        const why = failed || err.trim().split('\n').slice(-3).join(' ').slice(0, 400) || `exit ${code}`
        done({
          ...common,
          ok,
          result: last,
          ...(structured !== undefined ? { structured } : {}),
          error: ok ? undefined : CODEX_SIGNED_OUT.test(why) ? 'Codex is not signed in. Open Settings, Models, and sign in to OpenAI (or run codex login).' : why
        })
      }
      child.stdin.on('error', () => undefined)
      child.stdin.end(prompt)
    })
  }
}
