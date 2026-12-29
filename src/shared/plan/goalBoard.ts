// The goal board's brain. Pure: the person's goals, the plan and what the board
// already knows in, rows out. Each goal is a row; its own tasks sit in the stage
// they have reached; the last column says whether the goal is proven.
//
// The plan decides which row a task is in (see goals.ts): after the foundation,
// every task covers one goal. Work outside the plan, and tasks for a goal that is
// not listed, are "other work", so nothing on the board silently disappears.
import type { WorkItem } from '../board'
import { goalName, goalOf, type Goal, type GoalSlot } from './goals'
import { parsePlan, type PlanTask } from './planGraph'
import type { GoalCheck, PlanRunState, TaskRun } from './planRun'

export type GoalStage = 'planned' | 'building' | 'ready' | 'landed'
export const GOAL_STAGES: readonly GoalStage[] = ['planned', 'building', 'ready', 'landed']

export interface GoalChip {
  key: string
  /** The plan item's number, when it is one. */
  taskId?: string
  title: string
  stage: GoalStage
  /** Waiting on a person, or failed. */
  needsYou: boolean
  /** Why it waits or failed. */
  reason?: string
  /** The board's card for it, when there is one: opening the chip opens that card. */
  item?: WorkItem
  /** Stands for the foundation in a goal's row that has no task of its own. */
  via?: boolean
}

export type { GoalCheck }

/**
 * - `proven`: a check of the person's words passed.
 * - `failed`: it did not, and `saw` says why.
 * - `stale`: checked, but a task for it landed since.
 * - `unchecked`: built, not checked yet (or the check was unsure).
 * - `judge`: built taste, which only the person can judge.
 * - `tests`: the foundation, landed, so its tests passed.
 * - `none`: nothing to prove yet.
 */
export type GoalProof = 'proven' | 'failed' | 'stale' | 'unchecked' | 'judge' | 'tests' | 'checking' | 'none'

/** The one fact the row leads with. `uncovered`: nothing in the plan delivers it. */
export type GoalState = 'needs' | 'building' | 'built' | 'planned' | 'uncovered'

export interface GoalRow {
  slot: GoalSlot
  goal?: Goal
  title: string
  chips: GoalChip[]
  state: GoalState
  proof: GoalProof
  saw?: string
  /** Decisions a builder made that the plan did not cover, still open. */
  guesses: number
  /** It has tasks of its own, so dragging it moves them in the plan. */
  movable: boolean
  /** Only the foundation builds it: the board folds it under the foundation's row. */
  underFoundation?: boolean
}

/** Only the person can move it on: built taste to judge, or a check that failed with no fix on its way. */
export const isYourCall = (r: GoalRow): boolean => r.proof === 'judge' || (r.proof === 'failed' && !r.chips.some((c) => !c.via && c.stage !== 'landed'))

export interface GoalBoardModel {
  rows: GoalRow[]
  /** Goals still wanted (not dropped). */
  goals: number
  built: number
  proven: number
  needs: number
  building: number
  dropped: Goal[]
}

export interface GoalBoardInput {
  goals: readonly Goal[]
  tasks: readonly PlanTask[]
  run?: PlanRunState | null
  /** The board's cards for this project. */
  items: readonly WorkItem[]
  checks?: Readonly<Record<string, GoalCheck>>
  /** Per goal, the tasks that had landed when it was checked. */
  checkedLanded?: Readonly<Record<string, readonly string[]>>
  /** Taste goals the person looked at and kept (besides those marked kept in the plan documents). */
  judged?: ReadonlySet<string>
  guesses?: Readonly<Record<string, number>>
}

const STAGE_ORDER: Record<GoalStage, number> = { planned: 0, building: 1, ready: 2, landed: 3 }

/** The board's card for a plan task: its own planned card, its build run, its landing, or its branch. */
export function itemFor(t: TaskRun, items: readonly WorkItem[]): WorkItem | undefined {
  return (
    items.find((i) => i.planTask?.key === t.key) ??
    (t.runId ? items.find((i) => i.run?.runId === t.runId) : undefined) ??
    (t.landRunId ? items.find((i) => i.landRun?.runId === t.landRunId || i.run?.runId === t.landRunId) : undefined) ??
    (t.branch ? items.find((i) => i.branch?.branch === t.branch) : undefined)
  )
}

function taskChip(t: PlanTask, tr: TaskRun | undefined, item: WorkItem | undefined): GoalChip {
  const status = tr?.status
  let stage: GoalStage = 'planned'
  if (t.done || status === 'landed') stage = 'landed'
  else if (status === 'landing' || item?.lane === 'ready') stage = 'ready'
  else if (status === 'running' || item?.lane === 'running') stage = 'building'
  // Hands-on: built and reviewed, waiting for the person to land it.
  const needsYou = stage !== 'landed' && (item?.lane === 'needs' || status === 'failed' || Boolean(tr?.waitsForYou))
  const reason = needsYou ? (item?.reasons[0] ?? tr?.reason) : status === 'blocked' ? tr?.reason : undefined
  return { key: `task:${t.key}`, taskId: t.id, title: t.title, stage, needsYou, ...(reason ? { reason } : {}), ...(item ? { item } : {}) }
}

/** Work that is not a plan task, placed by its lane. */
function itemChip(item: WorkItem): GoalChip {
  const stage: GoalStage =
    item.lane === 'done' ? 'landed' : item.lane === 'ready' ? 'ready' : item.lane === 'running' ? 'building' : item.lane === 'needs' ? (item.branch ? 'ready' : 'building') : 'planned'
  const needsYou = item.lane === 'needs'
  return { key: item.id, title: item.title, stage, needsYou, ...(needsYou && item.reasons[0] ? { reason: item.reasons[0] } : {}), item }
}

function stateOf(chips: readonly GoalChip[], foundation: readonly GoalChip[] | null): GoalState {
  const own = chips.filter((c) => !c.via)
  const all = [...own, ...(foundation ?? [])]
  if (!all.length) return 'uncovered'
  if (own.some((c) => c.needsYou)) return 'needs'
  if (all.every((c) => c.stage === 'landed')) return 'built'
  if (all.some((c) => c.stage !== 'planned')) return 'building'
  return 'planned'
}

export function deriveGoalBoard(input: GoalBoardInput): GoalBoardModel {
  const runTasks = input.run?.tasks ?? []
  const runOf = (t: PlanTask): TaskRun | undefined => runTasks.find((x) => x.key === t.key) ?? runTasks.find((x) => x.id === t.id)
  const wanted = input.goals.filter((g) => !g.dropped)
  const ids = new Set(wanted.map((g) => g.id))
  const used = new Set<string>()

  const bySlot = new Map<GoalSlot, { chip: GoalChip; index: number }[]>()
  input.tasks.forEach((t, index) => {
    const tr = runOf(t)
    const item = tr ? itemFor(tr, input.items) : undefined
    if (item) used.add(item.id)
    let slot = goalOf(t)
    // A goal that is not listed (or was dropped) has no row: its tasks are other work.
    if (slot !== 'foundation' && slot !== 'other' && !ids.has(slot)) slot = 'other'
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), { chip: taskChip(t, tr, item), index }])
  })
  // A look at the app (checking goals, trying the result out) is not work of its own: the rows it checks say so.
  for (const item of input.items) if (!used.has(item.id) && !item.look) bySlot.set('other', [...(bySlot.get('other') ?? []), { chip: itemChip(item), index: Infinity }])

  const foundation = (bySlot.get('foundation') ?? []).map((x) => x.chip)
  const foundationCovers = new Set(input.tasks.filter((t) => goalOf(t) === 'foundation').flatMap((t) => t.covers ?? []))
  const foundationLanded = foundation.length > 0 && foundation.every((c) => c.stage === 'landed')

  const rows: GoalRow[] = []
  if (foundation.length) {
    rows.push({ slot: 'foundation', title: 'First version', chips: foundation, state: stateOf(foundation, null), proof: foundationLanded ? 'tests' : 'none', guesses: input.guesses?.foundation ?? 0, movable: false })
  }

  const goalRows = wanted.map((goal, order) => {
    const own = bySlot.get(goal.id) ?? []
    const via = foundationCovers.has(goal.id)
    const chips = own.map((x) => x.chip)
    if (!chips.length && via) {
      const least = foundation.reduce((m, c) => (STAGE_ORDER[c.stage] < STAGE_ORDER[m] ? c.stage : m), 'landed' as GoalStage)
      chips.push({ key: `via:${goal.id}`, title: 'In the first version', stage: least, needsYou: false, via: true })
    }
    const state = stateOf(chips, via ? foundation : null)
    const check = input.checks?.[goal.id]
    // A task of this goal that landed after the check makes the check old news; so does a pass with a change still
    // to build (a guess changed, a fix added), since what passed is about to change.
    const seen = new Set(input.checkedLanded?.[goal.id] ?? [])
    const stale =
      Boolean(check) && (own.some((x) => x.chip.stage === 'landed' && !seen.has(x.chip.key.replace(/^task:/, ''))) || (check?.verdict === 'pass' && own.some((x) => x.chip.stage !== 'landed')))
    let proof: GoalProof = 'none'
    let saw: string | undefined
    const beingChecked = Boolean(input.run?.goalLook && (input.run.goalLook.goal === goal.id || input.run.goalLook.also?.includes(goal.id)))
    if (beingChecked && !goal.taste) {
      proof = 'checking'
      if (check?.saw) saw = check.saw
    } else if (state === 'built' || check) {
      if (goal.taste) proof = goal.kept || input.judged?.has(goal.id) ? 'proven' : 'judge'
      // The person looked at it in the app and kept it as it is, whatever a check said.
      else if (goal.kept) proof = 'proven'
      else if (stale) proof = 'stale'
      else if (check?.verdict === 'pass') proof = 'proven'
      else if (check?.verdict === 'fail') proof = 'failed'
      else proof = state === 'built' ? 'unchecked' : 'none'
      if (check?.saw) saw = check.saw
    }
    const row: GoalRow = {
      slot: goal.id,
      goal,
      title: goalName(goal.text),
      chips,
      state,
      proof,
      ...(saw ? { saw } : {}),
      guesses: input.guesses?.[goal.id] ?? 0,
      movable: own.length > 0,
      ...(!own.length && via ? { underFoundation: true } : {})
    }
    // Rows follow the plan: goals the foundation delivers first, then by their first task, then what nothing delivers.
    const rank: [number, number] = own.length ? [1, own[0].index] : via ? [0, order] : [2, order]
    return { row, rank }
  })
  goalRows.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1])
  rows.push(...goalRows.map((x) => x.row))

  const other = (bySlot.get('other') ?? []).map((x) => x.chip)
  if (other.length) rows.push({ slot: 'other', title: 'Other work', chips: other, state: stateOf(other, null), proof: 'none', guesses: input.guesses?.other ?? 0, movable: false })

  const chips = rows.flatMap((r) => r.chips.filter((c) => !c.via))
  const goalOnly = rows.filter((r) => r.goal)
  return {
    rows,
    goals: wanted.length,
    built: goalOnly.filter((r) => r.state === 'built').length,
    proven: goalOnly.filter((r) => r.proof === 'proven').length,
    needs: chips.filter((c) => c.needsYou).length,
    building: chips.filter((c) => c.stage === 'building').length,
    dropped: input.goals.filter((g) => g.dropped)
  }
}

/**
 * The plan reordered so goals are built in this order. Only items that have not started move, into the places such
 * items already held: built and running work stays where it is. The foundation stays first, chores keep their place
 * among the goals, and an item never moves ahead of something it needs.
 */
export function reorderByGoals(text: string, order: readonly string[], started: ReadonlySet<string>): { text: string; changed: boolean } {
  const tasks = parsePlan(text)
  const open = tasks.filter((t) => !t.done && !started.has(t.id))
  if (open.length < 2) return { text, changed: false }
  const rank = new Map(order.map((id, i) => [id, i]))
  const keyOf = (t: PlanTask, i: number): number => {
    const slot = goalOf(t)
    if (slot === 'foundation') return -1
    const r = rank.get(slot)
    // A chore or an unlisted goal keeps its place: it ranks as the goal of the item before it.
    if (r !== undefined) return r
    for (let j = i - 1; j >= 0; j--) {
      const s = goalOf(open[j])
      if (s === 'foundation') return -1
      const rj = rank.get(s)
      if (rj !== undefined) return rj
    }
    return -1
  }
  const keys = new Map(open.map((t, i) => [t.id, keyOf(t, i)]))
  // Moving a goal up pulls up what its tasks need: an item ranks as high as anything that waits for it.
  for (let changed = true; changed; ) {
    changed = false
    for (const t of open) {
      for (const n of t.needs ?? []) {
        if (keys.has(n) && keys.get(t.id)! < keys.get(n)!) {
          keys.set(n, keys.get(t.id)!)
          changed = true
        }
      }
    }
  }
  const index = new Map(open.map((t, i) => [t.id, i]))
  const openIds = new Set(open.map((t) => t.id))
  const placed = new Set<string>()
  const next: PlanTask[] = []
  while (next.length < open.length) {
    const ready = open.filter((t) => !placed.has(t.id) && (t.needs ?? []).every((n) => !openIds.has(n) || placed.has(n)))
    // A loop in the needs: keep the rest as they were.
    const pool = ready.length ? ready : open.filter((t) => !placed.has(t.id))
    pool.sort((a, b) => keys.get(a.id)! - keys.get(b.id)! || index.get(a.id)! - index.get(b.id)!)
    next.push(pool[0])
    placed.add(pool[0].id)
  }
  if (next.every((t, i) => t.id === open[i].id)) return { text, changed: false }

  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const block = (t: PlanTask): string[] => lines.slice(t.start, t.end)
  const slotOf = new Map(open.map((t, i) => [t.id, i]))
  const out: string[] = []
  let at = 0
  for (const t of tasks) {
    out.push(...lines.slice(at, t.start))
    const s = slotOf.get(t.id)
    out.push(...block(s === undefined ? t : next[s]))
    at = t.end
  }
  out.push(...lines.slice(at))
  return { text: out.join(eol), changed: true }
}

/**
 * How far a goal has come, as one stage: as far as its least finished task (a goal is shipped only when all
 * of it is). Null when nothing in the plan builds it yet.
 */
export function rowStage(row: Pick<GoalRow, 'chips'>): GoalStage | null {
  if (!row.chips.length) return null
  return row.chips.reduce((m, c) => (STAGE_ORDER[c.stage] < STAGE_ORDER[m] ? c.stage : m), 'landed' as GoalStage)
}
