// What an approved plan is doing: one record per task, and the rules that move
// them. Pure, so the scheduler in the main process only supplies events and
// side effects, and every rule here is directly testable.
import type { Guess } from './guesses'
import type { RunMode } from './mode'
import { analyzeGraph, sharesArea, type PlanTask } from './planGraph'
import { guessKind, guessSize, parseKind, parseSize, type Effort, type ModelTier, type Quality, type TaskKind, type TaskSize } from '../models/router'
import { usageLimitReset } from '../models/usageLimit'
import { MONEY, PARALLEL, QA } from '../../../config/limits'

export type TaskStatus =
  /** Its dependencies have not all landed yet. */
  | 'waiting'
  /** An agent is building it. */
  | 'running'
  /** Built and checked; being merged, or in line to be. */
  | 'landing'
  | 'landed'
  /** Its run stopped without a result, or it could not land. */
  | 'failed'
  /** Something it depends on failed, so it cannot start. */
  | 'blocked'

/** What starting a plan's build needs. Only the first four come from the person; the rest is worked out when left out. */
export interface StartPlanRun {
  projectId: string
  limitUsd: number
  quality?: Quality
  mode?: RunMode
  base?: string
  test?: string
  parallel?: number
  afterBuild?: AfterBuild
  checkGoals?: boolean
}

export interface TaskRun {
  key: string
  id: string
  title: string
  status: TaskStatus
  runId?: string
  landRunId?: string
  branch?: string
  /** Why it failed, is blocked, or what it waits for. */
  reason?: string
  /** What its builder said it did: the handoff to the tasks after it. */
  summary?: string
  /** Decisions the builder made that the plan did not cover, for the person to keep or change. Never block. */
  guesses?: Guess[]
  /** The reviewer's verdict, until it has been posted on the pull request. */
  review?: string
  /** Built in the same session and branch as this task (the group's first): it follows that task's status. */
  groupOf?: string
  /** Its kind, as the router read it when it started. */
  kind?: TaskKind
  /** What its builder ran on last, as the person sees it: "Opus · high". */
  model?: string
  /** Build runs started for it. A task tried again starts where the last try ended up. */
  tries?: number
  /** It stopped because it ran out of its share of the limit, not because the work was wrong: Continue tries it again. */
  outOfMoney?: boolean
  /** Times its build ran out of time and was carried on where it stopped. */
  timeouts?: number
  /** Hands-on: built and reviewed, waiting for the person to land it. */
  waitsForYou?: boolean
  /** Hands-on: the person said to land it. */
  landOk?: boolean
  /** Its merge or build ran into the plan's limit this many times and was carried on by itself. */
  topUps?: number
  landAttempts: number
  costUsd: number
  tokens: number
}

export type PlanRunStatus = 'running' | 'blocked' | 'budget' | 'stopped' | 'interrupted' | 'finished'

/** A model and effort, as the router chooses them. */
export interface ModelPick {
  model: ModelTier
  effort: Effort
}

/** One look at the finished product: is it something people would love, and if not, what to do next. */
export interface QaScores {
  works: number
  looks: number
  feels: number
}

/** A fix a look at the product suggests: becomes a plan task once added. */
export interface SuggestedFix {
  title: string
  detail: string
  doneWhen: string
  inApp: string
  kind: string
  size: string
  /** The goal it fixes (M1 …, D1 …), so it joins that goal's row. */
  goal?: string
}

/** A goal checked against the person's own words by whatever tried the result out. */
export interface GoalCheck {
  verdict: 'pass' | 'fail' | 'unsure'
  /** One plain sentence: what it saw. */
  saw: string
}

/** What one look at the app came back with. */
export interface LookResult {
  runId: string
  at: number
  total: number
  pass: number
  fail: number
}

/** How a look's checks came out, counted. */
export function tally(checks: Readonly<Record<string, GoalCheck>>, goals: readonly string[] = Object.keys(checks)): { total: number; pass: number; fail: number } {
  const seen = goals.filter((g) => checks[g])
  return { total: seen.length, pass: seen.filter((g) => checks[g].verdict === 'pass').length, fail: seen.filter((g) => checks[g].verdict === 'fail').length }
}

export interface QaState {
  /** Rounds started so far. */
  round: number
  /** Looks this run may take: set by its quality and what the person chose to happen after building. */
  maxRounds: number
  runId?: string
  /** `review`: the look suggested fixes, and they wait for the person to pick (Suggest). */
  status: 'idle' | 'running' | 'review' | 'done' | 'failed'
  verdict?: 'ship' | 'polish'
  scores?: QaScores
  summary?: string
  /** What the last look suggested, while it waits for the person. */
  suggested?: SuggestedFix[]
  /** Each goal, checked against the person's own words, by the latest look that checked it. */
  checks?: Record<string, GoalCheck>
  /** The tasks that had landed when each goal was last checked: one landing after that, and the check is old. */
  checkedLanded?: Record<string, string[]>
  /** Each finished look at the app, newest last: how many of the goals it checked passed. */
  looks?: LookResult[]
  spentUsd: number
  tokens: number
}

/**
 * What happens once every task has landed:
 * - `off`: nothing; the plan is done.
 * - `suggest`: an agent tries the result out, scores it and suggests fixes. Nothing joins the plan until the person picks.
 * - `auto`: the same, and its fixes join the plan and are built straight away, for the rounds the quality allows.
 */
export type AfterBuild = 'off' | 'suggest' | 'auto'

/** The choice for a new plan: Fast skips trying it out, the others suggest and let the person pick. */
export const defaultAfterBuild = (quality: Quality | undefined): AfterBuild => (quality === 'fast' ? 'off' : 'suggest')

export const parseAfterBuild = (v: unknown, quality?: Quality): AfterBuild =>
  v === 'off' || v === 'suggest' || v === 'auto' ? v : defaultAfterBuild(quality)

/** Runs from before the choice existed fixed things by themselves. */
export const afterBuildOf = (run: Pick<PlanRunState, 'afterBuild'>): AfterBuild => run.afterBuild ?? 'auto'

/** How many look-and-polish rounds each quality spends on, once every task has landed. */
export const QA_ROUNDS: Readonly<Record<Quality, number>> = QA.rounds

/**
 * Looks at the result a run may take. Suggest at least one (each later look follows fixes the person picked).
 * Auto at least two: its last look only scores, so one would fix nothing.
 */
export function lookRounds(quality: Quality, mode: AfterBuild): number {
  if (mode === 'off') return 0
  return Math.max(mode === 'suggest' ? 1 : 2, QA_ROUNDS[quality])
}
/** Polish tasks one round may add. */
export const QA_MAX_TASKS = QA.maxTasks
/** Less than this left, and a look at the product is not worth starting. */
export const QA_MIN_USD = MONEY.minLookUsd
/** Every score at least this, and the product is ready to ship. */
export const SHIP_SCORE = QA.shipScore

/** Something one builder's work told the others while they were building. */
export interface CrewNote {
  at: number
  /** `overlap`: two are changing the same file. `landed`: a task's work is in the base now. `said`: a builder told the others something.
   *  `guided`: the orchestrator decided who should know, and what to tell them. */
  kind: 'overlap' | 'landed' | 'said' | 'guided'
  /** The task it is about, and the ones that were told. */
  from: string
  to: string[]
  text: string
}

export interface PlanRunState {
  /** The latest things running agents told each other, newest last. */
  crew?: CrewNote[]
  projectId: string
  planFile: string
  base: string
  test: string
  parallel: number
  limitUsd: number
  startedAt: number
  status: PlanRunStatus
  /** In plan order. */
  tasks: TaskRun[]
  note?: string
  /** What the person chose to spend for. Absent in runs from before it existed: balanced. */
  quality?: Quality
  /** Per kind of task, the least this project has needed to pass. Later tasks of that kind start there. */
  floors?: Partial<Record<TaskKind, ModelPick>>
  /** What happens once every task has landed. Absent in runs from before it existed: auto. */
  afterBuild?: AfterBuild
  /** Looking at the finished product, and polishing it. */
  qa?: QaState
  /** A task is ready, but what is left of the limit is too little to start it. */
  needsMoney?: boolean
  /** Check each goal as soon as its own tasks have landed, not only once everything has. Off unless chosen: each check costs a look. */
  checkGoals?: boolean
  /** The look checking one goal, while it runs. `also`: the other goals checked with it. `manual`: the person asked for it. */
  goalLook?: { goal: string; runId: string; also?: string[]; manual?: boolean }
  /** How much the person hands over. Absent in runs from before it existed. */
  mode?: RunMode
  /** Hands-off: per goal, the fixes failed checks have added so far. */
  fixTries?: Record<string, number>
  /** What answering builders' guesses from the person's picks, and the orchestrator, have cost. */
  answers?: { spentUsd: number; tokens: number }
  /** Per goal, the landed tasks a one-goal look last started from: it is not looked at again until another lands. */
  goalLooked?: Record<string, string>
}

/** Puts a look's goal checks on the run: each goal it checked replaces that goal's last check. With its run, the look's count is kept too. */
export function recordChecks(qa: QaState, checks: Readonly<Record<string, GoalCheck>>, landed: readonly string[], runId?: string, at = Date.now()): QaState {
  const ids = Object.keys(checks)
  if (!ids.length) return qa
  const checkedLanded = { ...(qa.checkedLanded ?? {}) }
  for (const id of ids) checkedLanded[id] = [...landed]
  const looks = runId ? [...(qa.looks ?? []).filter((l) => l.runId !== runId), { runId, at, ...tally(checks) }].slice(-20) : qa.looks
  return { ...qa, checks: { ...(qa.checks ?? {}), ...checks }, checkedLanded, ...(looks ? { looks } : {}) }
}

export const spentOf = (r: PlanRunState): number => r.tasks.reduce((s, t) => s + t.costUsd, 0) + (r.qa?.spentUsd ?? 0) + (r.answers?.spentUsd ?? 0)
export const tokensOf = (r: PlanRunState): number => r.tasks.reduce((s, t) => s + t.tokens, 0) + (r.qa?.tokens ?? 0) + (r.answers?.tokens ?? 0)
export const landedOf = (r: PlanRunState): number => r.tasks.filter((t) => t.status === 'landed').length

/** Less than this left, and no new task is worth starting. */
export const MIN_START_USD = MONEY.minStartUsd

const TROUBLE: ReadonlySet<TaskStatus> = new Set(['failed', 'blocked'])

/** A task's kind: what its `Kind:` line says, or a guess from its words. */
export const kindOf = (t: PlanTask): TaskKind => parseKind(t.kind) ?? guessKind(`${t.title}. ${t.detail} ${t.doneWhen}`)
/** A task's size: what its `Size:` line says, or a guess from how much it asks for. */
export const sizeOf = (t: PlanTask): TaskSize => parseSize(t.size) ?? guessSize(`${t.title}. ${t.detail} ${t.doneWhen} ${t.inApp}`)

export function initialRun(tasks: readonly PlanTask[], o: Pick<PlanRunState, 'projectId' | 'planFile' | 'base' | 'test' | 'parallel' | 'limitUsd' | 'quality' | 'afterBuild' | 'checkGoals' | 'mode'>, now: number): PlanRunState {
  const quality = o.quality ?? 'balanced'
  const qa: QaState = { round: 0, maxRounds: o.afterBuild ? lookRounds(quality, o.afterBuild) : QA_ROUNDS[quality], status: 'idle', spentUsd: 0, tokens: 0 }
  return settle({ ...o, startedAt: now, status: 'running', tasks: tasks.map(fresh), qa }, tasks)
}

/**
 * Every task has landed: is another look at the product, and a round of polish, worth starting?
 * Not when the last look said ship, the rounds are used up, or too little of the limit is left.
 */
export function wantsQa(run: PlanRunState): boolean {
  const qa = run.qa
  if (!qa || qa.status === 'running' || qa.status === 'review' || qa.round >= qa.maxRounds || qa.verdict === 'ship') return false
  if (!run.tasks.length || !run.tasks.every((t) => t.status === 'landed')) return false
  return run.limitUsd <= 0 || run.limitUsd - spentOf(run) >= QA_MIN_USD
}

/** The suggested fixes the person picked, by their place in the list; anything else is ignored. */
export function pickFixes(suggested: readonly SuggestedFix[] | undefined, picks: readonly unknown[]): SuggestedFix[] {
  const want = new Set(picks.filter((i): i is number => Number.isInteger(i)))
  return (suggested ?? []).filter((_, i) => want.has(i))
}

/** "ship" only with every score at the bar: the judge's own verdict is not enough on its own. */
export function qaVerdict(scores: QaScores, said: 'ship' | 'polish', tasks: number): 'ship' | 'polish' {
  // Nothing left to do is a ship, whatever the scores: another round would have no tasks.
  if (tasks === 0) return 'ship'
  const atBar = scores.works >= SHIP_SCORE && scores.looks >= SHIP_SCORE && scores.feels >= SHIP_SCORE
  return said === 'ship' && atBar ? 'ship' : 'polish'
}

const fresh = (t: PlanTask): TaskRun => ({
  key: t.key,
  id: t.id,
  title: t.title,
  status: t.done ? 'landed' : 'waiting',
  landAttempts: 0,
  costUsd: 0,
  tokens: 0
})

/**
 * Brings the run in line with an edited plan, without ever duplicating a task: an
 * item is matched by its title, then by its number, so renaming or renumbering
 * one keeps its record. An item removed from the plan goes unless it has started.
 */
export function syncPlan(run: PlanRunState, tasks: readonly PlanTask[]): PlanRunState {
  const claimed = new Set<TaskRun>()
  const find = (t: PlanTask): TaskRun | undefined => {
    const hit = run.tasks.find((x) => !claimed.has(x) && x.key === t.key) ?? run.tasks.find((x) => !claimed.has(x) && x.id === t.id && !tasks.some((o) => o.key === x.key))
    if (hit) claimed.add(hit)
    return hit
  }
  const renamed = new Map<string, string>()
  const matched = tasks.map((t) => {
    const was = find(t)
    if (!was) return fresh(t)
    renamed.set(was.key, t.key)
    // A box ticked by hand counts as landed; a run in progress keeps going regardless.
    const status: TaskStatus = t.done && was.status === 'waiting' ? 'landed' : was.status
    return { ...was, key: t.key, id: t.id, title: t.title, status }
  })
  const started = run.tasks.filter((x) => !claimed.has(x) && (x.status === 'running' || x.status === 'landing'))
  // A group stays together when its first task is renamed.
  const list = [...matched, ...started].map((x) => (x.groupOf && renamed.has(x.groupOf) ? { ...x, groupOf: renamed.get(x.groupOf) } : x))
  return settle({ ...run, tasks: list }, tasks)
}

/** The most tasks built in one session. One experiment found resetting every three tasks cheapest. */
export const MAX_GROUP = PARALLEL.tasksPerSession

/** While a task is in one of these, the part of the app it changes is its own. */
const HOLDS_AREA: ReadonlySet<TaskStatus> = new Set(['running', 'landing'])

/** A task that is not following another in its group: it runs and lands on its own behalf. */
export const isLead = (t: TaskRun): boolean => !t.groupOf

/**
 * The tasks that can be built in one session with `startId`: each needs only the one before it, or changes the
 * same part of the app and would have waited its turn anyway. Nothing outside may wait on the ones before the last:
 * it would wait for the whole group. `apart` are tasks about to start on their own, whose parts of the app are
 * theirs. Returns ids in build order, starting with `startId`.
 */
export function chainFrom(run: PlanRunState, tasks: readonly PlanTask[], startId: string, max = MAX_GROUP, apart: readonly string[] = []): string[] {
  const statusOf = new Map(run.tasks.map((t) => [t.id, t.status]))
  const open = tasks.filter((t) => !t.done && statusOf.get(t.id) !== 'landed')
  const others = tasks.filter((t) => t.id !== startId && (apart.includes(t.id) || HOLDS_AREA.has(statusOf.get(t.id) ?? 'waiting')))
  const free = (t: PlanTask): boolean => statusOf.get(t.id) === 'waiting' && !apart.includes(t.id) && !others.some((o) => sharesArea(o, t))
  const chain = [startId]
  while (chain.length < max) {
    const cur = chain[chain.length - 1]
    const dependents = open.filter((t) => !chain.includes(t.id) && (t.needs ?? []).some((n) => chain.includes(n)))
    const next =
      dependents.length === 1
        ? dependents.find((t) => t.needs!.length === 1 && t.needs![0] === cur && free(t))
        : dependents.length === 0
          ? open.find((t) => !chain.includes(t.id) && free(t) && chain.some((id) => sharesArea(tasks.find((x) => x.id === id)!, t)) && (t.needs ?? []).every((n) => !statusOf.has(n) || statusOf.get(n) === 'landed'))
          : undefined
    if (!next) break
    chain.push(next.id)
  }
  return chain
}

/** A grouped task follows the first of its group: built, landed or failed together. */
export function followGroups(list: readonly TaskRun[]): TaskRun[] {
  const byKey = new Map(list.map((t) => [t.key, t]))
  return list.map((t) => {
    if (!t.groupOf) return t
    const lead = byKey.get(t.groupOf)
    // The group's first is being built again from scratch: this one waits its own turn.
    if (!lead || lead.status === 'waiting' || lead.status === 'blocked') return { ...t, groupOf: undefined, status: 'waiting', reason: undefined }
    const trouble = lead.status === 'failed'
    return {
      ...t,
      status: lead.status,
      branch: lead.branch,
      summary: lead.summary,
      reason: lead.status === 'landed' ? undefined : `Built together with ${lead.id}. ${lead.title}${trouble && lead.reason ? `: ${lead.reason}` : ''}`
    }
  })
}

/** Recomputes who is blocked, and why, from the dependency graph. */
export function settle(run: PlanRunState, tasks: readonly PlanTask[]): PlanRunState {
  run = { ...run, tasks: followGroups(run.tasks) }
  const byId = new Map(run.tasks.map((t) => [t.id, t]))
  const needsOf = new Map(tasks.map((t) => [t.id, t.needs ?? []]))
  const memo = new Map<string, TaskRun | null>()
  // The first task in trouble anywhere upstream of this one. A cycle has no answer here: the map refuses to start one.
  const culprit = (id: string, seen: ReadonlySet<string>): TaskRun | null => {
    if (memo.has(id)) return memo.get(id) ?? null
    let hit: TaskRun | null = null
    for (const n of needsOf.get(id) ?? []) {
      const dep = byId.get(n)
      if (!dep || seen.has(n)) continue
      if (dep.status === 'failed') hit = dep
      else hit = culprit(n, new Set(seen).add(n))
      if (hit) break
    }
    memo.set(id, hit)
    return hit
  }
  const next = run.tasks.map((t) => {
    if (t.status !== 'waiting' && t.status !== 'blocked') return t
    const bad = culprit(t.id, new Set([t.id]))
    if (bad) return { ...t, status: 'blocked' as const, reason: `Blocked by ${bad.id}. ${bad.title}` }
    const open = (needsOf.get(t.id) ?? []).map((n) => byId.get(n)).filter((d): d is TaskRun => Boolean(d) && d!.status !== 'landed')
    return { ...t, status: 'waiting' as const, reason: open.length ? `Waiting for ${open.map((d) => d.id).join(', ')}` : undefined }
  })
  return { ...run, tasks: next }
}

/** Tasks to start now: everything they depend on has landed and nobody is changing their part of the app, up to the parallel limit. */
export function readyToStart(run: PlanRunState, tasks: readonly PlanTask[]): TaskRun[] {
  if (run.status !== 'running' || analyzeGraph(tasks).cycle) return []
  const busy = run.tasks.filter((t) => t.status === 'running' && isLead(t)).length
  const room = Math.max(0, run.parallel - busy)
  const kinds = new Map(tasks.map((t) => [t.id, kindOf(t)]))
  // The first usable version is built alone: everything after it builds on what it decides.
  if (run.tasks.some((t) => t.status === 'running' && isLead(t) && kinds.get(t.id) === 'slice')) return []
  if (!room) return []
  const byId = new Map(run.tasks.map((t) => [t.id, t]))
  const needsOf = new Map(tasks.map((t) => [t.id, t.needs ?? []]))
  const ready = run.tasks.filter((t) => t.status === 'waiting' && (needsOf.get(t.id) ?? []).every((n) => !byId.has(n) || byId.get(n)!.status === 'landed'))
  const slice = ready.find((t) => kinds.get(t.id) === 'slice')
  if (slice) return busy ? [] : [slice]
  const planOf = new Map(tasks.map((t) => [t.id, t]))
  const held = run.tasks.filter((t) => HOLDS_AREA.has(t.status)).flatMap((t) => planOf.get(t.id) ?? [])
  const start: TaskRun[] = []
  for (const t of ready) {
    const plan = planOf.get(t.id)
    if (start.length >= room || !plan || held.some((h) => sharesArea(h, plan))) continue
    start.push(t)
    held.push(plan)
  }
  return start
}

/** The next task in line to land. Only one at a time: each merges onto the result of the last. */
export function nextToLand(run: PlanRunState): TaskRun | null {
  const leads = run.tasks.filter(isLead)
  if (leads.some((t) => t.status === 'landing' && t.landRunId)) return null
  return leads.find((t) => t.status === 'landing') ?? null
}

/** Where the run as a whole stands, once its tasks have moved. */
export function overallStatus(run: PlanRunState): PlanRunStatus {
  if (run.status !== 'running' && run.status !== 'blocked') return run.status
  if (run.tasks.every((t) => t.status === 'landed')) return run.qa?.status === 'running' || wantsQa(run) || run.goalLook ? 'running' : 'finished'
  const inFlight = run.tasks.some((t) => t.status === 'running' || t.status === 'landing')
  if (run.limitUsd > 0 && !inFlight && (run.needsMoney || spentOf(run) >= run.limitUsd - MIN_START_USD || run.tasks.some((t) => t.outOfMoney && t.status === 'failed'))) return 'budget'
  const moving = run.tasks.some((t) => t.status === 'running' || t.status === 'landing' || t.status === 'waiting')
  return moving ? 'running' : run.tasks.some((t) => TROUBLE.has(t.status)) ? 'blocked' : 'running'
}

/** A failed task gets another go, and whatever it was holding up waits again. */
export function retryTask(run: PlanRunState, tasks: readonly PlanTask[], key: string): PlanRunState {
  // Trying again on a grouped task tries its whole group.
  key = run.tasks.find((t) => t.key === key)?.groupOf ?? key
  const list = run.tasks.map((t) =>
    t.key === key && t.status === 'failed'
      ? // A branch that passed its checks only needs landing again, not rebuilding.
        { ...t, status: t.branch ? ('landing' as const) : ('waiting' as const), reason: undefined, outOfMoney: undefined, runId: t.branch ? t.runId : undefined, landRunId: undefined, landAttempts: 0, topUps: 0 }
      : t
  )
  return settle({ ...run, status: 'running', note: undefined, tasks: list }, tasks)
}

/**
 * What a task is told about the work it builds on: one line per direct
 * dependency. Never a transcript; the code itself is on disk for it to read.
 */
export function handoffFor(run: PlanRunState, task: PlanTask): string {
  const needs = new Set(task.needs ?? [])
  const landed = run.tasks.filter((t) => t.status === 'landed' && t.id !== task.id)
  // What it builds on first, then the rest of what exists, most recent last; capped so the prompt stays small.
  const order = [...landed.filter((t) => needs.has(t.id)), ...landed.filter((t) => !needs.has(t.id)).slice(-12)]
  const line = (t: TaskRun): string => `- ${t.id}. ${t.title}${t.summary ? `: ${t.summary.replace(/\s+/g, ' ').slice(0, needs.has(t.id) ? 900 : 400)}` : ''}`
  const pending = [...needs].map((n) => run.tasks.find((t) => t.id === n)).filter((t): t is TaskRun => Boolean(t) && t!.status !== 'landed')
  return [...order.map(line), ...pending.map(line)].join('\n')
}

/** One line for the whole plan: the single status line on the map and the card. */
export function statusLine(run: PlanRunState): string {
  const total = run.tasks.length
  const landed = landedOf(run)
  const n = (s: TaskStatus): number => run.tasks.filter((t) => t.status === s).length
  const rated = run.qa?.scores ? `. Rated works ${run.qa.scores.works}, looks ${run.qa.scores.looks}, feels ${run.qa.scores.feels} of 10` : ''
  if (run.status === 'running' && run.qa?.status === 'running') return `All ${total} shipped. Trying the result out (look ${run.qa.round} of ${run.qa.maxRounds})${rated}`
  if (run.qa?.status === 'review' && run.qa.suggested?.length) {
    const n = run.qa.suggested.length
    return `All ${total} shipped${rated}. ${n} fix${n === 1 ? '' : 'es'} suggested: pick which to build`
  }
  switch (run.status) {
    case 'finished':
      return `All ${total} shipped${rated}`
    case 'budget':
      return `${landed} of ${total} shipped. The work limit is used up: raise it to continue`
    case 'stopped':
      return `${landed} of ${total} shipped. Stopped`
    case 'interrupted':
      return `${landed} of ${total} shipped. Agent Ship closed while this ran`
    case 'blocked':
      return `${landed} of ${total} shipped. ${n('failed')} need${n('failed') === 1 ? 's' : ''} you, ${n('blocked')} blocked`
    default: {
      // Hands-on: built and reviewed, waiting for the person to land it.
      const yours = run.tasks.filter((t) => t.status === 'landing' && t.waitsForYou).length
      if (run.goalLook && !run.tasks.some((t) => t.status === 'running' || t.status === 'landing')) return `${landed} of ${total} shipped. Checking the goals in the app`
      const parts = [[n('running'), 'building'], [n('landing') - yours, 'shipping'], [yours, 'for you to land']] as const
      return [`${landed} of ${total} shipped`, ...parts.filter(([count]) => count).map(([count, what]) => `${count} ${what}`)].join(', ')
    }
  }
}

const SIZE_ORDER: readonly TaskSize[] = ['S', 'M', 'L']

/**
 * How big a group built in one session counts as, for how hard its agent thinks: as big as its
 * biggest task. Tasks done one after another in one session do not each need more thought because
 * they share it; calling every group "large" sent small polish to the most expensive setting.
 * Three small ones together are a medium piece of work.
 */
export function groupSize(sizes: readonly TaskSize[]): TaskSize {
  const top = sizes.reduce<TaskSize>((a, b) => (SIZE_ORDER.indexOf(b) > SIZE_ORDER.indexOf(a) ? b : a), 'S')
  return top === 'S' && sizes.length >= 3 ? 'M' : top
}

/**
 * What a task added after trying the result out may call itself. A polish round fixes and refines
 * what exists: it is never the first usable version or a foundation, and never a large task (one
 * that big should have been two).
 */
export function polishLabel(kind: string | undefined, size: string | undefined): { kind: TaskKind; size: TaskSize } {
  const k = parseKind(kind) ?? 'polish'
  const s = parseSize(size) ?? 'S'
  return { kind: k === 'slice' || k === 'core' ? 'feature' : k, size: s === 'L' ? 'M' : s }
}

/** A task that failed only because Claude's usage limit was reached: nothing was wrong with the work. */
export const hitUsageLimit = (t: TaskRun): boolean => t.status === 'failed' && usageLimitReset(t.reason ?? '') !== null

/**
 * Whether Continue would pick the plan up: it was stopped, the app closed under it, it is at its
 * work limit, or tasks stopped on the usage limit. Ones that failed for real still need a person.
 */
export function canContinue(run: PlanRunState | null | undefined): boolean {
  if (!run) return false
  return run.status === 'stopped' || run.status === 'interrupted' || run.status === 'budget' || (run.status === 'blocked' && run.tasks.some(hitUsageLimit))
}
