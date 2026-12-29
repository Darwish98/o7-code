// The one place that knows how to talk to Claude Code. Everything above it
// (the runner) deals in StepRequest / StepResult, so a second vendor later is
// a second adapter, not a rewrite.
import { execFile, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { usageFromEvent, type PlanUsage } from '../../shared/models/usageLimit'
import { projectEnv } from './env'
import { stopDescendants, treeEnv } from './strays'
import { findOnPath, notInstalled } from './which'
import type { Role } from '../../shared/models/router'
import { versionIn } from '../../shared/models/cliNews'

export interface StepRequest {
  /** The job this step does (the router's role): which company does it, where the person chose one. */
  role?: Role
  prompt: string
  cwd: string
  /** Chosen by the engine up front so the Board can recognise the session. */
  sessionId: string
  /** Continue an earlier session (a gate-fail repair loop) instead of starting one. */
  resume: boolean
  model: string
  access: 'read' | 'edit'
  tools: string[]
  maxUsd: number
  /** JSON Schema as text; empty for free text. */
  jsonSchema: string
  env: Record<string, string>
  timeoutMs: number
  signal: AbortSignal
  /** Claude Code plugins loaded for this step only (`--plugin-dir`): Agent Ship's brain. */
  pluginDirs?: string[]
  /** MCP servers for this step only, as `--mcp-config` JSON. Nothing else is loaded alongside them. */
  mcpConfig?: string
  /** Instructions that never change between tasks. They go in the system prompt, so a later task reads them from cache; over stdin they are rewritten every time. */
  stableInstructions?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  /** An edit step that declares its tool set, instead of receiving every built-in tool's definition. */
  leanTools?: boolean
  /** Models to try, in order, when `model` is overloaded or not on the person's plan. */
  fallbackModels?: string[]
  /** Told, in a short line, what the agent is doing as it does it ("Searching the web for ..."). */
  onActivity?: (line: string) => void
  /**
   * A one-shot helper call nobody will look at or resume (reading usage, working out dependencies):
   * no session is saved, and it stays off the board and out of Live.
   */
  ephemeral?: boolean
}

export interface StepResult {
  ok: boolean
  result: string
  structured?: unknown
  costUsd: number
  /** Billed tokens: input + output + cache writes. Cache reads are excluded,
   *  matching how the weekly Usage gauge counts. */
  tokens: number
  sessionId: string
  error?: string
  /** Commands or tools the CLI refused (nothing can approve a prompt), so a person can see why an agent could not do something. */
  denials?: string[]
  budgetExhausted: boolean
  timedOut: boolean
  cancelled: boolean
  /** The plan's usage windows as the CLI last reported them during this call. */
  usage?: PlanUsage
}

export interface AgentAdapter {
  run(req: StepRequest): Promise<StepResult>
}

const READ_TOOLS = ['Read', 'Glob', 'Grep']
/**
 * A step with Bash may start a dev server in the background, and `claude -p`
 * does not end while a background task runs: it waits, then wakes the agent,
 * whose reply about the task replaces its real answer. So any step with Bash
 * can read and stop what it started (measured: a 90 s background timer held a
 * session for 103 s; with TaskStop the same session ended in 12 s).
 */
const BACKGROUND_TOOLS = ['TaskOutput', 'TaskStop']
/**
 * Never allowed, whatever a step's own list says, and checked inside `&&` chains too. Agent Ship
 * alone moves branches and talks to GitHub, so an agent's work stays in its own branch. PowerShell
 * is a second shell on Windows that no step's rules cover: every call to it was denied, so the
 * agent is not offered it and uses Bash.
 */
export const AGENT_DENIED = [
  'PowerShell',
  'Bash(git push*)', 'Bash(git remote*)', 'Bash(git checkout*)', 'Bash(git switch*)', 'Bash(git rebase*)',
  'Bash(git reset --hard*)', 'Bash(git branch -d*)', 'Bash(git branch -D*)', 'Bash(git worktree*)', 'Bash(gh *)'
]
/** ToolSearch stays in: without it, any MCP server's whole schema loads up front. */
const BUILD_TOOLS = [...READ_TOOLS, 'Bash', ...BACKGROUND_TOOLS, 'Edit', 'Write', 'ToolSearch']

/**
 * Flags that only trim what a headless step loads before it does any work.
 * Every call otherwise carries the user's skill listing, every MCP server's
 * tool definitions, and the full built-in tool set in its prompt, whether or
 * not the step may use any of it (under `dontAsk`, anything not allow-listed is
 * denied anyway, so the definitions are pure cost). Each is used only if the
 * installed CLI lists it in `--help`, so an older CLI never fails on one.
 */
export interface LeanFlags {
  /** Moves cwd/env/git-status text out of the system prompt so identical prompts cache across worktrees. */
  excludeDynamic: boolean
  noSlash: boolean
  strictMcp: boolean
  /** Restricts the built-in tool set (read-only steps), so unused tool schemas are not sent. */
  tools: boolean
  /** Stable instructions can go in the system prompt, where other sessions can reuse them from cache. */
  appendFile: boolean
  effort: boolean
  /** A resumed session reports its running total, not that call's cost (CLI 2.1.277 and later). */
  cumulativeCost: boolean
  /** `--fallback-model`: a busy or unavailable model hands over instead of failing the step. */
  fallback: boolean
  /** `stream-json`: what the agent does, and the plan's live usage, arrive as it works. */
  stream: boolean
  /** `--no-session-persistence`: a helper call leaves no transcript behind. */
  noPersist: boolean
  /** `--setting-sources`: a helper call reads only the person's own settings, never a repository's. */
  settingSources: boolean
  /** The installed version, to say which models it was seen to run. */
  version?: string
}
export const NO_LEAN: LeanFlags = { excludeDynamic: false, noSlash: false, strictMcp: false, tools: false, appendFile: false, effort: false, cumulativeCost: false, fallback: false, stream: false, noPersist: false, settingSources: false }

/** Exported for tests. `claude --version` prints e.g. "2.1.310 (Claude Code)". */
export function reportsCumulativeCost(version: string): boolean {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (!m) return false
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])]
  return a > 2 || (a === 2 && (b > 1 || (b === 1 && c >= 277)))
}

let leanCache: Promise<LeanFlags> | undefined

/** Reads `claude --help` once. The test seam (a stand-in CLI) never trims anything. */
export function detectLean(): Promise<LeanFlags> {
  if (process.env.AGENT_SHIP_CLAUDE_CMD) return Promise.resolve(NO_LEAN)
  const bin = commandPrefix()[0]
  if (!bin) return Promise.resolve(NO_LEAN) // not installed yet: asked again once it is
  leanCache ??= new Promise<LeanFlags>((resolve) => {
    execFile(bin, ['--help'], { timeout: 15_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve(NO_LEAN)
      const has = (flag: string): boolean => stdout.includes(flag)
      execFile(bin, ['--version'], { timeout: 15_000, windowsHide: true }, (_e, version) => resolve({
        excludeDynamic: has('--exclude-dynamic-system-prompt-sections'),
        noSlash: has('--disable-slash-commands'),
        strictMcp: has('--strict-mcp-config'),
        tools: has('--tools'),
        // The help text writes it as --append-system-prompt[-file] in places.
        appendFile: has('--append-system-prompt-file') || has('--append-system-prompt[-file]'),
        effort: has('--effort'),
        fallback: has('--fallback-model'),
        stream: has('stream-json'),
        noPersist: has('--no-session-persistence'),
        settingSources: has('--setting-sources'),
        cumulativeCost: reportsCumulativeCost(String(version ?? '')),
        version: versionIn(String(version ?? ''))
      }))
    })
  })
  return leanCache
}

/** `Bash(git log *)` -> `Bash`: the built-in tool a permission rule belongs to. */
const toolName = (rule: string): string => rule.replace(/\(.*$/s, '')

/** Exported for tests: the exact CLI surface the engine relies on (see
 *  planning/notes/claude-cli.md). The prompt itself goes over stdin, never argv. */
export function buildClaudeArgs(req: StepRequest, lean: LeanFlags = NO_LEAN, stableFile?: string): string[] {
  // Streamed, the result is the last line; the lines before it say what the agent does.
  const args = lean.stream ? ['-p', '--output-format', 'stream-json', '--verbose'] : ['-p', '--output-format', 'json']
  args.push(req.resume ? '--resume' : '--session-id', req.sessionId)
  if (req.model && req.model !== 'default') args.push('--model', req.model)
  if (req.effort && lean.effort) args.push('--effort', req.effort)
  if (lean.fallback && req.fallbackModels?.length) args.push('--fallback-model', req.fallbackModels.join(','))
  if (stableFile) args.push('--append-system-prompt-file', stableFile)
  if (req.ephemeral && lean.noPersist && !req.resume) args.push('--no-session-persistence')
  // A helper call (the plan's needs, the usage check) can start as soon as a project's plan is opened, before
  // the person has chosen to run anything there. Headless, Claude Code skips its trust prompt and would run the
  // repository's own .claude/settings.json hooks: only the person's settings, where Agent Ship's hooks live, load.
  if (req.ephemeral && lean.settingSources) args.push('--setting-sources', 'user')
  if (lean.excludeDynamic) args.push('--exclude-dynamic-system-prompt-sections')
  // Skills and MCP tools are only kept for a step that was explicitly given one.
  const skills = Boolean(req.pluginDirs?.length) || req.tools.some((t) => toolName(t) === 'Skill')
  const background = req.tools.some((t) => toolName(t) === 'Bash') ? BACKGROUND_TOOLS : []
  if (lean.noSlash && !skills) args.push('--disable-slash-commands')
  for (const dir of req.pluginDirs ?? []) args.push('--plugin-dir', dir)
  // Variadic: the next flag ends it.
  if (req.mcpConfig) args.push('--mcp-config', req.mcpConfig)
  // A step given its own servers gets only those, never the user's whole set.
  if (lean.strictMcp && (req.mcpConfig || !req.tools.some((t) => t.startsWith('mcp__')))) args.push('--strict-mcp-config')
  // A read-only step needs no Write/Edit/Task/Web tools. This also holds with a
  // JSON schema: the CLI delivers structured output through its own tool, which
  // `--tools` leaves in place (measured by scripts/checks/probe-tokens.mjs: ~21.8k ->
  // ~9.5k tokens of context per call, output still valid).
  if (lean.tools && req.access === 'read') {
    // `--tools` names built-in tools only; a server's tools come from --mcp-config, found through ToolSearch.
    const builtIn = req.tools.map(toolName).filter((t) => !t.startsWith('mcp__'))
    args.push('--tools', ...new Set([...READ_TOOLS, ...builtIn, ...background, ...(req.mcpConfig ? ['ToolSearch'] : []), ...(skills ? ['Skill'] : [])]))
  }
  if (lean.tools && req.access === 'edit' && req.leanTools) {
    // Web lookups only for a step allowed them; subagents come with the brain, for research that would fill the context.
    const web = req.tools.filter((t) => t === 'WebSearch' || t === 'WebFetch')
    args.push('--tools', ...new Set([...BUILD_TOOLS, ...web, ...(skills ? ['Skill', 'Agent'] : [])]))
  }
  // Nothing is ever allowed to prompt: a step that would ask is denied, and
  // the denial shows up in its result rather than hanging a headless run.
  args.push('--permission-mode', req.access === 'edit' ? 'acceptEdits' : 'dontAsk')
  args.push('--permission-prompts', 'none')
  args.push('--max-budget-usd', String(Number(req.maxUsd.toFixed(4))))
  if (req.jsonSchema.trim()) args.push('--json-schema', req.jsonSchema)
  // Variadic, so a flag follows it.
  args.push('--disallowedTools', ...AGENT_DENIED)
  // Variadic, so it goes last; the prompt is on stdin, not argv.
  args.push('--allowedTools', ...new Set([...READ_TOOLS, ...req.tools, ...background]))
  return args
}

/**
 * The command that runs Claude Code: a test's stand-in (a JSON array), else the CLI's full path on Agent Ship's own
 * PATH (which.ts: never a bare name a project's node_modules/.bin could answer). Empty when it is not installed.
 */
export function commandPrefix(): string[] {
  const raw = process.env.AGENT_SHIP_CLAUDE_CMD
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string') && parsed.length) return parsed as string[]
    } catch {
      /* fall through to the real CLI */
    }
  }
  const found = findOnPath('claude')
  return found ? [found] : []
}

export const CLAUDE_MISSING = notInstalled('claude', 'Install Claude Code, then sign in by running claude in a terminal.')

/** The Claude sign-in has run out (an expired or revoked login): only the person can sign in again. */
export const SIGNED_OUT = /failed to authenticate|oauth (session|token)[^.]*(expired|invalid|revoked)|not logged in|please run \/login|invalid api key|authentication_error/i

export const SIGNED_OUT_SAID = 'Your Claude sign-in has expired. Sign in again, then try once more.'

const signedOutHeard = new Set<() => void>()
/** Called whenever a Claude call fails for an expired sign-in, so the app can offer to sign in again. */
export function onSignedOut(f: () => void): () => void {
  signedOutHeard.add(f)
  return () => signedOutHeard.delete(f)
}

/**
 * A failure said so a person knows what to do. An expired sign-in is the one that needs them: nothing in
 * Agent Ship can fix it, and the raw message ("OAuth session expired and could not be refreshed") does not
 * say how. Anyone listening (the app's sign-in bar) hears of it too.
 */
export function plainError(raw: string): string {
  if (!SIGNED_OUT.test(raw)) return raw
  signedOutHeard.forEach((f) => f())
  return SIGNED_OUT_SAID
}

export function killTree(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
  else {
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      /* already gone */
    }
  }
}

interface CliJson {
  result?: string
  structured_output?: unknown
  session_id?: string
  total_cost_usd?: number
  is_error?: boolean
  subtype?: string
  terminal_reason?: string
  errors?: string[]
  permission_denials?: { tool_name?: string; tool_input?: { command?: string; file_path?: string } }[]
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number }
}

let stableDir: string | undefined

/** One file per distinct text: identical bytes, so every task shares the same cached prefix. */
function stableFileFor(text: string): string {
  // A folder only this process made: anything in it becomes an agent's system prompt.
  stableDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-stable-'))
  const file = path.join(stableDir, `${crypto.createHash('sha1').update(text).digest('hex').slice(0, 16)}.md`)
  if (!fs.existsSync(file)) fs.writeFileSync(file, text)
  return file
}

const clipLine = (t: string, n = 90): string => {
  const one = t.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}
const base = (p: unknown): string => (typeof p === 'string' ? (p.split(/[\\/]/).pop() ?? p) : '')

/** What an agent is doing, in a few words, from one block of its streamed reply. Null for nothing worth saying. Exported for tests. */
export function describeActivity(block: unknown): string | null {
  const b = block as { type?: string; name?: string; input?: Record<string, unknown> } | null
  if (!b?.type) return null
  if (b.type === 'thinking' || b.type === 'redacted_thinking') return 'Thinking it over'
  if (b.type !== 'tool_use' || !b.name) return null
  const i = b.input ?? {}
  const name = b.name
  if (name.startsWith('mcp__playwright')) return 'Trying it in the browser'
  if (name.startsWith('mcp__')) return `Using ${name.split('__')[1] ?? 'a tool'}`
  switch (name) {
    case 'WebSearch':
      return clipLine(`Searching the web for “${String(i.query ?? '')}”`)
    case 'WebFetch': {
      let host = ''
      try {
        host = new URL(String(i.url ?? '')).host
      } catch {
        /* not a URL */
      }
      return host ? `Reading ${host}` : 'Reading a web page'
    }
    case 'Read':
      return `Reading ${base(i.file_path) || 'a file'}`
    case 'Glob':
    case 'Grep':
      return 'Looking through the project'
    case 'Edit':
    case 'Write':
      return `Writing ${base(i.file_path) || 'a file'}`
    case 'Bash':
      return clipLine(`Running ${String(i.command ?? '').split('\n')[0]}`, 70)
    case 'Skill':
      return `Using its ${String(i.skill ?? 'a')} skill`
    case 'Agent':
    case 'Task':
      return clipLine(`Asking a helper to ${String(i.description ?? 'look into something').replace(/^./, (c) => c.toLowerCase())}`)
    case 'ToolSearch':
      return 'Getting its tools ready'
    case 'StructuredOutput':
      return 'Writing it up'
    case 'TodoWrite':
      return 'Planning its next steps'
    default:
      return `Using ${name}`
  }
}

interface StreamLine extends CliJson {
  type?: string
  message?: { content?: unknown[]; model?: string }
}

/** One line of the CLI's stream: the final result, a usage report, or what the agent is doing. Exported for tests. */
export function readStreamLine(line: string): { result?: CliJson; usage?: PlanUsage; model?: string; said: string[] } {
  let j: StreamLine
  try {
    j = JSON.parse(line) as StreamLine
  } catch {
    return { said: [] }
  }
  if (j.type === 'result') return { result: j, said: [] }
  if (j.type === 'rate_limit_event') return { usage: usageFromEvent(j) ?? undefined, said: [] }
  if (j.type === 'assistant') return { ...(j.message?.model ? { model: j.message.model } : {}), said: (j.message?.content ?? []).map(describeActivity).filter((x): x is string => Boolean(x)) }
  return { said: [] }
}

export class ClaudeCodeAdapter implements AgentAdapter {
  /** Each session's running total so far, to turn the CLI's total into this call's cost. */
  private readonly sessionTotals = new Map<string, number>()

  /** `onUsage` hears the plan's live usage each time the CLI reports it, from any call; `onModel`, which model answered. */
  constructor(private readonly opts: { onUsage?: (u: PlanUsage) => void; onModel?: (id: string, cliVersion: string) => void } = {}) {}

  async run(req: StepRequest): Promise<StepResult> {
    const lean = await detectLean()
    const stable = req.stableInstructions && lean.appendFile ? stableFileFor(req.stableInstructions) : undefined
    // Where the flag is missing, the instructions travel with the prompt instead.
    const prompt = req.stableInstructions && !stable ? `${req.stableInstructions}

${req.prompt}` : req.prompt
    const [bin, ...prefix] = commandPrefix()
    const base: StepResult = {
      ok: false,
      result: '',
      costUsd: 0,
      tokens: 0,
      sessionId: req.sessionId,
      budgetExhausted: false,
      timedOut: false,
      cancelled: false
    }

    return new Promise((resolve) => {
      if (req.signal.aborted) return resolve({ ...base, cancelled: true, error: 'Cancelled before it started.' })
      if (!bin) return resolve({ ...base, error: CLAUDE_MISSING })

      const startedAt = Date.now()
      const child = spawn(bin, [...prefix, ...buildClaudeArgs(req, lean, stable)], {
        cwd: req.cwd,
        windowsHide: true,
        // A helper call tells the hook bridge to stay silent, so it never shows as an agent at work.
        // Marked, so what it starts can be found and stopped after it ends (see stopDescendants).
        env: projectEnv({ ...process.env, ...req.env, ...treeEnv(startedAt), ...(req.ephemeral ? { AGENT_SHIP_QUIET: '1' } : {}) }, req.cwd),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32'
      })

      let out = ''
      let err = ''
      let timedOut = false
      let cancelled = false
      // Streamed: each line is read as it comes, and only the result is kept.
      let partial = ''
      let final: CliJson | null = null
      let usage: PlanUsage | undefined
      const onLine = (line: string): void => {
        const r = readStreamLine(line)
        if (r.result) final = r.result
        if (r.usage) {
          usage = r.usage
          this.opts.onUsage?.(r.usage)
        }
        if (r.model && lean.version) this.opts.onModel?.(r.model, lean.version)
        for (const said of r.said) req.onActivity?.(said)
      }
      child.stdout.on('data', (d) => {
        if (!lean.stream) return void (out += d)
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

      child.on('error', (e) => {
        clearTimeout(timer)
        req.signal.removeEventListener('abort', onAbort)
        resolve({ ...base, error: `Could not start claude: ${e.message}` })
      })

      child.on('close', (code) => {
        clearTimeout(timer)
        // What the agent started and left running (its browser, a dev server) goes with it, so a day of
        // runs does not pile them up. In the background: the result does not wait for it.
        void stopDescendants(child.pid, startedAt)
        req.signal.removeEventListener('abort', onAbort)
        if (cancelled) return resolve({ ...base, cancelled: true, error: 'Cancelled.' })
        if (timedOut) return resolve({ ...base, timedOut: true, error: 'Timed out.' })

        let json: CliJson | null = null
        if (lean.stream) {
          if (partial.trim()) onLine(partial)
          json = final
        } else {
          try {
            json = JSON.parse(out) as CliJson
          } catch {
            /* handled below */
          }
        }
        if (!json) {
          return resolve({ ...base, error: plainError(`No result from claude (exit ${code}). ${err.trim().slice(0, 400)}`) })
        }

        const u = json.usage ?? {}
        const budgetExhausted = json.subtype === 'error_max_budget_usd' || json.terminal_reason === 'budget_exhausted'
        const total = json.total_cost_usd ?? 0
        const prior = lean.cumulativeCost && req.resume ? (this.sessionTotals.get(req.sessionId) ?? 0) : 0
        if (lean.cumulativeCost && total > 0) this.sessionTotals.set(req.sessionId, total)
        resolve({
          ...base,
          ok: code === 0 && !json.is_error,
          result: json.result ?? '',
          structured: json.structured_output,
          costUsd: Math.max(0, total - prior),
          tokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          sessionId: json.session_id ?? req.sessionId,
          denials: (json.permission_denials ?? []).map((d) => `${d.tool_name ?? 'tool'}: ${String(d.tool_input?.command ?? d.tool_input?.file_path ?? '').slice(0, 140)}`),
          budgetExhausted,
          usage,
          error:
            code === 0 && !json.is_error
              ? undefined
              : plainError(json.errors?.join('; ') || (json.subtype && json.subtype !== 'success' ? json.subtype : '') || json.result?.trim().slice(0, 300) || `exit ${code}`)
        })
      })

      child.stdin.on('error', () => undefined)
      child.stdin.end(prompt)
    })
  }
}
