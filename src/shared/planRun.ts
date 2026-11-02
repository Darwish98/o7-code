// What an approved plan is doing: one record per task, and the rules that move
// them. Pure, so the scheduler in the main process only supplies events and
// side effects, and every rule here is directly testable.
import { analyzeGraph, type PlanTask } from './planGraph'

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
  /** A pull request is waiting on something only a person can do. */
  | 'attention'

export type LandVia = 'local' | 'pr'

export interface TaskRun {
  key: string
  id: string
  title: string
  status: TaskStatus
  runId?: string
  landRunId?: string
  branch?: string
  prUrl?: string
  prNumber?: number | null
  /** The commit whose merged result passed its tests. A pull request merges only at exactly this commit. */
  provenSha?: string
  /** GitHub's base branch when that proof started. Once it moves, the proof no longer says anything about the merge. */
  provenBase?: string
  /** Why it failed, is blocked, or what it waits for. */
  reason?: string
  /** What its builder said it did: the handoff to the tasks after it. */
  summary?: string
  /** The reviewer's verdict, until it has been posted on the pull request. */
  review?: string
  /** Built in the same session and branch as this task (the group's first): it follows that task's status. */
  groupOf?: string
  landAttempts: number
  costUsd: number
  tokens: number
}

export type PlanRunStatus = 'running' | 'blocked' | 'budget' | 'stopped' | 'interrupted' | 'finished'

export interface PlanRunState {
  projectId: string
  planFile: string
  base: string
  test: string
  landVia: LandVia
  parallel: number
  limitUsd: number
  /** What GitHub allows here, read once at the start. */
  mergeMethods?: ('merge' | 'squash' | 'rebase')[]
  startedAt: number
  status: PlanRunStatus
  /** In plan order. */
  tasks: TaskRun[]
  note?: string
}

export const spentOf = (r: PlanRunState): number => r.tasks.reduce((s, t) => s + t.costUsd, 0)
export const tokensOf = (r: PlanRunState): number => r.tasks.reduce((s, t) => s + t.tokens, 0)
export const landedOf = (r: PlanRunState): number => r.tasks.filter((t) => t.status === 'landed').length

/** Less than this left, and no new task is worth starting. */
export const MIN_START_USD = 0.05

const TROUBLE: ReadonlySet<TaskStatus> = new Set(['failed', 'blocked', 'attention'])

export function initialRun(tasks: readonly PlanTask[], o: Pick<PlanRunState, 'projectId' | 'planFile' | 'base' | 'test' | 'landVia' | 'parallel' | 'limitUsd'>, now: number): PlanRunState {
  return settle({ ...o, startedAt: now, status: 'running', tasks: tasks.map(fresh) }, tasks)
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
export const MAX_GROUP = 3

/** A task that is not following another in its group: it runs and lands on its own behalf. */
export const isLead = (t: TaskRun): boolean => !t.groupOf

/**
 * The tasks that can be built in one session with `startId`: a chain where each task needs only the one
 * before it, and nothing else waits on that one. Anything else would make other work wait for the whole
 * group. Returns ids in build order, starting with `startId`.
 */
export function chainFrom(run: PlanRunState, tasks: readonly PlanTask[], startId: string, max = MAX_GROUP): string[] {
  const statusOf = new Map(run.tasks.map((t) => [t.id, t.status]))
  const open = tasks.filter((t) => !t.done && statusOf.get(t.id) !== 'landed')
  const chain = [startId]
  while (chain.length < max) {
    const cur = chain[chain.length - 1]
    const dependents = open.filter((t) => (t.needs ?? []).includes(cur))
    if (dependents.length !== 1) break
    const next = dependents[0]
    if ((next.needs ?? []).length !== 1 || statusOf.get(next.id) !== 'waiting') break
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
    const trouble = lead.status === 'failed' || lead.status === 'attention'
    return {
      ...t,
      status: lead.status,
      branch: lead.branch,
      prUrl: lead.prUrl,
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
      if (dep.status === 'failed' || dep.status === 'attention') hit = dep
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

/** Tasks to start now: everything they depend on has landed, up to the parallel limit. */
export function readyToStart(run: PlanRunState, tasks: readonly PlanTask[]): TaskRun[] {
  if (run.status !== 'running' || analyzeGraph(tasks).cycle) return []
  const busy = run.tasks.filter((t) => t.status === 'running' && isLead(t)).length
  const room = Math.max(0, run.parallel - busy)
  if (!room) return []
  const byId = new Map(run.tasks.map((t) => [t.id, t]))
  const needsOf = new Map(tasks.map((t) => [t.id, t.needs ?? []]))
  return run.tasks
    .filter((t) => t.status === 'waiting' && (needsOf.get(t.id) ?? []).every((n) => !byId.has(n) || byId.get(n)!.status === 'landed'))
    .slice(0, room)
}

/** The next task in line to land. Only one at a time: each merges onto the result of the last. */
export function nextToLand(run: PlanRunState): TaskRun | null {
  const leads = run.tasks.filter(isLead)
  if (leads.some((t) => t.status === 'landing' && (t.landRunId || t.provenSha))) return null
  return leads.find((t) => t.status === 'landing') ?? null
}

/** Where the run as a whole stands, once its tasks have moved. */
export function overallStatus(run: PlanRunState): PlanRunStatus {
  if (run.status !== 'running' && run.status !== 'blocked') return run.status
  if (run.tasks.every((t) => t.status === 'landed')) return 'finished'
  if (run.limitUsd > 0 && spentOf(run) >= run.limitUsd - MIN_START_USD && !run.tasks.some((t) => t.status === 'running' || t.status === 'landing')) return 'budget'
  const moving = run.tasks.some((t) => t.status === 'running' || t.status === 'landing' || t.status === 'waiting')
  return moving ? 'running' : run.tasks.some((t) => TROUBLE.has(t.status)) ? 'blocked' : 'running'
}

/** A failed task gets another go, and whatever it was holding up waits again. */
export function retryTask(run: PlanRunState, tasks: readonly PlanTask[], key: string): PlanRunState {
  // Trying again on a grouped task tries its whole group.
  key = run.tasks.find((t) => t.key === key)?.groupOf ?? key
  const list = run.tasks.map((t) =>
    t.key === key && (t.status === 'failed' || t.status === 'attention')
      ? // A branch that passed its checks only needs landing again, not rebuilding.
        { ...t, status: t.branch ? ('landing' as const) : ('waiting' as const), reason: undefined, runId: t.branch ? t.runId : undefined, landRunId: undefined, prNumber: undefined, prUrl: undefined, provenSha: undefined, provenBase: undefined, landAttempts: 0 }
      : t
  )
  return settle({ ...run, status: 'running', note: undefined, tasks: list }, tasks)
}

/**
 * What a task is told about the work it builds on: one line per direct
 * dependency. Never a transcript; the code itself is on disk for it to read.
 */
export function handoffFor(run: PlanRunState, task: PlanTask): string {
  const lines = (task.needs ?? [])
    .map((n) => run.tasks.find((t) => t.id === n))
    .filter((t): t is TaskRun => Boolean(t))
    .map((t) => `- ${t.id}. ${t.title}${t.summary ? `: ${t.summary.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`)
  return lines.join('\n')
}

/** One line for the whole plan: the single status line on the map and the card. */
export function statusLine(run: PlanRunState): string {
  const total = run.tasks.length
  const landed = landedOf(run)
  const n = (s: TaskStatus): number => run.tasks.filter((t) => t.status === s).length
  switch (run.status) {
    case 'finished':
      return `All ${total} landed`
    case 'budget':
      return `${landed} of ${total} landed. Spending limit reached`
    case 'stopped':
      return `${landed} of ${total} landed. Stopped`
    case 'interrupted':
      return `${landed} of ${total} landed. Agent Ship closed while this ran`
    case 'blocked':
      return `${landed} of ${total} landed. ${n('failed') + n('attention')} need${n('failed') + n('attention') === 1 ? 's' : ''} you, ${n('blocked')} blocked`
    default:
      return `${landed} of ${total} landed, ${n('running')} building, ${n('landing')} landing`
  }
}
