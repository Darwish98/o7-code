// Executes a blueprint: walks its nodes one at a time, holds the whole run to
// a dollar ceiling, loops a failing gate back to its repair node a bounded
// number of times, and leaves the result as a git branch.
//
// Scope, on purpose: a single path through
// agent and gate nodes. No parallel branches and no merge node.
// `unrunnableReasons` rejects anything outside that up front. A run that was
// interrupted (the app closed) can be resumed from its event log.
import { meterLine } from './meter'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parallelSection, renderTemplate, unrunnableReasons, usdCeiling } from '../../shared/flows/blueprint'
import { brainTools, mcpConfigJson } from '../../shared/toolkit'
import { route, type Route } from '../../shared/models/router'
import { parseGateOutput, ranNoTests, repairFeedback } from '../../shared/flows/gateParse'
import { planProgress, type PlanProgress } from '../../shared/plan/planProgress'
import { tickTasks } from '../../shared/plan/planGraph'
import { BASE_MOVED, ENGINE_FULL, foldRun, isResumable, promptVars, RAN_OUT_OF_TIME, type NodeRun, type RunEvent, type RunView } from '../../shared/flows/runs'
import type { Blueprint, BlueprintNode, RouteConfig } from '../../shared/flows/schema'
import { killTree, type AgentAdapter, type StepResult } from './adapter'
import { browserChannel } from './browser'
import { combine, type Combined } from './combine'
import { missingPackageHint, syncDependencies, type Installer } from './deps'
import { projectEnv } from './env'
import { mcpLaunch } from './which'
import { allowedMcp } from '../../shared/privacy'
import { privacy } from '../privacy'
import * as git from './gitops'
import { removePackages } from './nodeModules'
import { Turns } from './turns'
import { freshSeed, nextNode, planResume, type Seed } from './resume'
import { FIXED_MODELS } from '../../../config/models'
import { MONEY, TIME, PARALLEL, ROUNDS } from '../../../config/limits'
import { brief } from '../../shared/crew'

export interface EngineDeps {
  adapter: AgentAdapter
  /** Where scratch worktrees live. Outside the repo, so `git status` stays clean. */
  worktreeRoot: string
  /** Persists then broadcasts. Must be synchronous with respect to ordering. */
  emit: (event: RunEvent) => void
  now?: () => number
  /** Where installed dependencies are cached, one entry per distinct manifest. Defaults to a sibling of `worktreeRoot`. */
  depsRoot?: string
  /** Test seam: how a manifest is installed. Defaults to npm. */
  install?: Installer
  /** Test seam: how long to wait before installing again after the computer got in the way. */
  againMs?: readonly number[]
  /** Agent Ship's brain, a Claude Code plugin directory loaded into steps that ask for it (`brain: true`). */
  brainDir?: string
  /** Starts the app in `cwd` for a step that asks (`serve: true`), and how to stop it; or why it could not. */
  serveApp?: (cwd: string, signal: AbortSignal) => Promise<{ url: string; /** A desktop app: where the browser tools reach the app itself. */ drive?: string; stop: () => void } | { error: string }>
  /** A run has used its limit and has work left: how many dollars more it may have, from whoever set the limit (a plan with money left). */
  moreMoney?: (runId: string, needUsd: number) => number
  /** What a builder should know about the others at work, for the start of its next prompt. Empty when there is nothing. */
  crewNews?: (runId: string) => string
}

/** What a step that uses the app is told when Agent Ship cannot start it for it: start it yourself. */
const START_IT_YOURSELF = "Start the app with its dev command using the Bash tool's run_in_background option, and open it with the browser tools."

/** A desktop app has only its page at a web address: what its desktop side does is missing there, and is not a fault. */
const DESKTOP_APP = " This is a desktop (Electron) app: that address shows its page alone, so anything its desktop side provides (files, windows, its preload API) is missing there and is not a fault. To judge those, build it and drive the real app with a short script using Playwright's `_electron`, written outside the project's own files."

/** A desktop app the browser tools are connected to (electronHook.ts, `alone`). */
const DESKTOP_DRIVEN = `Agent Ship has already started the app for you. It is a desktop (Electron) app, and this is the real one: its files, windows and preload API work. The browser tools are connected to it, so start with a snapshot; do not open an address and do not start the app yourself.
- Each of its windows is a tab. So is its menu bar ("Menu"), a right-click menu, and every message or file question it asks: when a click seems to do nothing, list the tabs. When it asks for a file, type a full path; save only into a temporary folder.
- A link it opens outside itself, a file it shows, or a notification does not happen on the screen: the console says what it would have done.
- It starts with no saved data, as for a new user. To see what survives closing it, close its last window (close that tab) or quit it from its menu: Agent Ship opens it again by itself, with the same data. Wait some seconds and list the tabs; if the tools cannot reach it yet, wait and try again. Reloading a window does not show that. If it opens again when you did not close it, it crashed: the console says why. Phone sizes do not apply to it.`

/** Whether the project in `dir` is an Electron app, from its package.json. */
function isDesktopApp(dir: string): boolean {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>
    return Boolean(p.dependencies?.electron ?? p.devDependencies?.electron)
  } catch {
    return false
  }
}

export interface StartArgs {
  /** A hard stop the person chose, in dollars. The run's ceiling is this or the blueprint's own worst case, whichever is lower. */
  limitUsd?: number
  projectId: string
  projectName: string
  projectPath: string
  flowSlug: string
  blueprint: Blueprint
  inputs: Record<string, string>
}

type Finish = Extract<RunEvent, { type: 'run.finished' }>['status']

/** Below this the CLI cannot even complete one call, so a further step is pointless. */
/** The smallest spending limit a person may set. */
const MIN_LIMIT_USD = MONEY.minRunLimitUsd
const MAX_LIVE_RUNS = PARALLEL.liveRuns
const MIN_STEP_USD = 0.02
const MAX_NODE_EXECUTIONS = 300
const DEFAULT_AGENT_MINUTES = TIME.agentStepMinutes
const DEFAULT_GATE_MINUTES = TIME.gateMinutes
const OUTPUT_CAP = 4_000
/** How many parallel copies run at once. More may be declared; they queue. */
const MAX_PARALLEL = PARALLEL.copies
const JUDGE_SCHEMA = JSON.stringify({
  type: 'object',
  properties: { winner: { type: 'integer' }, reason: { type: 'string' } },
  required: ['winner', 'reason']
})
/**
 * A repair that changes nothing is legitimate once: the brief tells the agent to
 * leave an environmental failure (a timeout, a locked temp file) alone, and the
 * re-test then passes. Twice in a row means the agent can neither fix it nor
 * explain it away, and the remaining attempts would only spend money repeating
 * the same failure.
 */
const IDLE_REPAIRS_LIMIT = ROUNDS.idleRepairs
/** Items one builder session works through before the step ends (see `continuePlan`). */
const DEFAULT_ROUNDS = ROUNDS.itemsPerSession
/** A session this large starts to rot (it forgets early instructions, costs more per call); a fresh one is cheaper and sharper. */
const DEFAULT_ROTATE_TOKENS = ROUNDS.rotateSessionTokens
/** Sessions in a row that complete no plan item before the run stops. */
const PLAN_STALL_LIMIT = ROUNDS.stalledSessions

/** The tournament judge only reads: it does not need the most capable model (config/models.ts). */
const JUDGING_MODEL = FIXED_MODELS.judge
const AGENT_GATE_SCHEMA = JSON.stringify({
  type: 'object',
  properties: { done: { type: 'boolean' }, reason: { type: 'string' } },
  required: ['done', 'reason']
})

const clip = (s: string, n = OUTPUT_CAP): string => (s.length > n ? `${s.slice(0, n)}\n…(truncated)` : s)
/** The first sentence or two of what someone said: a card shows a reason at a glance, the run keeps the rest. */
const brieflyPut = (s: string, n = 220): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  if (one.length <= n) return one
  const end = one.lastIndexOf('. ', n)
  return end > n / 3 ? one.slice(0, end + 1) : `${one.slice(0, n - 1).trimEnd()}…`
}
/** A command whose own tool is missing: the packages went from under it, whatever the code says. */
const TOOL_MISSING = /is not recognized as an internal or external command|: command not found|: not found\s*$|Cannot find module '[^']*node_modules/m
/** A test run longer than this is not run a second time to see whether a failure was a fluke. */
const RERUN_UNDER_MS = 5 * 60_000
const tail = (s: string, n = 6_000): string => (s.length > n ? `…(truncated)\n${s.slice(-n)}` : s)

/** A builder that needs a person ends its reply with a line `QUESTION: ...`; this finds it. */
export function questionIn(text: string): string | null {
  const m = /^\s*QUESTION:\s*(.+(?:\n(?!\s*$).+)*)/im.exec(text ?? '')
  return m ? m[1].trim().slice(0, 2_000) : null
}

/** The state one walker carries: the run itself, or one parallel copy of it. */
interface Ctx {
  cwd: string
  branch: string | undefined
  upstream: string
  feedback: string
  /** The last finished session of each agent, for repair-by-resume. */
  sessions: Map<string, { id: string; cwd: string }>
  /** Scratch directories this walker made, by the node that owns each. */
  worktrees: Map<string, git.Worktree>
  fails: Map<string, number>
  signal: AbortSignal
  executions: number
  /** Dollars this walker's own steps have spent (a judge's cheapest-copy fallback). */
  cost: number
  /** Repairs in a row that left the tree exactly as it was (see `IDLE_REPAIRS_LIMIT`). */
  idleRepairs?: number
  /** Open items the plan gate saw last time, to notice a session that finished nothing. */
  planOpen?: number
  planStalls?: number
  /** The agent a "go round again" gate just sent the walker back to: its next step is a fresh pass, not a first attempt. */
  loopBack?: string
  /** How a resumed step is told why it is back, when it is not a failed check (a reviewer, an answer). */
  feedbackLead?: string
  /** An agent step cut off mid-way last time (its time ran out, the app closed): it carries on in the same session. */
  cutOff?: { nodeId: string; id: string; cwd: string }
  /** Files that conflict in this walker's own branch while the newest base is merged into it: its builder settles them. */
  merging?: { files: string[]; marked: string[]; rounds: number }
  /** Times this branch was brought up to date with its base. */
  catchUps?: number
  /** Set inside a parallel copy (1-based). */
  copy?: { index: number; total: number }
  /** What this copy's nodes returned, shadowing the run-wide results in prompts. */
  local?: Record<string, NodeRun>
}

/** Why a walker ended early. `superseded`: a sibling already decided the join. */
interface Stop {
  status: Finish
  reason: string
  superseded?: boolean
}

/** The merged result being tested, and what it was made of. */
interface Merged {
  wt: git.Worktree
  baseTip: string
  sha: string
  base: string
  source: string
  sourceTip: string
  message: string
  /** The merge step that made it. */
  node: BlueprintNode
  /** Times it was brought up to date with a base that had moved on. */
  catchUps: number
}

type Step = { stop: Stop } | { next: BlueprintNode | undefined }

interface Live {
  abort: AbortController
  /** The app is closing: end as "interrupted" (resumable), not "cancelled". */
  suspend?: boolean
  decide?: (d: { approve: boolean; note: string }) => void
  /** Moves the most this run may spend, from now on. */
  setLimit?: (usd: number) => void
  done: Promise<void>
}

/** The judge's brief: several copies passed their checks, and one is kept. */
export function judgePrompt(o: { count: number; task: string; criteria: string; attempts: readonly string[]; copies: readonly number[] }): string {
  return brief('judge', 'main', {
    count: String(o.count),
    task: o.task ? `\n${brief('judge', 'task', { task: o.task })}` : '',
    criteria: o.criteria.trim() || brief('judge', 'default-criteria'),
    attempts: o.attempts.join('\n\n'),
    copies: o.copies.join(', ')
  })
}

export class RunEngine {
  private readonly live = new Map<string, Live>()
  private readonly now: () => number
  /** One landing at a time into each repository, whoever started it: each merges onto the result of the last. */
  private readonly landings = new Turns()
  /** One test command at a time in a project, and a few on the computer: side by side they fail each other. */
  private readonly testsOfProject = new Turns()
  private readonly testsHere = new Turns(PARALLEL.testRuns)
  /** Trees that passed a command, for the next run that has the very same one. `ran`: tests really ran. */
  private readonly passed = new Map<string, { by: string; ran: boolean }>()
  /** Branches whose merged result failed its tests for good: next time their conflicts are settled afresh. */
  private readonly settleAfresh = new Set<string>()

  constructor(private readonly deps: EngineDeps) {
    this.now = deps.now ?? Date.now
  }

  activeRunIds(): string[] {
    return [...this.live.keys()]
  }

  /** Resolves when the run has fully finished; used by tests. */
  whenDone(runId: string): Promise<void> {
    return this.live.get(runId)?.done ?? Promise.resolve()
  }

  hasRoom(): boolean {
    return this.live.size < MAX_LIVE_RUNS
  }

  /**
   * Moves a running run's spending limit. More counts at once: a step that reaches its old limit carries on. Less counts
   * from the next step, because the one running was given its share when it started. Never under what is already spent.
   */
  setLimit(runId: string, usd: number): boolean {
    const live = this.live.get(runId)
    if (!live?.setLimit || !Number.isFinite(usd) || usd < MIN_LIMIT_USD) return false
    live.setLimit(usd)
    return true
  }

  async start(a: StartArgs): Promise<{ ok: true; runId: string } | { ok: false; error: string }> {
    const reasons = unrunnableReasons(a.blueprint)
    if (reasons.length) return { ok: false, error: reasons.join(' ') }
    if (!this.hasRoom()) return { ok: false, error: ENGINE_FULL }

    for (const input of a.blueprint.inputs) {
      if (input.required && !(a.inputs[input.name] ?? '').trim()) {
        return { ok: false, error: `"${input.label || input.name}" is required.` }
      }
    }

    const needsWorktree = a.blueprint.nodes.some((n) => n.kind === 'agent' && n.config.worktree)
    const merging = a.blueprint.nodes.some((n) => n.kind === 'merge' || n.kind === 'land')
    if ((needsWorktree || merging) && !(await git.isRepoWithCommit(a.projectPath))) {
      return { ok: false, error: `${a.projectName} must be a git repository with at least one commit, because this flow works on git branches.` }
    }
    // A merge needs something to merge: a branch an earlier agent made, or the "branch" input.
    if (merging && !needsWorktree) {
      const wanted = (a.inputs.branch ?? '').trim()
      if (!wanted) return { ok: false, error: 'Merging needs a branch: set the "branch" input.' }
      if (!(await git.refExists(a.projectPath, `refs/heads/${wanted}`))) {
        return { ok: false, error: `The branch "${wanted}" does not exist in ${a.projectName}.` }
      }
    }

    if (a.limitUsd !== undefined && !(Number.isFinite(a.limitUsd) && a.limitUsd >= MIN_LIMIT_USD)) {
      return { ok: false, error: `The spending limit must be at least $${MIN_LIMIT_USD.toFixed(2)}.` }
    }
    const ceilingUsd = Math.min(usdCeiling(a.blueprint) ?? 0, a.limitUsd ?? Infinity)
    const runId = crypto.randomUUID()
    const abort = new AbortController()
    const live: Live = { abort, done: Promise.resolve() }
    this.live.set(runId, live)

    const started: RunEvent = {
      type: 'run.started',
      at: this.now(),
      runId,
      projectId: a.projectId,
      projectName: a.projectName,
      projectPath: a.projectPath,
      flowSlug: a.flowSlug,
      blueprint: a.blueprint,
      inputs: a.inputs,
      ceilingUsd
    }
    this.deps.emit(started)

    live.done = this.execute(runId, a, live, [started], freshSeed(a.blueprint, a.projectPath)).finally(() => this.live.delete(runId))
    return { ok: true, runId }
  }

  cancel(runId: string, suspend = false): boolean {
    const live = this.live.get(runId)
    if (!live) return false
    live.suspend = suspend
    live.abort.abort()
    live.decide?.({ approve: false, note: 'Run cancelled.' })
    return true
  }

  /** For shutdown: stop every run so it can be resumed next launch. Resolves
   *  once each has cleaned up (or `timeoutMs` passes; the sweep covers the rest). */
  async suspendAll(timeoutMs = 8_000): Promise<void> {
    const ids = this.activeRunIds()
    for (const id of ids) this.cancel(id, true)
    const all = Promise.all(ids.map((id) => this.whenDone(id)))
    let timer: NodeJS.Timeout | undefined
    await Promise.race([all, new Promise<void>((r) => (timer = setTimeout(r, timeoutMs)))])
    clearTimeout(timer)
  }

  /**
   * Continues an interrupted run from its event log. Everything already spent,
   * every branch and every finished session carries over; the step that was in
   * flight when the app stopped runs again from the top. A run that ran out of
   * money continues the same way, once `limitUsd` gives it more.
   */
  async resume(events: readonly RunEvent[], limitUsd?: number): Promise<{ ok: true; runId: string } | { ok: false; error: string }> {
    const view = foldRun(events)
    if (!view) return { ok: false, error: 'That run has no record to resume.' }
    if (!isResumable(view.status) && view.status !== 'budget') return { ok: false, error: 'Only an interrupted run can be resumed.' }
    const ceilingUsd = Math.max(view.ceilingUsd, limitUsd !== undefined && Number.isFinite(limitUsd) ? limitUsd : 0)
    const runId = view.runId
    if (this.live.has(runId)) return { ok: false, error: 'That run is already in progress.' }
    if (!this.hasRoom()) return { ok: false, error: ENGINE_FULL }
    if (!fs.existsSync(view.projectPath)) return { ok: false, error: `${view.projectName} is no longer at ${view.projectPath}.` }

    const reasons = unrunnableReasons(view.blueprint)
    if (reasons.length) return { ok: false, error: reasons.join(' ') }
    if (ceilingUsd - view.spentUsd < MIN_STEP_USD) {
      return { ok: false, error: 'This run has used its spending ceiling, so there is nothing left to spend on resuming it.' }
    }

    const seed = planResume(events, view.blueprint, view.projectPath)

    // An unfinished parallel section runs again from its start, so its copies'
    // leftovers (directories a kill left behind, and their branches) go first.
    for (const t of seed.abandoned) {
      if (fs.existsSync(t.path)) await git.removeWorktree(view.projectPath, { path: t.path, branch: t.branch, depsLink: path.join(t.path, 'node_modules') })
      if (t.branch.startsWith('agentship/')) await git.deleteBranch(view.projectPath, t.branch)
    }

    // Bring back any scratch directory that is gone (a graceful close removes
    // them after committing; a kill may have left them half-registered).
    for (const wt of seed.worktrees.values()) {
      if (fs.existsSync(wt.path)) continue
      try {
        await git.attachWorktree(view.projectPath, wt)
      } catch (err) {
        return { ok: false, error: `Could not restore the working copy for ${wt.branch}: ${(err as Error).message}` }
      }
    }

    const live: Live = { abort: new AbortController(), done: Promise.resolve() }
    this.live.set(runId, live)
    const resumed: RunEvent = { type: 'run.resumed', at: this.now(), runId }
    this.deps.emit(resumed)
    const began: RunEvent[] = [resumed]
    if (ceilingUsd > view.ceilingUsd) {
      began.push({ type: 'run.limit', at: this.now(), runId, ceilingUsd })
      this.deps.emit(began[1])
    }

    const a: StartArgs = {
      projectId: view.projectId,
      projectName: view.projectName,
      projectPath: view.projectPath,
      flowSlug: view.flowSlug,
      blueprint: view.blueprint,
      inputs: view.inputs
    }
    live.done = this.execute(runId, a, live, [...events, ...began], seed).finally(() => this.live.delete(runId))
    return { ok: true, runId }
  }

  /** Answers a human gate. Returns false when nothing is waiting. */
  decide(runId: string, approve: boolean, note: string): boolean {
    const live = this.live.get(runId)
    if (!live?.decide) return false
    live.decide({ approve, note })
    return true
  }

  // --- the walk ---------------------------------------------------------------

  private async execute(runId: string, a: StartArgs, live: Live, priorEvents: RunEvent[], seed: Seed): Promise<void> {
    const bp = a.blueprint
    // A local copy of the log, so prompts can reference earlier nodes' results.
    const events: RunEvent[] = [...priorEvents]
    const emit = (e: RunEvent): void => {
      events.push(e)
      this.deps.emit(e)
    }
    const view = (): NonNullable<ReturnType<typeof foldRun>> => foldRun(events)!
    // What the run recorded when it started (a limit the person set, or the blueprint's worst case),
    // so a resumed run keeps the limit it was given.
    let ceilingUsd = view().ceilingUsd
    live.setLimit = (usd) => {
      const next = Math.max(usd, spent)
      if (next === ceilingUsd) return
      ceilingUsd = next
      emit({ type: 'run.limit', at: this.now(), runId, ceilingUsd })
    }

    const short = runId.slice(0, 8)
    /** Attempts are counted per node across every parallel copy, so (node, attempt) names one step. */
    const runs = new Map(seed.runs)
    const nextAttempt = (id: string): number => {
      const n = (runs.get(id) ?? 0) + 1
      runs.set(id, n)
      return n
    }

    // Money. `reserved` is what steps still in flight may yet spend, so parallel
    // copies are never each promised the same remaining dollars.
    let spent = seed.spent
    let reserved = 0
    const remainingUsd = (): number => ceilingUsd - spent - reserved
    /** What is left to spend, after asking whoever set the limit for more when it is under `need`. */
    const roomFor = (need: number): number => {
      if (remainingUsd() < need) {
        const more = this.deps.moreMoney?.(runId, need - remainingUsd()) ?? 0
        if (more > 0) live.setLimit!(ceilingUsd + more)
      }
      return remainingUsd()
    }
    const usedUp = (): Stop => ({ status: 'budget', reason: `The run's spending ceiling ($${ceilingUsd < 1 ? ceilingUsd.toFixed(3) : ceilingUsd.toFixed(2)}) is used up.` })
    /** The router's pick for this attempt: retries climb, and a run near its limit steps routine work down. */
    const routed = (cfg: RouteConfig | undefined, attempt: number): Route | null =>
      cfg ? route({ ...cfg, attempt, budgetLeft: Number.isFinite(ceilingUsd) && ceilingUsd > 0 ? Math.max(0, remainingUsd()) / ceilingUsd : undefined }) : null

    /** The state one walker (the run itself, or one parallel copy) carries. */
    const main: Ctx = {
      cwd: seed.cwd,
      branch: seed.branch,
      upstream: seed.upstream,
      feedback: seed.feedback,
      sessions: new Map(seed.sessions),
      cutOff: seed.cutOff,
      worktrees: new Map<string, git.Worktree>(seed.worktrees),
      fails: new Map(seed.fails),
      signal: live.abort.signal,
      executions: seed.executions,
      cost: 0
    }
    // Set by the Merge step: the scratch copy holding the merged result, and
    // what the base branch pointed at when it was made (so Land can tell if it moved).
    let integ: Merged | null = null
    // This run's turn at landing, from the merge until the base has moved.
    let endTurn: (() => void) | null = null
    const letOthersLand = (): void => {
      endTurn?.()
      endTurn = null
    }
    /** A finished result an agent was paid for is kept, so landing the same work again starts from it. */
    const keepResult = async (): Promise<void> => {
      if (integ) await git.keepMerge(a.projectPath, integ.source, await git.sealed(integ.wt.path, integ.baseTip, integ.sourceTip, integ.message)).catch(() => undefined)
    }

    // Said once the scratch copies are gone and the branch holds everything: whatever reacts to it
    // (landing the branch, say) must not find a half-removed worktree or a branch still being committed to.
    type Ending = { status: Finish; reason: string }
    let ending = null as Ending | null
    const announce = (end: Ending): void => emit({ type: 'run.finished', at: this.now(), runId, branch: main.branch, ...end })
    const finish = (status: Finish, reason: string): void => {
      // The app closing may not wait for the cleanup, and nothing will act on the event: record it now.
      if (live.suspend) announce({ status, reason })
      else ending = { status, reason }
    }

    /** Why a walker's signal fired: the user or the app closing (the whole run
     *  ends), or a sibling copy that already decided the join (only this copy ends). */
    const stopOf = (c: Ctx): Stop => {
      if (!live.abort.signal.aborted) return { status: 'cancelled', reason: 'Another copy already decided the join.', superseded: true }
      return live.suspend
        ? { status: 'interrupted', reason: 'Agent Ship closed while this run was in progress. Resume it to continue from where it stopped.' }
        : { status: 'cancelled', reason: 'Stopped by you.' }
    }
    /** The run ended because the user stopped it, or because the app is closing. */
    const stopped = (): void => {
      const s = stopOf(main)
      finish(s.status, s.reason)
    }

    const outEdge = (n: NonNullable<Seed['node']>, when: 'pass' | 'fail' | 'next') => nextNode(bp, n, when)

    /** What the agent judges on the way forward from a step may spend: a builder that used it all would leave its reviewer nothing to answer with. */
    const judgesAfter = (from: string): number => {
      let total = 0
      const seen = new Set([from])
      for (let n = bp.nodes.find((x) => x.id === from); n; ) {
        const next = nextNode(bp, n, 'pass')
        if (!next || seen.has(next.id)) break
        seen.add(next.id)
        if (next.kind === 'gate' && next.config.check === 'agent') total += next.budget?.maxUsd ?? bp.defaultBudget.maxUsd ?? 0
        n = next
      }
      return total
    }

    /** Prompts see this copy's own results for the nodes it has run, not whichever copy finished last. */
    const viewFor = (c: Ctx): Pick<RunView, 'inputs' | 'nodes' | 'blueprint'> => {
      const v = view()
      return c.local ? { inputs: v.inputs, blueprint: v.blueprint, nodes: { ...v.nodes, ...c.local } } : v
    }
    const copyFields = (c: Ctx): { copy?: number; copies?: number } => (c.copy ? { copy: c.copy.index, copies: c.copy.total } : {})

    // A command gate that passed on exactly this tree, so the same command on the
    // same tree is not run again (the merged result is usually the tested branch).
    const passedTrees = new Map<string, { by: string; ran: boolean }>()
    /** What already fails on the base branch by itself, by the commit that was tried. */
    const failsOnBase = new Map<string, string>()
    const depsRoot = this.deps.depsRoot ?? path.join(path.dirname(this.deps.worktreeRoot), 'deps')
    const syncDeps = (cwd: string, signal: AbortSignal): ReturnType<typeof syncDependencies> =>
      syncDependencies({ cwd, project: a.projectPath, cacheRoot: depsRoot, signal, install: this.deps.install, againMs: this.deps.againMs }).catch((err: Error) => ({ ok: false as const, reason: err.message }))

    // --- one agent step -----------------------------------------------------------
    const agentStepInner = async (c: Ctx, node: Extract<BlueprintNode, { kind: 'agent' }>, attempt: number, running = '', copyDir?: string, drive?: string): Promise<Step> => {
      const remaining = roomFor(MIN_STEP_USD)
      if (remaining < MIN_STEP_USD) return { stop: usedUp() }

      const prior = c.sessions.get(node.id)
      let stepCwd = c.cwd
      let stepBranch = c.branch
      // An agent that uses the app works in the copy it runs in, never in the person's own folder.
      if (copyDir && !node.config.worktree && c.cwd === a.projectPath) stepCwd = copyDir
      if (node.config.worktree) {
        let wt = c.worktrees.get(node.id)
        if (!wt) {
          // Each parallel copy needs its own branch; the attempt number is unique per node.
          const name = c.copy ? `${short}-${git.safeName(node.id)}-c${c.copy.index}-a${attempt}` : `${short}-${git.safeName(node.id)}`
          wt = await git.createWorktree(a.projectPath, this.deps.worktreeRoot, name, c.branch ?? 'HEAD')
          c.worktrees.set(node.id, wt)
        }
        stepCwd = wt.path
        stepBranch = wt.branch
      }
      if (prior) stepCwd = prior.cwd
      // What the branch's own package.json declares, installed before the agent
      // works so it can run the tests itself. Best effort: a failure surfaces at
      // the gate, with the install output.
      if (node.config.worktree) await syncDeps(stepCwd, c.signal)

      // The step that was cut off last time carries on in its own session, on the work it already did,
      // instead of a fresh agent reading everything again.
      const cut = !prior && c.cutOff?.nodeId === node.id ? c.cutOff : undefined
      if (cut) c.cutOff = undefined
      let sessionId = prior?.id ?? cut?.id ?? crypto.randomUUID()
      const resume = Boolean(prior || cut)
      if (cut) c.feedbackLead = 'You were stopped partway through this task (your time or your money ran out, or Agent Ship closed). Everything you changed so far is still in the files on this branch. Look at what is already done, finish the rest, run the build and the tests, then reply with the short summary the task asks for.'
      // A merge the app closed in the middle of is still there to be settled.
      if (node.config.worktree && !c.merging && (await git.mergeInProgress(stepCwd))) {
        const files = await git.unmergedPaths(stepCwd)
        c.merging = { files, marked: git.withMarkers(stepCwd, files), rounds: 0 }
      }
      const extra: Record<string, string> = { branch: stepBranch ?? '', running: running || START_IT_YOURSELF }
      if (c.copy) Object.assign(extra, { copy: String(c.copy.index), copies: String(c.copy.total) })
      const vars = promptVars(viewFor(c), c.upstream, extra)
      const base = renderTemplate(node.config.prompt, vars)
      const lead = c.feedbackLead ?? 'The check after your last change failed. Fix the problems, then reply with a short summary.'
      c.feedbackLead = undefined
      const prompt = resume
        ? `${lead}\n\n${c.feedback}`.trimEnd()
        : c.feedback
          ? `${base}\n\nA previous check failed:\n${c.feedback}`
          : base
      c.feedback = ''

      // Keep the judges' money back, though never more than half of what is left: the work comes first.
      const held = Number.isFinite(remaining) ? Math.min(judgesAfter(node.id), remaining / 2) : 0
      const capUsd = Math.min(node.budget?.maxUsd ?? bp.defaultBudget.maxUsd ?? remaining, remaining - held)
      const pick = routed(node.config.route, attempt)
      const stepModel = pick?.model ?? node.config.model
      const stepEffort = pick?.effort ?? node.config.effort
      emit({ type: 'node.started', at: this.now(), runId, nodeId: node.id, attempt, cwd: stepCwd, branch: stepBranch, sessionId, ...copyFields(c), ...(pick ? { model: pick.model, effort: pick.effort, why: pick.why } : {}) })
      // What the step was given beyond its prompt. A brain that is not installed is simply not loaded.
      const brainOn = Boolean(node.config.brain && this.deps.brainDir)
      // Context7 only while docs lookups are on (Settings, Privacy).
      const mcp = allowedMcp(node.config.mcp ?? [], privacy())

      // The step sees its own limits: a budget it cannot see cuts work short at random.
      const minutes = node.budget?.maxMinutes ?? DEFAULT_AGENT_MINUTES
      const callAgent = async (callPrompt: string, callResume: boolean, cap: number): Promise<StepResult> => {
        const news = node.config.worktree ? this.deps.crewNews?.(runId) : ''
        if (news) callPrompt = `${callPrompt}\n\n${news}`
        reserved += cap
        try {
          return await this.deps.adapter.run({
            role: node.config.route?.role,
            prompt: `${callPrompt}\n\n${meterLine({ usd: cap, minutes, startedAt: this.now() })}`,
            cwd: stepCwd,
            sessionId,
            resume: callResume,
            model: stepModel,
            fallbackModels: pick?.fallback,
            access: node.config.access,
            tools: [...node.config.tools.map((t) => renderTemplate(t, vars)), ...brainTools(brainOn, mcp)],
            maxUsd: cap,
            jsonSchema: node.config.outputSchema,
            pluginDirs: brainOn ? [this.deps.brainDir!] : undefined,
            mcpConfig: mcp.length ? mcpConfigJson(mcp, process.platform, browserChannel(), mcpLaunch(), drive) : undefined,
            stableInstructions: node.config.system ? renderTemplate(node.config.system, vars) : undefined,
            effort: stepEffort,
            leanTools: node.config.leanTools,
            env: {
              AGENT_SHIP_NAME: node.label || node.config.role,
              AGENT_SHIP_ROLE: node.config.role,
              AGENT_SHIP_TASK: `${bp.name}: ${node.label || node.config.role}${c.copy ? ` (copy ${c.copy.index}/${c.copy.total})` : ''}`
            },
            timeoutMs: (node.budget?.maxMinutes ?? DEFAULT_AGENT_MINUTES) * 60_000,
            signal: c.signal
          })
        } finally {
          reserved -= cap
        }
      }
      const planFile = node.config.continuePlan ? renderTemplate(node.config.continuePlan, vars).trim() : ''
      const readPlan = (): PlanProgress | null => {
        if (!planFile) return null
        const file = path.resolve(stepCwd, planFile)
        const root = path.resolve(stepCwd)
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return null
        try {
          return planProgress(fs.readFileSync(file, 'utf8'))
        } catch {
          return null
        }
      }

      const startDone = node.config.worktree ? readPlan()?.done : undefined
      let res = await callAgent(prompt, resume, capUsd)
      // A session that cannot be reopened (cut off before it saved anything): a fresh one, on the same files.
      if (cut && !res.ok && !res.cancelled && !res.timedOut && /no conversation|session[^.]*not found|could not (find|resume)/i.test(res.error ?? '')) {
        sessionId = crypto.randomUUID()
        res = await callAgent(base, false, capUsd)
      }
      let stepCost = res.costUsd
      let stepTokens = res.tokens
      const denied = new Set<string>(res.denials ?? [])
      spent += res.costUsd
      c.cost += res.costUsd

      // It reached the step's own limit with work left. Stopping there throws away everything it was paid for, so while
      // the run has money it goes on in the same session: a couple of times by itself, and whenever the limit was raised.
      let limitWas = ceilingUsd
      for (let given = 0; res.budgetExhausted && !c.signal.aborted; given++) {
        const want = Math.max(MONEY.minTopUpUsd, capUsd / 2)
        const kept = Number.isFinite(held) ? held : 0
        const room = roomFor(want + kept) - kept
        if (room < Math.min(want, MONEY.minTopUpUsd) || (given >= ROUNDS.stepTopUps && ceilingUsd <= limitWas)) break
        limitWas = ceilingUsd
        const more = await callAgent('You reached your spending limit for this step and have been given more. Carry on exactly where you left off: do not read again what you already know, finish what is left, and reply the way the task asks.', true, Math.min(want, room))
        stepCost += more.costUsd
        stepTokens += more.tokens
        spent += more.costUsd
        c.cost += more.costUsd
        for (const d of more.denials ?? []) denied.add(d)
        res = more
      }

      // The agent finished one item and stopped, as models do. Instead of ending the step (and starting a
      // fresh session that re-reads everything), ask the SAME session for the next one, for as long as it is
      // completing items and its context is healthy. The engine decides when to stop, not the model.
      let rounds = 1
      if (startDone !== undefined && res.ok) {
        const maxRounds = node.config.maxRounds ?? DEFAULT_ROUNDS
        const rotateAt = node.config.rotateTokens ?? DEFAULT_ROTATE_TOKENS
        const stepCap = node.budget?.maxUsd ?? bp.defaultBudget.maxUsd ?? remaining
        let ticked = startDone
        for (;;) {
          const after = readPlan()
          if (!after || after.done <= ticked) break // that round completed nothing: stop, the next pass starts clean
          ticked = after.done
          if (after.open.length === 0 || rounds >= maxRounds || stepTokens > rotateAt || c.signal.aborted) break
          const room = Math.min(stepCap - stepCost, remainingUsd())
          if (room < MIN_STEP_USD) break
          const refused = [...denied].slice(-3)
          const more = await callAgent(
            `Good. Continue with the next item that is not ticked yet: ${after.open[0]}\n\nSame rules as before: build it properly, run the build and the tests yourself, fix what fails, tick it in the plan, and reply in two sentences.${
              refused.length ? `\n\nThese commands were refused earlier: ${refused.join('; ')}. Run commands plainly from the project root, with no \`cd\`, pipes, \`&&\` or redirects.` : ''
            }`,
            true,
            room
          )
          rounds++
          stepCost += more.costUsd
          stepTokens += more.tokens
          spent += more.costUsd
          c.cost += more.costUsd
          for (const d of more.denials ?? []) denied.add(d)
          res = more
          if (!more.ok) break
        }
      }
      res = { ...res, costUsd: stepCost, tokens: stepTokens }
      if (denied.size) res = { ...res, result: `${res.result}\n\nCommands the CLI refused: ${[...denied].slice(0, 5).join('; ')}` }
      if (rounds > 1) {
        const completed = (readPlan()?.done ?? startDone ?? 0) - (startDone ?? 0)
        res = { ...res, result: `${res.result}\n\n(One session, ${rounds} rounds, ${completed} plan item${completed === 1 ? '' : 's'} completed.)` }
      }
      // A killed or failed step may have left no resumable session behind.
      if (res.ok) c.sessions.set(node.id, { id: res.sessionId, cwd: stepCwd })

      // The plan tasks it built are ticked, if the agent did not: not when it stopped to ask a question.
      if (res.ok && node.config.tick && node.config.worktree && !/^QUESTION:/m.test(res.result ?? '')) {
        const file = path.resolve(stepCwd, renderTemplate(node.config.tick.plan, vars))
        const ids = renderTemplate(node.config.tick.ids, vars).split(/[\s,]+/)
        if (file.startsWith(path.resolve(stepCwd) + path.sep) && fs.existsSync(file)) {
          const t = tickTasks(fs.readFileSync(file, 'utf8'), ids)
          if (t.changed) fs.writeFileSync(file, t.text)
        }
      }
      // It was settling a merge with what landed meanwhile: finished if nothing conflicts any more. Otherwise it goes
      // back once, and after that the merge is undone and left for landing. Markers are never committed.
      let stillMerging: string[] = []
      if (c.merging && node.config.worktree) {
        const m = c.merging
        const open = await git.mergeInProgress(stepCwd)
        stillMerging = open ? await git.stillConflicted(stepCwd, m.files, m.marked) : []
        if (stillMerging.length && (!res.ok || ++m.rounds > 1)) {
          await git.abortMerge(stepCwd)
          stillMerging = []
          c.merging = undefined
          c.catchUps = ROUNDS.buildCatchUps
        } else if (!stillMerging.length) c.merging = undefined
      }
      // Whatever the agent left becomes commits on its branch, so the
      // work survives the worktree being removed.
      let changed: boolean | undefined
      if (node.config.worktree && stepBranch && !stillMerging.length) {
        try {
          changed = (await git.finishMerge(stepCwd)) || (await git.commitAll(stepCwd, `agentship: ${node.label || node.config.role} (${bp.name})`))
        } catch (err) {
          res.ok = false
          res.error = `Could not commit the agent's work: ${(err as Error).message}`
        }
      }

      // An agent working in the merge's scratch copy (a repair after the
      // merged result failed its tests) edits the very result that gets tested
      // and landed. Commit its edits on top of the merge and move the result to
      // them, so the next test and Land see exactly what it left. The base
      // branch itself is still untouched until Land.
      if (integ && !node.config.worktree && stepCwd === integ.wt.path) {
        try {
          changed = await git.commitAll(stepCwd, `agentship: ${node.label || node.config.role} (${bp.name})`)
          if (changed) {
            integ.sha = await git.head(stepCwd)
            await keepResult()
          }
        } catch (err) {
          res.ok = false
          res.error = `Could not commit the repair: ${(err as Error).message}`
        }
      }

      const overTokens = node.budget?.maxTokens ?? bp.defaultBudget.maxTokens
      const tokenBust = Boolean(overTokens && res.tokens > overTokens)
      const passed = res.ok && !tokenBust
      // A structured answer is data for whatever reads it next: cut short, it would not parse.
      const summary = res.structured !== undefined ? clip(JSON.stringify(res.structured), 40_000) : clip(res.result)
      const error = passed ? undefined : tokenBust ? `Used ${res.tokens.toLocaleString()} tokens; the limit was ${overTokens!.toLocaleString()}.` : (res.error ?? 'Failed.')

      emit({
        type: 'node.finished',
        at: this.now(),
        runId,
        nodeId: node.id,
        attempt,
        status: passed ? 'passed' : 'failed',
        costUsd: res.costUsd,
        tokens: res.tokens,
        summary,
        error,
        branch: stepBranch,
        ...(res.cancelled || res.timedOut || res.budgetExhausted ? { cutOff: true as const } : {})
      })
      if (c.local) {
        const before = c.local[node.id]
        c.local[node.id] = {
          state: passed ? 'passed' : 'failed',
          attempts: attempt,
          costUsd: (before?.costUsd ?? 0) + res.costUsd,
          tokens: (before?.tokens ?? 0) + res.tokens,
          detail: error ?? summary,
          branch: stepBranch,
          sessionId
        }
      }

      if (stepBranch) {
        c.branch = stepBranch
        c.cwd = stepCwd
      }
      const label = node.label || node.config.role
      if (res.cancelled) return { stop: stopOf(c) }
      if (res.budgetExhausted) return { stop: { status: 'budget', reason: `"${label}" hit its dollar limit.` } }
      if (tokenBust) return { stop: { status: 'budget', reason: `"${label}" exceeded its token limit.` } }
      // Out of time is not wrong: the work so far is kept on its branch, and continuing picks it up in the same session.
      if (res.timedOut) return { stop: { status: 'interrupted', reason: `"${label}" ${RAN_OUT_OF_TIME} (${node.budget?.maxMinutes ?? DEFAULT_AGENT_MINUTES} minutes). Its work so far is kept; continuing picks it up where it stopped.` } }
      if (!res.ok) return { stop: { status: 'failed', reason: `"${label}" failed: ${res.error ?? 'unknown error'}` } }
      if (stillMerging.length) {
        c.feedbackLead = 'Some files still have conflicts. Settle these too, keeping both your work and what landed, and remove every marker:'
        c.feedback = stillMerging.map((f) => `- ${f}`).join('\n')
        return { next: node }
      }

      // A step that edits the tree and leaves it exactly as it was. Once is fine (the
      // brief tells a repair to change nothing for an environmental failure). Twice in a
      // row, whether it was a repair or a fresh pass round a loop, means nothing is
      // happening and the next pass would only spend money repeating it.
      const freshPass = c.loopBack === node.id
      if (c.loopBack === node.id) c.loopBack = undefined
      const repairing = resume || freshPass || Boolean(integ && !node.config.worktree && stepCwd === integ.wt.path)
      if (repairing && changed === false) {
        c.idleRepairs = (c.idleRepairs ?? 0) + 1
        if (c.idleRepairs >= IDLE_REPAIRS_LIMIT) {
          return { stop: { status: 'failed', reason: `"${label}" changed nothing ${c.idleRepairs} times in a row, so this is not making progress. It said: ${brieflyPut(summary)}` } }
        }
      } else if (changed) {
        c.idleRepairs = 0
      }

      c.upstream = summary
      return { next: outEdge(node, 'next') }
    }

    /**
     * The app running for a step that looks at it: in a scratch copy of what it is looking at, with its dependencies
     * installed. `use` is told where (or why not); the app and the copy go when it ends.
     */
    const withApp = async <T>(c: Ctx, nodeId: string, use: (running: string, dir?: string, drive?: string) => Promise<T>): Promise<T> => {
      if (!this.deps.serveApp) return use('')
      let copy: Awaited<ReturnType<typeof git.createDetachedWorktree>> | null = null
      let stop = (): void => undefined
      let running = ''
      let drive: string | undefined
      try {
        copy = await git.createDetachedWorktree(a.projectPath, this.deps.worktreeRoot, `${short}-${git.safeName(nodeId)}-app`, c.branch ?? 'HEAD')
        await syncDeps(copy.path, c.signal)
        const r = await this.deps.serveApp(copy.path, c.signal)
        if ('url' in r) {
          stop = r.stop
          drive = r.drive
          running = drive ? DESKTOP_DRIVEN : `Agent Ship has already started the app for you at ${r.url}. Open that address with the browser tools; do not start the app yourself. If it does not load, that is the first thing to fix.${isDesktopApp(copy.path) ? DESKTOP_APP : ''}`
        } else running = `Agent Ship tried to start the app and could not: ${clip(r.error, 400)}. An app that does not start is the first thing to fix: say so, then look at what you can.`
      } catch (err) {
        running = `Agent Ship could not prepare the app (${clip((err as Error).message, 300)}). ${START_IT_YOURSELF}`
      }
      try {
        return await use(running, copy?.path, drive)
      } finally {
        stop()
        if (copy) await git.removeWorktree(a.projectPath, copy).catch(() => undefined)
      }
    }

    /** One agent step. One that asks for the app (`serve`) gets it running first and is told where. */
    const agentStep = async (c: Ctx, node: Extract<BlueprintNode, { kind: 'agent' }>, attempt: number): Promise<Step> =>
      node.config.serve ? withApp(c, node.id, (running, dir, drive) => agentStepInner(c, node, attempt, running, dir, drive)) : agentStepInner(c, node, attempt)

    // --- running the tests --------------------------------------------------------

    /** The failing tests by name, to end a sentence with. */
    const failing = (detail: string): string => {
      const names = parseGateOutput(detail).failures.map((f) => brieflyPut(f.name, 90))
      return names.length ? ` Failing: ${names.slice(0, 3).join('; ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}.` : ''
    }

    /** One command, in its turn. The clock starts when it does, not while it waits. */
    const runInTurn = async (command: string, cwd: string, minutes: number, signal: AbortSignal): Promise<{ code: number; tail: string; timedOut: boolean; ms: number }> => {
      const mine = await this.testsOfProject.take(a.projectPath, signal)
      const here = mine && (await this.testsHere.take('here', signal))
      try {
        if (!here) return { code: 1, tail: 'Stopped before it ran.', timedOut: false, ms: 0 }
        const from = Date.now()
        return { ...(await runCommand(command, cwd, minutes * 60_000, signal)), ms: Date.now() - from }
      } finally {
        here?.()
        mine?.()
      }
    }

    /** Whether the base branch passes the same command by itself: a failure that was already there is not this work's doing. */
    const alreadyFails = async (command: string, minutes: number, signal: AbortSignal): Promise<string> => {
      if (!integ) return ''
      const { baseTip, base } = integ
      const known = failsOnBase.get(baseTip)
      if (known !== undefined) return known
      let said = ''
      let copy: git.Worktree | null = null
      try {
        copy = await git.createDetachedWorktree(a.projectPath, this.deps.worktreeRoot, `${short}-base`, baseTip)
        if ((await syncDeps(copy.path, signal)).ok) {
          const out = await runInTurn(command, copy.path, minutes, signal)
          if (out.code !== 0 && !out.timedOut && !signal.aborted) said = `The tests already fail on ${base} by itself, without this work.${failing(`exit ${out.code}\n${out.tail}`)} Fix those too if you can.`
        }
      } catch {
        /* a question that could not be answered changes nothing */
      } finally {
        if (copy) await git.removeWorktree(a.projectPath, copy).catch(() => undefined)
      }
      failsOnBase.set(baseTip, said)
      return said
    }

    const checkByCommand = async (c: Ctx, node: Extract<BlueprintNode, { kind: 'gate' }>): Promise<{ pass: boolean; detail: string; note: string; stop?: Stop }> => {
      const steady = Boolean(node.config.steady)
      const minutes = node.budget?.maxMinutes ?? DEFAULT_GATE_MINUTES
      // Dependencies first: what THIS copy's package.json declares, installed
      // or linked, so the command answers for the project and nothing else.
      const env = await syncDeps(c.cwd, c.signal)
      const noPackages = (r: { reason: string }): { pass: false; detail: string; note: string; stop: Stop } => ({
        pass: false,
        detail: `exit 1\n${r.reason}`,
        note: '',
        stop: { status: 'failed', reason: `The project's packages could not be installed on this computer, so nothing was tested. The code is not the problem: try again. ${brieflyPut(r.reason.split('\n').find((l) => /\bE[A-Z]{4,}\b/.test(l)) ?? '', 140)}`.trim() }
      })
      if (!env.ok) return 'environment' in env && env.environment ? noPackages(env) : { pass: false, detail: `exit 1\n${env.reason}`, note: '' }

      const command = renderTemplate(node.config.command, promptVars(view(), c.upstream, { branch: c.branch ?? '' })).trim()
      let treeId = await git.workingTreeId(c.cwd).catch(() => '')
      // The plan's own documents change while work lands, and no test reads them.
      if (treeId && steady) treeId = await git.treeWithoutPlan(a.projectPath, treeId).catch(() => treeId)
      const trees = steady ? this.passed : passedTrees
      const key = `${a.projectPath}\0${command}\0${treeId}`
      const seen = treeId ? trees.get(key) : undefined
      if (seen && (seen.ran || !node.config.requireTests)) return { pass: true, detail: `exit 0\nSkipped: this exact tree already passed this command at "${seen.by}".`, note: '' }

      const run = (): Promise<{ code: number; tail: string; timedOut: boolean; ms: number }> =>
        steady ? runInTurn(command, c.cwd, minutes, c.signal) : runCommand(command, c.cwd, minutes * 60_000, c.signal).then((o) => ({ ...o, ms: 0 }))
      let out = await run()
      // Its own tool is missing: something emptied the packages. Put back, and run again; that is not a failed test.
      if (out.code !== 0 && !out.timedOut && !c.signal.aborted && TOOL_MISSING.test(out.tail) && fs.existsSync(path.join(c.cwd, 'package.json'))) {
        const again = await Promise.resolve().then(() => removePackages(path.join(c.cwd, 'node_modules'))).then(() => syncDeps(c.cwd, c.signal)).catch((err: Error) => ({ ok: false as const, reason: err.message, environment: true }))
        if (!again.ok) return noPackages(again)
        out = await run()
      }
      let fluke = ''
      if (steady && out.code !== 0 && !out.timedOut && out.ms < RERUN_UNDER_MS && !c.signal.aborted) {
        const first = `exit ${out.code}\n${out.tail}`
        out = await run()
        if (out.code === 0) fluke = `Passed the second time it was run, on the same code.${failing(first).replace(' Failing:', ' Failed the first time:')}\n`
      }
      let pass = out.code === 0
      let detail = out.timedOut ? `Timed out.\n${out.tail}` : `exit ${out.code}\n${fluke}${out.tail}`
      const ran = !ranNoTests(out.tail)
      if (pass && treeId) {
        trees.set(key, { by: node.label || 'a gate', ran })
        if (trees.size > 400) trees.delete(trees.keys().next().value!)
      }
      if (pass && node.config.requireTests && !ran) {
        pass = false
        detail = [
          'exit 0, but NO TESTS RAN, so this gate verified nothing.',
          'Write at least one real test for what you built (the plan item\'s "Done when" line says what to check).',
          'Do not change the test script or its flags to tolerate having no tests.',
          '',
          out.tail
        ].join('\n')
      }
      const note = !pass && steady && !out.timedOut && !c.signal.aborted && c === main ? await alreadyFails(command, minutes, c.signal) : ''
      return { pass, detail, note }
    }

    /**
     * Brings a builder's branch up to date with the base before its tests, so they answer for what will really land.
     * Mostly free. What conflicts goes back to the builder, which still knows what its own changes are for: cheaper and
     * better than an agent that meets both sides for the first time at landing.
     */
    const catchUpWithBase = async (c: Ctx, node: Extract<BlueprintNode, { kind: 'gate' }>): Promise<{ detail: string; lead: string; next: BlueprintNode } | null> => {
      if (!node.config.freshBase || !c.branch || integ || (c.catchUps ?? 0) >= ROUNDS.buildCatchUps) return null
      const builder = outEdge(node, 'fail')
      const base = renderTemplate(node.config.freshBase, promptVars(view(), c.upstream, { branch: c.branch })).trim()
      if (builder?.kind !== 'agent' || !c.sessions.has(builder.id) || !(await git.refExists(a.projectPath, `refs/heads/${base}`))) return null
      const now = await git.tip(a.projectPath, `refs/heads/${base}`)
      if (await git.contains(a.projectPath, c.branch, now)) return null
      c.catchUps = (c.catchUps ?? 0) + 1
      const fork = await git.mergeBase(a.projectPath, c.branch, now).catch(() => '')
      if (!fork) return null
      const m = await git.mergeNoFf(c.cwd, now, `Merge ${base} into ${c.branch}`).catch(() => null)
      if (!m || m.ok) return null
      c.merging = { files: m.conflicts, marked: git.withMarkers(c.cwd, m.conflicts), rounds: 0 }
      const list = m.conflicts.map((f) => `  - ${f}`).join('\n')
      return {
        next: builder,
        detail: `Other work landed on ${base} meanwhile and changed ${m.conflicts.length} of the same files. The builder is combining them: ${m.conflicts.join(', ')}`,
        lead: brief('builder', 'catch-up', { base, conflicts: list, landed: (await git.storyOf(a.projectPath, fork, now)) || 'Its commits do not say.' })
      }
    }

    // --- one gate ---------------------------------------------------------------
    const gateStep = async (c: Ctx, node: Extract<BlueprintNode, { kind: 'gate' }>, attempt: number): Promise<Step> => {
      emit({ type: 'node.started', at: this.now(), runId, nodeId: node.id, attempt, cwd: c.cwd, ...copyFields(c) })
      let pass = false
      let detail = ''
      let by: 'command' | 'human' | 'agent' = 'command'
      let stop: Stop | undefined
      let gateCost = 0
      let gateTokens = 0
      let note = ''
      let uncounted: Extract<RunEvent, { type: 'gate.result' }>['uncounted']

      if (node.config.check === 'human') {
        by = 'human'
        // A person may take hours: other work need not wait to land. If the base moves meanwhile, Land catches up.
        letOthersLand()
        // A question gate only stops when the step before asked something.
        const question = node.config.askOnly ? questionIn(c.upstream) : null
        if (node.config.askOnly && !question) {
          pass = true
          detail = 'No question: it carried on.'
        } else {
          emit({ type: 'gate.awaiting', at: this.now(), runId, nodeId: node.id, attempt, instructions: question ?? (node.config.instructions || 'Approve to continue.') })
          const decision = await new Promise<{ approve: boolean; note: string }>((resolve) => {
            live.decide = resolve
            live.abort.signal.addEventListener('abort', () => resolve({ approve: false, note: 'Run cancelled.' }), { once: true })
          })
          live.decide = undefined
          if (question) {
            // Any answer goes back to the agent that asked; "approve" with nothing said means "your call".
            pass = false
            const answer = decision.note.trim() || 'No answer: use your best judgement, say in your reply what you assumed, and carry on.'
            detail = `Q: ${question}\nA: ${answer}`
          } else {
            pass = decision.approve
            detail = decision.note || (pass ? 'Approved.' : 'Rejected.')
          }
        }
      } else if (node.config.check === 'agent') {
        // The loop primitive: an agent judges pass/fail instead of a shell
        // command, reusing the gate's own retry cap as the loop's iteration
        // cap and its `fail` edge as "not done yet, go around again".
        by = 'agent'
        const remaining = roomFor(MIN_STEP_USD)
        if (remaining < MIN_STEP_USD) {
          stop = usedUp()
          uncounted = 'no-answer'
          detail = 'No budget left to ask.'
        } else {
          const judgeWith = (running: string): string =>
            renderTemplate(node.config.agentPrompt, promptVars(view(), c.upstream, { branch: c.branch ?? '', running: running || START_IT_YOURSELF }))
          const capUsd = Math.min(node.budget?.maxUsd ?? bp.defaultBudget.maxUsd ?? remaining, remaining)
          const label = node.label || 'Gate'
          const pick = routed(node.config.agentRoute, attempt)
          const judgeMcp = allowedMcp(node.config.agentMcp ?? [], privacy())
          reserved += capUsd
          let res: StepResult
          try {
            const session = crypto.randomUUID()
            const ask = (prompt: string, resume: boolean, maxUsd: number, drive?: string): Promise<StepResult> => this.deps.adapter.run({
              role: node.config.agentRoute?.role ?? 'review',
              prompt,
              cwd: c.cwd,
              sessionId: session,
              resume,
              model: pick?.model ?? node.config.agentModel,
              effort: pick?.effort,
              fallbackModels: pick?.fallback,
              mcpConfig: judgeMcp.length ? mcpConfigJson(judgeMcp, process.platform, browserChannel(), mcpLaunch(), drive) : undefined,
              access: 'read',
              tools: [...node.config.agentTools.map((t) => renderTemplate(t, promptVars(view(), c.upstream, { branch: c.branch ?? '' }))), ...brainTools(false, judgeMcp)],
              maxUsd,
              jsonSchema: AGENT_GATE_SCHEMA,
              env: { AGENT_SHIP_NAME: label, AGENT_SHIP_ROLE: 'Gate', AGENT_SHIP_TASK: `${bp.name}: ${label}` },
              timeoutMs: (node.budget?.maxMinutes ?? DEFAULT_AGENT_MINUTES) * 60_000,
              signal: c.signal
            })
            const judge = async (running: string, _dir?: string, drive?: string): Promise<StepResult> => {
              const first = await ask(judgeWith(running), false, capUsd, drive)
              if (!first.budgetExhausted || c.signal.aborted) return first
              // It looked for longer than its share: what it has seen is paid for, so it is asked for its answer.
              const room = Math.min(Math.max(MONEY.minTopUpUsd, capUsd / 2), roomFor(Math.max(0, MONEY.minTopUpUsd + first.costUsd - capUsd)) + capUsd - first.costUsd)
              if (room < MONEY.minTopUpUsd) return first
              const last = await ask('You reached your spending limit for looking. Do not look at anything else: answer now, from what you have already seen.', true, room, drive)
              return { ...last, costUsd: first.costUsd + last.costUsd, tokens: first.tokens + last.tokens }
            }
            res = node.config.agentServe ? await withApp(c, node.id, judge) : await judge('')
          } finally {
            reserved -= capUsd
          }
          spent += res.costUsd
          gateCost = res.costUsd
          gateTokens = res.tokens
          if (res.cancelled) {
            stop = stopOf(c)
            detail = 'Cancelled.'
          } else if (res.budgetExhausted) {
            stop = { status: 'budget', reason: `"${label}" hit its dollar limit.` }
            uncounted = 'no-answer'
            detail = 'Hit its dollar limit before answering.'
          } else if (!res.ok) {
            // Ambiguous, not fatal: let the ordinary retry cap decide how long
            // to keep trying rather than ending the whole run on one bad call.
            detail = `Could not evaluate: ${res.error ?? 'unknown error'}.`
          } else {
            const s = res.structured as { done?: unknown; reason?: unknown } | undefined
            // Never trust a missing or malformed answer as "done" - an
            // ambiguous reply must never silently end the loop early.
            pass = s?.done === true
            detail = typeof s?.reason === 'string' && s.reason.trim() ? s.reason.trim() : pass ? 'Done.' : 'Not done yet.'
          }
        }
      } else if (node.config.check === 'plan') {
        const rel = renderTemplate(node.config.planFile ?? '', promptVars(view(), c.upstream, { branch: c.branch ?? '' })).trim()
        const file = path.resolve(c.cwd, rel)
        const root = path.resolve(c.cwd)
        if (!rel || !(file === root || file.startsWith(root + path.sep))) {
          stop = { status: 'failed', reason: `"${node.label || 'gate'}" points at "${rel}", which is not a file inside the project.` }
          detail = 'Bad plan path.'
        } else if (!fs.existsSync(file)) {
          stop = { status: 'failed', reason: `The plan "${rel}" was not found.` }
          detail = 'No plan file.'
        } else {
          const p = planProgress(fs.readFileSync(file, 'utf8'))
          if (p.total === 0) {
            pass = true
            detail = `${rel} has no tick-box items (- [ ]), so progress is left to the next check.`
          } else if (p.open.length === 0) {
            pass = true
            detail = `All ${p.total} items in ${rel} are ticked.`
          } else {
            detail = `${p.done} of ${p.total} items in ${rel} are ticked. Next: ${clip(p.open[0], 200)}`
            // A whole session that completed no item, twice running, is not going anywhere.
            c.planStalls = c.planOpen !== undefined && p.open.length >= c.planOpen ? (c.planStalls ?? 0) + 1 : 0
            c.planOpen = p.open.length
            if (c.planStalls >= PLAN_STALL_LIMIT) {
              stop = { status: 'failed', reason: `No plan item was completed in the last ${c.planStalls} sessions, so the run stopped. ${detail}` }
            }
          }
        }
      } else {
        const behind = await catchUpWithBase(c, node)
        if (behind) {
          emit({ type: 'gate.result', at: this.now(), runId, nodeId: node.id, attempt, pass: false, by, detail: behind.detail, uncounted: 'catch-up' })
          c.feedbackLead = behind.lead
          c.feedback = ''
          return { next: behind.next }
        }
        const r = await checkByCommand(c, node)
        ;({ pass, detail, note, stop } = r)
      }

      // A missing package is an environment fact, not a code failure: say which.
      const hint = !pass && by === 'command' ? [missingPackageHint(detail, c.cwd), note].filter(Boolean).join('\n\n') : ''
      if (hint) detail = `${detail}

${hint}`
      emit({ type: 'gate.result', at: this.now(), runId, nodeId: node.id, attempt, pass, by, detail: clip(detail, 6_000), costUsd: gateCost, tokens: gateTokens, ...(uncounted ? { uncounted } : {}) })
      if (stop) return { stop }
      if (c.signal.aborted) return { stop: stopOf(c) }

      if (pass) return { next: outEdge(node, 'pass') }

      const failCount = (c.fails.get(node.id) ?? 0) + 1
      c.fails.set(node.id, failCount)
      const repair = outEdge(node, 'fail')
      const maxRetries = node.budget?.maxRetries ?? 0
      if (!repair) return { stop: { status: 'failed', reason: `Gate "${node.label || 'gate'}" failed.` } }
      if (failCount > maxRetries) {
        if (node.config.askOnly) {
          return { stop: { status: 'failed', reason: `It has asked ${failCount} questions in this run, so it stopped for a person to look at the plan. Last: ${clip(detail, 300)}` } }
        }
        if (node.config.check === 'agent' && node.config.repairOnFail) {
          return { stop: { status: 'failed', reason: `The reviewer still did not accept the work after ${failCount} rounds. Its last word: ${clip(detail, 400)}` } }
        }
        if (node.config.check === 'plan') {
          return { stop: { status: 'failed', reason: `Stopped after ${failCount} passes with the plan unfinished (the cap is ${maxRetries}). ${detail}` } }
        }
        return { stop: { status: 'failed', reason: `"${node.label || 'A check'}" still failed after ${failCount} tr${failCount === 1 ? 'y' : 'ies'}, the most it may try.${by === 'command' ? failing(detail) : ''}` } }
      }
      // A recognised test/lint runner's own failure list makes a far more
      // addressable prompt than a raw output tail; falls back to the tail
      // untouched when the tool or its format isn't one we know.
      // "Go round again" (the plan has more items, or an agent says it is not done) is
      // the NEXT piece of work, not a repair of the last one: start the builder fresh
      // instead of resuming one ever-growing conversation, and tell it what is left.
      // A reviewer's verdict and a person's answer go back to the session that did the work.
      if (node.config.check === 'agent' && node.config.repairOnFail) {
        c.feedbackLead = 'An independent reviewer read your changes against the task and did not accept them yet. Fix what it found, run the tests again, then reply with a short summary.'
        c.feedback = detail
        return { next: repair }
      }
      if (node.config.askOnly) {
        c.feedbackLead = 'You asked a question, and the person supervising this run answered. Carry on with the work, using their answer.'
        c.feedback = detail
        return { next: repair }
      }
      if (node.config.check === 'agent' || node.config.check === 'plan') {
        if (repair.kind === 'agent') {
          c.sessions.delete(repair.id)
          c.loopBack = repair.id
        }
        c.feedback = detail
        return { next: repair }
      }
      c.feedback = hint ? `${repairFeedback(detail.slice(0, detail.length - hint.length - 2))}

${hint}` : repairFeedback(detail)
      return { next: repair }
    }

    // --- the chain each parallel copy walks (agents and command gates only) -------
    const copyLoop = async (c: Ctx, start: BlueprintNode | undefined): Promise<Stop | null> => {
      let node = start
      while (node && node.kind !== 'join') {
        if (c.signal.aborted) return stopOf(c)
        if (++c.executions > MAX_NODE_EXECUTIONS) return { status: 'failed', reason: 'Stopped: too many steps (possible loop).' }
        const attempt = nextAttempt(node.id)
        let r: Step
        if (node.kind === 'agent') r = await agentStep(c, node, attempt)
        else if (node.kind === 'gate' && node.config.check === 'command') r = await gateStep(c, node, attempt)
        else return { status: 'failed', reason: `"${node.label || node.kind}" cannot run inside parallel copies.` }
        if ('stop' in r) return r.stop
        node = r.next
      }
      return null
    }

    /** Removes a copy's scratch directory, keeping (or, for a loser, dropping) its branch. */
    const discard = async (wt: git.Worktree, dropBranch: boolean): Promise<void> => {
      try {
        if (!wt.detached) {
          await git.dropUnfinishedMerge(wt.path)
          await git.commitAll(wt.path, 'agentship: work in progress at end of parallel section').catch(() => false)
        }
      } finally {
        await git.removeWorktree(a.projectPath, wt)
      }
      // Only ever a branch this run made itself.
      if (dropBranch && wt.branch.startsWith('agentship/')) await git.deleteBranch(a.projectPath, wt.branch)
    }

    /** An agent reads each passing copy's diff and names the best one. */
    const judgeCopies = async (
      join: Extract<BlueprintNode, { kind: 'join' }>,
      passers: Ctx[],
      base: string
    ): Promise<{ chosen: Ctx; note: string; cost: number; tokens: number } | { stop: Stop }> => {
      const cheapest = passers.reduce((m, c) => (c.cost < m.cost ? c : m))
      const fallback = (why: string, cost = 0, tokens = 0): { chosen: Ctx; note: string; cost: number; tokens: number } => ({
        chosen: cheapest,
        note: `${why}, so the cheapest passing copy was kept`,
        cost,
        tokens
      })
      const remaining = remainingUsd()
      if (remaining < MIN_STEP_USD) return fallback('There was no budget left for the judge')

      const attempts: string[] = []
      for (const c of passers) {
        const diff = c.worktrees.size && c.branch ? await git.diffText(a.projectPath, base, c.branch) : ''
        attempts.push(`### Copy ${c.copy!.index}${c.branch && c.worktrees.size ? ` (branch ${c.branch})` : ''}\nIts final message:\n${clip(c.upstream, 1_500)}\n${diff ? `\nWhat it changed:\n${diff}` : ''}`)
      }
      const task = Object.entries(a.inputs).map(([k, v]) => `${k}: ${clip(v, 2_000)}`).join('\n')
      const prompt = judgePrompt({ count: passers.length, task, criteria: join.config.criteria, attempts, copies: passers.map((c) => c.copy!.index) })

      const capUsd = Math.min(join.budget?.maxUsd ?? bp.defaultBudget.maxUsd ?? remaining, remaining)
      reserved += capUsd
      let res: StepResult
      try {
        res = await this.deps.adapter.run({
          role: 'review',
          prompt,
          cwd: a.projectPath,
          sessionId: crypto.randomUUID(),
          resume: false,
          model: JUDGING_MODEL,
          access: 'read',
          tools: [],
          maxUsd: capUsd,
          jsonSchema: JUDGE_SCHEMA,
          env: { AGENT_SHIP_NAME: 'Judge', AGENT_SHIP_ROLE: 'Judge', AGENT_SHIP_TASK: `${bp.name}: pick the best of ${passers.length}` },
          timeoutMs: (join.budget?.maxMinutes ?? DEFAULT_GATE_MINUTES) * 60_000,
          signal: live.abort.signal
        })
      } finally {
        reserved -= capUsd
      }
      spent += res.costUsd
      if (res.cancelled) return { stop: stopOf(main) }
      if (!res.ok) return fallback(`The judge failed (${res.error ?? 'unknown error'})`, res.costUsd, res.tokens)
      const s = res.structured as { winner?: unknown; reason?: unknown } | undefined
      const chosen = passers.find((c) => c.copy!.index === s?.winner)
      if (!chosen) return fallback('The judge did not name one of the passing copies', res.costUsd, res.tokens)
      return { chosen, note: `Judge: ${clip(String(s?.reason ?? 'no reason given'), 400)}`, cost: res.costUsd, tokens: res.tokens }
    }

    // --- a parallel section: Fan-out, N copies of the chain, Join -------------------
    const section = async (fan: Extract<BlueprintNode, { kind: 'fanout' }>, attempt: number): Promise<Step> => {
      const { join } = parallelSection(bp, fan.id)
      if (!join) return { stop: { status: 'failed', reason: `Fan-out "${fan.label || 'fan-out'}" has no Join.` } }
      const first = nextNode(bp, fan, 'next')
      const total = fan.config.count
      const strategy = join.config.strategy
      const need = strategy === 'all' ? total : strategy === 'quorum' ? join.config.quorum : 1
      const base = main.branch ?? 'HEAD'

      emit({ type: 'node.started', at: this.now(), runId, nodeId: fan.id, attempt, cwd: main.cwd, copies: total })

      // Copies stop when the run stops, or earlier when the join is already decided.
      const controller = new AbortController()
      const relay = (): void => controller.abort()
      live.abort.signal.addEventListener('abort', relay, { once: true })
      if (live.abort.signal.aborted) controller.abort()

      const copies = Array.from({ length: total }, (_, i): Ctx => ({
        cwd: main.cwd,
        branch: main.branch,
        upstream: main.upstream,
        feedback: '',
        sessions: new Map(),
        worktrees: new Map(),
        fails: new Map(),
        signal: controller.signal,
        copy: { index: i + 1, total },
        local: {},
        executions: 0,
        cost: 0
      }))
      const outcome: (Stop | null | undefined)[] = new Array<Stop | null | undefined>(total).fill(undefined)
      const passOrder: number[] = []
      let keep: Ctx | undefined
      let dropLosers = false

      try {
        let cursor = 0
        const worker = async (): Promise<void> => {
          while (cursor < total) {
            const i = cursor++
            if (controller.signal.aborted) {
              outcome[i] = { status: 'cancelled', reason: 'Not started: the join was already decided.', superseded: true }
              continue
            }
            const stop = await copyLoop(copies[i], first)
            outcome[i] = stop
            if (stop === null) passOrder.push(i)
            const hardFails = outcome.filter((o) => o && !o.superseded).length
            const decidedYes = (strategy === 'first' || strategy === 'quorum') && passOrder.length >= need
            const decidedNo = total - hardFails < need
            if (decidedYes || decidedNo) controller.abort()
          }
        }
        await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, total) }, worker))
        live.abort.signal.removeEventListener('abort', relay)

        const passes = passOrder.length
        const failures = copies
          .map((c, i) => ({ c, o: outcome[i] }))
          .filter((x): x is { c: Ctx; o: Stop } => Boolean(x.o) && !x.o!.superseded)
        emit({
          type: 'node.finished',
          at: this.now(),
          runId,
          nodeId: fan.id,
          attempt,
          status: passes >= need ? 'passed' : 'failed',
          costUsd: 0,
          tokens: 0,
          summary: `${passes} of ${total} cop${total === 1 ? 'y' : 'ies'} finished${copies.some((_, i) => outcome[i]?.superseded) ? '; the rest were stopped once the join was decided' : ''}.`
        })
        if (live.abort.signal.aborted) return { stop: stopOf(main) }

        // --- the join -----------------------------------------------------------
        const jAttempt = nextAttempt(join.id)
        emit({ type: 'node.started', at: this.now(), runId, nodeId: join.id, attempt: jAttempt, cwd: main.cwd })
        const jLabel = join.label || 'join'
        const joinFailed = (reason: string, status: Finish = 'failed'): Step => {
          emit({ type: 'node.finished', at: this.now(), runId, nodeId: join.id, attempt: jAttempt, status: 'failed', costUsd: 0, tokens: 0, summary: '', error: reason })
          return { stop: { status, reason } }
        }

        if (passes < need) {
          const why = failures.map((x) => `copy ${x.c.copy!.index}: ${x.o.reason}`).join('; ')
          const allBudget = failures.length > 0 && failures.every((x) => x.o.status === 'budget')
          const needs = strategy === 'all' ? `all ${total} copies` : strategy === 'quorum' ? `${need} of ${total} copies` : 'at least one copy'
          return joinFailed(`Join "${jLabel}" needs ${needs} to finish; ${passes} did.${why ? ` ${why}` : ''}`, allBudget ? 'budget' : 'failed')
        }

        const passers = passOrder.slice().sort((x, y) => x - y).map((i) => copies[i])
        let chosen: Ctx | undefined
        let note = ''
        let cost = 0
        let tokens = 0
        if (strategy === 'first') {
          chosen = copies[passOrder[0]]
        } else if (strategy === 'best') {
          if (passers.length === 1) {
            chosen = passers[0]
          } else {
            const j = await judgeCopies(join, passers, base)
            if ('stop' in j) return joinFailed(j.stop.reason, j.stop.status)
            ;({ chosen, note, cost, tokens } = j)
          }
        }

        let summary: string
        let branch: string | undefined
        let cwd: string | undefined
        if (chosen) {
          const own = chosen.worktrees.size > 0
          main.upstream = chosen.upstream
          if (own) {
            main.branch = chosen.branch
            main.cwd = chosen.cwd
            branch = chosen.branch
            cwd = chosen.cwd
          }
          keep = chosen
          dropLosers = true
          summary = `Picked copy ${chosen.copy!.index} of ${total}${note ? `. ${note}` : ''}.\n\n${chosen.upstream}`
        } else {
          // all / quorum: every passing copy is an outcome; nothing is chosen between them.
          const lines = passers.map((c) => `Copy ${c.copy!.index}${c.worktrees.size && c.branch ? ` (branch ${c.branch})` : ''}:\n${c.upstream}`)
          main.upstream = lines.join('\n\n')
          summary = `${passers.length} of ${total} copies finished.\n\n${main.upstream}`
        }
        emit({ type: 'node.finished', at: this.now(), runId, nodeId: join.id, attempt: jAttempt, status: 'passed', costUsd: cost, tokens, summary: clip(summary), branch, cwd })
        return { next: outEdge(join, 'next') }
      } finally {
        live.abort.signal.removeEventListener('abort', relay)
        // Scratch directories all go. The winner's stays for the rest of the run.
        for (const c of copies) {
          for (const [key, wt] of c.worktrees) {
            if (c === keep) main.worktrees.set(`${fan.id}:${key}`, wt)
            else await discard(wt, dropLosers).catch(() => undefined)
          }
        }
      }
    }

    try {
      let node = seed.node

      // A flow that merges an existing branch (no agent of its own making one)
      // tests that branch in a scratch copy, so your checkout is never touched.
      const under = (a.inputs.branch ?? '').trim()
      const merging = bp.nodes.some((n) => n.kind === 'merge' || n.kind === 'land')
      const ownBranch = bp.nodes.some((n) => n.kind === 'agent' && n.config.worktree)
      if (merging && !ownBranch && under) {
        const wt = await git.createDetachedWorktree(a.projectPath, this.deps.worktreeRoot, `${short}-src`, under)
        main.worktrees.set('__source', wt)
        main.cwd = wt.path
        main.branch = under
      }

      while (node) {
        if (live.abort.signal.aborted) return stopped()
        if (++main.executions > MAX_NODE_EXECUTIONS) return finish('failed', 'Stopped: too many steps (possible loop).')

        const attempt = nextAttempt(node.id)

        if (node.kind === 'agent' || node.kind === 'gate' || node.kind === 'fanout') {
          // Back to building (Autopilot's repair of a merged result): that can take long, so others may land meanwhile.
          if (node.kind === 'fanout' || (node.kind === 'agent' && node.config.worktree)) letOthersLand()
          const r = node.kind === 'agent' ? await agentStep(main, node, attempt) : node.kind === 'gate' ? await gateStep(main, node, attempt) : await section(node, attempt)
          if ('stop' in r) {
            // The merged result failed its tests for good: next time its conflicts are settled afresh, not the same way again.
            const gaveUp = node.kind === 'gate' ? (main.fails.get(node.id) ?? 0) > 0 : (main.idleRepairs ?? 0) >= IDLE_REPAIRS_LIMIT
            if (integ && r.stop.status === 'failed' && gaveUp) {
              this.settleAfresh.add(`${a.projectPath}\0${integ.source}`)
              await git.dropKeptMerge(a.projectPath, integ.source)
            }
            return finish(r.stop.status, r.stop.reason)
          }
          node = r.next
          continue
        }

        if (node.kind === 'merge' || node.kind === 'land') {
          const label = node.label || node.kind
          const thisId = node.id
          if (node.kind === 'land') endTurn ??= await this.landings.take(a.projectPath, live.abort.signal)
          if (live.abort.signal.aborted) return stopped()
          // The base moved after the merge: do the merge step again, which only brings the result up to date.
          if (node.kind === 'land' && integ && integ.catchUps < ROUNDS.landCatchUps && (await git.tip(a.projectPath, `refs/heads/${integ.base}`).catch(() => integ!.baseTip)) !== integ.baseTip) {
            node = integ.node
            continue
          }
          emit({ type: 'node.started', at: this.now(), runId, nodeId: thisId, attempt, cwd: main.cwd })
          const failed = (reason: string, cost = 0, tokens = 0): void => {
            emit({ type: 'node.finished', at: this.now(), runId, nodeId: thisId, attempt, status: 'failed', costUsd: cost, tokens, summary: '', error: reason })
            finish('failed', reason)
          }
          const base = renderTemplate(node.config.baseBranch, promptVars(view(), main.upstream, { branch: main.branch ?? '' })).trim()
          if (!base || !(await git.refExists(a.projectPath, `refs/heads/${base}`))) {
            return failed(`The base branch "${base || node.config.baseBranch}" does not exist. Nothing was changed.`)
          }

          if (node.kind === 'merge') {
            const source = main.branch ?? ''
            if (!source) return failed('There is no branch to merge. Nothing was changed.')
            endTurn ??= await this.landings.take(a.projectPath, live.abort.signal)
            if (!endTurn) {
              emit({ type: 'node.finished', at: this.now(), runId, nodeId: thisId, attempt, status: 'failed', costUsd: 0, tokens: 0, summary: '', error: 'Cancelled.' })
              return stopped()
            }
            const baseTip = await git.tip(a.projectPath, `refs/heads/${base}`)
            const sourceTip = await git.tip(a.projectPath, source)
            const afresh = this.settleAfresh.delete(`${a.projectPath}\0${source}`)
            // The result from a moment ago, with the base having moved under it; or the one an earlier try was paid for.
            const before = integ as Merged | null
            const again: Merged | null = before && before.node.id === node.id && before.sourceTip === sourceTip && before.base === base ? before : null
            const kept: { sha: string; base: string } | null = again ? { sha: again.sha, base: again.baseTip } : node.config.resolveConflicts && !afresh ? await git.keptMerge(a.projectPath, source) : null
            const wt: git.Worktree = again ? again.wt : await git.createDetachedWorktree(a.projectPath, this.deps.worktreeRoot, `${short}-merge`, kept?.sha ?? baseTip)
            main.worktrees.set('__merge', wt)
            // What its tests left lying about must not get in the way of another merge.
            if (again) await git.discardEdits(wt.path)
            const message: string = node.config.message ?? (kept ? await git.messageOf(a.projectPath, kept.sha) : `Merge branch '${source}' into ${base}`)

            const cfg = node.config
            const cap = node.budget?.maxUsd ?? bp.defaultBudget.maxUsd ?? Infinity
            let used = 0
            const job = {
              cwd: wt.path, repo: a.projectPath, base, baseTip, source, sourceTip, message,
              resolve: cfg.resolveConflicts, prompt: cfg.resolverPrompt, about: cfg.about, forget: afresh,
              vars: promptVars(view(), main.upstream), minutes: node.budget?.maxMinutes, signal: live.abort.signal,
              room: (usd: number) => Math.min(roomFor(usd), cap - used),
              run: async (req: Parameters<Parameters<typeof combine>[0]['run']>[0]) => {
                const res = await this.deps.adapter.run({ ...req, env: { AGENT_SHIP_NAME: 'Conflict resolver', AGENT_SHIP_ROLE: 'Merge', AGENT_SHIP_TASK: `Combine ${source} with ${base}` } })
                spent += res.costUsd
                used += res.costUsd
                return res
              }
            }
            let made: Combined = { ok: true, how: '', paid: false, costUsd: 0, tokens: 0 }
            let summary = ''
            if (!kept) {
              made = await combine(job, 'source')
              if (made.ok) summary = `Merged ${source} into a scratch copy of ${base}. ${made.how}`
            } else if (kept.base === baseTip) summary = `Used the merge of ${source} into ${base} that was settled last time.`
            else {
              const moved = await git.changedBetween(a.projectPath, kept.base, baseTip)
              made = await combine(job, 'base')
              if (made.ok) {
                await git.sealMerge(wt.path, baseTip, sourceTip, message)
                summary = `${base} had moved on by ${moved.length} file${moved.length === 1 ? '' : 's'}, so the result was brought up to date with it. ${made.how}`
              }
            }
            if (!made.ok) {
              emit({ type: 'node.finished', at: this.now(), runId, nodeId: thisId, attempt, status: 'failed', costUsd: made.costUsd, tokens: made.tokens, summary: '', error: made.reason })
              return made.status === 'cancelled' ? stopped() : finish(made.status, made.reason)
            }

            integ = { wt, baseTip, sha: await git.head(wt.path), base, source, sourceTip, message, node, catchUps: (again?.catchUps ?? 0) + (again ? 1 : 0) }
            if (made.paid) await keepResult()
            main.cwd = wt.path // later gates test the merged result, not the branch
            emit({ type: 'node.finished', at: this.now(), runId, nodeId: thisId, attempt, status: 'passed', costUsd: made.costUsd, tokens: made.tokens, summary })
            node = outEdge(node, 'next')
            continue
          }

          // land: advance the base branch to the merge result that was tested.
          if (!integ) return failed('Nothing to land: a Merge step has to run first.')
          if (integ.base !== base) return failed(`This Land step targets ${base} but the merge was into ${integ.base}.`)
          const held = integ
          const holder = await git.worktreeHolding(a.projectPath, base)
          const moveBase = (): Promise<boolean> =>
            // Not while Agent Ship is saving the plan in the same checkout.
            git.inTurn(a.projectPath, async () => {
              if (!holder) return git.updateBranch(a.projectPath, base, held.sha, held.baseTip)
              // The branch is checked out somewhere, so it has to move together with its files.
              //
              // Case 1, the ordinary one: a fast-forward. Git allows it with uncommitted edits in that checkout, as
              // long as they are in files this work does not change, and never touches them.
              // Case 2 (Commit & land, a session working directly on the base branch): the
              // uncommitted files in that checkout ARE the work being landed. Only if they
              // are byte-identical to the tested result may the branch move to it and the
              // index be re-pointed, which changes no file and loses nothing. This is also
              // what a fast-forward needs when the session's new files are untracked and
              // would be "overwritten" by it.
              if (await git.fastForward(holder, held.sha)) return true
              if (!(await git.workingTreeMatches(holder, held.sha))) return false
              if (!(await git.updateBranch(a.projectPath, base, held.sha, held.baseTip))) return false
              await git.resetIndexToHead(holder)
              return true
            })
          let landed = await moveBase()
          if (!landed) {
            const movedOn = async (): Promise<boolean> => (await git.tip(a.projectPath, `refs/heads/${base}`)) !== held.baseTip
            const inTheWay = async (): Promise<string[]> => {
              if (!holder) return []
              const [mine, theirs] = await Promise.all([git.changedBetween(a.projectPath, held.baseTip, held.sha), git.uncommitted(holder)])
              return mine.filter((f) => theirs.includes(f))
            }
            let blocked = await inTheWay()
            // The plan being written this moment is not somebody's unsaved work: it is committed in a second or two.
            for (let i = 0; i < 6 && !landed && blocked.length && blocked.every((f) => f.startsWith('planning/')) && !(await movedOn()); i++) {
              await new Promise((done) => setTimeout(done, 500))
              landed = await moveBase()
              if (!landed) blocked = await inTheWay()
            }
            if (!landed) {
              await keepResult()
              if (!(await movedOn())) {
                return failed(
                  blocked.length
                    ? `You have uncommitted changes to ${blocked.slice(0, 3).join(', ')}${blocked.length > 3 ? ` and ${blocked.length - 3} more` : ''} in ${holder}, and this work changes ${blocked.length === 1 ? 'it' : 'them'} too. Commit or stash them, then try again: the finished merge is kept.`
                    : `${base} is checked out in ${holder} and git would not move it. Nothing was changed; the finished merge is kept, so try again.`
                )
              }
              if (held.catchUps >= ROUNDS.landCatchUps) return failed(`${base} ${BASE_MOVED}, ${held.catchUps} times over, so it was left alone. The finished merge is kept: try again.`)
              emit({ type: 'node.finished', at: this.now(), runId, nodeId: thisId, attempt, status: 'failed', costUsd: 0, tokens: 0, summary: '', error: `${base} ${BASE_MOVED}. Catching up with it.` })
              node = held.node
              continue
            }
          }
          await git.dropKeptMerge(a.projectPath, held.source)
          letOthersLand()
          emit({ type: 'node.finished', at: this.now(), runId, nodeId: node.id, attempt, status: 'passed', costUsd: 0, tokens: 0, summary: `${label}: ${base} is now at ${integ.sha.slice(0, 7)}.` })
          // The base really moved: that is progress, whatever came before.
          if (integ.sha !== integ.baseTip) main.idleRepairs = 0
          // A loop that comes round again (Autopilot) merges its next work from the start.
          integ = null
          node = outEdge(node, 'next')
          continue
        }

        return finish('failed', `The engine cannot run "${node.kind}" nodes.`)
      }

      finish('passed', 'Finished every step.')
    } catch (err) {
      finish('failed', `Engine error: ${(err as Error).message}`)
    } finally {
      letOthersLand()
      // Branches stay; only the scratch directories go.
      try {
        for (const wt of main.worktrees.values()) {
          try {
            // Only branches an agent made keep their work; scratch copies just go.
            if (!wt.detached) {
              // Half a merge is not work: its markers must never be committed.
              await git.dropUnfinishedMerge(wt.path)
              await git.commitAll(wt.path, 'agentship: work in progress at end of run').catch(() => false)
            }
          } finally {
            await git.removeWorktree(a.projectPath, wt)
          }
        }
      } finally {
        if (ending) announce(ending)
      }
    }
  }
}

/** Runs a gate's shell command, keeping only the tail of its output. */
function runCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal
): Promise<{ code: number; tail: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let buf = ''
    let timedOut = false
    const child = spawn(command, { cwd, shell: true, windowsHide: true, env: projectEnv(process.env, cwd), detached: process.platform !== 'win32' })
    const keep = (d: Buffer): void => {
      buf = (buf + d.toString()).slice(-12_000)
    }
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child.pid)
    }, timeoutMs)
    const onAbort = (): void => killTree(child.pid)
    signal.addEventListener('abort', onAbort, { once: true })
    const end = (code: number): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve({ code, tail: tail(buf.trim()), timedOut })
    }
    child.on('error', (e) => {
      buf += `\n${e.message}`
      end(127)
    })
    child.on('close', (code) => end(code ?? 1))
  })
}

export const worktreeRootFor = (userData: string): string => path.join(userData, 'worktrees')
