// What a plan will probably cost, before anything runs: the router's own choice for each task,
// priced from what real runs of this pipeline cost. It is a range, said as one, so a person can
// pick a quality and a work limit knowingly; a plan that has already landed tasks corrects it.
import { dependentsOf, type PlanTask } from './planGraph'
import { kindOf, lookRounds, QA_ROUNDS, sizeOf, type AfterBuild, type PlanRunState } from './planRun'
import { route, type Effort, type ModelTier, type Quality } from '../models/router'
import { EFFORT_FACTOR as EFFORT, LOOK_USD as LOOK, MODEL_FACTOR as MODEL, POLISH_TASKS_PER_ROUND as POLISH_PER_ROUND, RANGE, REVIEW_USD as REVIEW, SIZE_FACTOR as SIZE, SPARE, TASK_USD as BASE } from '../../../config/estimate'

// The figures (what a task of each kind costs, each model's and effort's factor, the range) are in config/estimate.ts.
const LOW = RANGE.low
const HIGH = RANGE.high

export interface PlanEstimate {
  /** Tasks still to build. */
  tasks: number
  /** What the tasks left typically cost together. */
  typicalUsd: number
  /** One look at the finished product. */
  lookUsd: number
  lowUsd: number
  highUsd: number
  /** On top, if trying the result out builds every round of polish allowed. 0 when the person picks the fixes (Suggest). */
  polishUsd: number
  /** True once this project's own landed tasks corrected the figures. */
  calibrated: boolean
  /** Checking each goal as it lands, and fixing the ones that fail (Hands-off). 0 when off. */
  checkUsd?: number
}

const priced = (base: number, pick: { model: ModelTier; effort: Effort }): number => base * MODEL[pick.model] * EFFORT[pick.effort]

/** What one task typically costs to build and review at this quality. */
export function typicalTaskUsd(task: PlanTask, quality: Quality, dependents = 0): number {
  const kind = kindOf(task)
  const size = sizeOf(task)
  const build = priced(BASE[kind] * SIZE[size], route({ role: 'build', quality, kind, size, dependents }))
  return build + priced(REVIEW, route({ role: 'review', quality, kind }))
}

/**
 * How far this project's real spend sits from the typical figures: what its landed tasks cost,
 * over what they were expected to. 1 until two or more have landed.
 */
export function calibration(tasks: readonly PlanTask[], run: PlanRunState | null | undefined): number {
  if (!run) return 1
  const byId = new Map(tasks.map((t) => [t.id, t]))
  let actual = 0
  let expected = 0
  let n = 0
  for (const t of run.tasks) {
    const plan = byId.get(t.id)
    if (!plan || t.status !== 'landed' || t.costUsd <= 0) continue
    actual += t.costUsd
    expected += typicalTaskUsd(plan, run.quality ?? 'balanced')
    n++
  }
  // A grouped task's cost sits on its leader, so compare totals, never task by task.
  if (n < 2 || expected <= 0) return 1
  return Math.min(3, Math.max(0.3, actual / expected))
}

/** `afterBuild` absent: what a run from before that choice did (Auto, with the quality's own rounds). */
export function estimatePlan(tasks: readonly PlanTask[], quality: Quality, run?: PlanRunState | null, afterBuild?: AfterBuild, checks?: { goals: number; fix: boolean }): PlanEstimate {
  const rounds = afterBuild ? lookRounds(quality, afterBuild) : QA_ROUNDS[quality]
  const landed = new Set((run?.tasks ?? []).filter((t) => t.status === 'landed').map((t) => t.id))
  const open = tasks.filter((t) => !t.done && !landed.has(t.id))
  const dependents = dependentsOf(tasks)
  const k = calibration(tasks, run)
  const typical = open.reduce((s, t) => s + typicalTaskUsd(t, quality, dependents[t.id] ?? 0), 0) * k
  const polishTask = priced(BASE.polish * SIZE.S, route({ role: 'build', quality, kind: 'polish', size: 'S' })) + priced(REVIEW, route({ role: 'review', quality, kind: 'polish' }))
  const look = rounds > 0 ? priced(LOOK, route({ role: 'qa', quality })) * k : 0
  const round = priced(LOOK, route({ role: 'qa', quality })) + POLISH_PER_ROUND * polishTask
  const cents = (n: number): number => Math.round(n * 100) / 100
  return {
    tasks: open.length,
    typicalUsd: cents(typical),
    lookUsd: cents(look),
    lowUsd: cents(typical * LOW),
    highUsd: cents(typical * HIGH),
    polishUsd: afterBuild === 'suggest' ? 0 : cents(rounds * round * k),
    calibrated: k !== 1,
    // About one short look per goal; fixing until it passes adds, at worst, one small fix for each goal.
    checkUsd: checks && checks.goals > 0 ? cents(checks.goals * (priced(LOOK, route({ role: 'qa', quality })) * 0.5 + (checks.fix ? polishTask : 0)) * k) : 0
  }
}

/** One line for the plan map: "Likely $9 to $24, plus up to $11 of polish", or "plus about $2 to try it out" when the person picks the fixes. */
export function estimateLine(e: PlanEstimate): string {
  if (!e.tasks) return ''
  const usd = (n: number): string => (n >= 10 ? `$${Math.round(n)}` : `$${n.toFixed(n >= 1 ? 1 : 2).replace(/\.0$/, '')}`)
  const after = e.polishUsd > 0 ? `, plus up to ${usd(e.polishUsd)} of polish` : e.lookUsd > 0 ? `, plus about ${usd(e.lookUsd)} to try it out` : ''
  const checks = e.checkUsd ? `, and up to ${usd(e.checkUsd)} to check and fix each goal` : ''
  return `${estimateShort(e)}${after}${checks}`
}

/**
 * What building the plan likely costs, as one short range. Polish and goal checks come on top, within the
 * person's limit; the long form (estimateLine) says what each part is.
 */
export const estimateShort = (e: PlanEstimate): string => (e.tasks ? `Likely ${usdRange(e)}` : '')

/** "$10 to $26". Cents only where they matter: a plan of tens of dollars is said in whole ones. */
export function usdRange(e: PlanEstimate): string {
  const usd = (n: number): string => (e.highUsd >= 10 ? `$${Math.max(1, Math.round(n))}` : `$${n.toFixed(n >= 1 ? 1 : 2).replace(/\.0$/, '')}`)
  return `${usd(e.lowUsd)} to ${usd(e.highUsd)}`
}

/**
 * The work limit the app proposes for a plan: what its tasks typically cost, a quarter spare, and one
 * look at the result, in whole dollars, plus checking each goal and its fixes when those are on (Hands-off).
 * A person who accepts it gets a plan that finishes and is tried out.
 */
export const suggestedLimit = (e: PlanEstimate): number => (e.tasks > 0 ? Math.max(1, Math.ceil(e.typicalUsd * SPARE + e.lookUsd + (e.checkUsd ?? 0))) : 0)

/** Whether a work limit is likely to stop the plan before its tasks are built: it is under what they typically cost. */
export const limitTooLow = (e: PlanEstimate, limitUsd: number): boolean => e.tasks > 0 && limitUsd > 0 && limitUsd < e.typicalUsd

/**
 * The least a task is started with: what its tasks typically cost to build and review at this quality,
 * corrected by what this project's landed tasks really cost. Less than that left, and it waits for a
 * higher limit instead of spending what is left on a build it cannot finish.
 */
export function startCostUsd(group: readonly PlanTask[], tasks: readonly PlanTask[], run: PlanRunState): number {
  const dependents = dependentsOf(tasks)
  const quality = run.quality ?? 'balanced'
  return group.reduce((s, t) => s + typicalTaskUsd(t, quality, dependents[t.id] ?? 0), 0) * calibration(tasks, run)
}
