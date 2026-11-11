// What a plan will probably cost, before anything runs: the router's own choice for each task,
// priced from what real runs of this pipeline cost. It is a range, said as one, so a person can
// pick a quality and a work limit knowingly; a plan that has already landed tasks corrects it.
import { dependentsOf, type PlanTask } from './planGraph'
import { kindOf, QA_ROUNDS, sizeOf, type PlanRunState } from './planRun'
import { route, type Effort, type ModelTier, type Quality, type TaskKind, type TaskSize } from './router'

/** A task of each kind on Opus at high effort, medium size, in dollars at API prices (web run, 3 Nov 2026). */
const BASE: Record<TaskKind, number> = { slice: 1.6, core: 1.4, integration: 1.4, ui: 1.4, polish: 1.4, feature: 1.2, mechanical: 0.5 }
/** Price of the same work on each model, next to Opus. */
const MODEL: Record<ModelTier, number> = { haiku: 0.08, sonnet: 0.5, opus: 1, fable: 2.5 }
const EFFORT: Record<Effort, number> = { low: 0.6, medium: 0.8, high: 1, xhigh: 1.25, max: 1.6 }
const SIZE: Record<TaskSize, number> = { S: 0.75, M: 1, L: 1.5 }
/** An independent review, and one look at the finished product, on Opus at high effort. */
const REVIEW = 0.35
const LOOK = 0.9
/** Polish tasks a look usually asks for. */
const POLISH_PER_ROUND = 4
/** Real runs land between this much under and over the typical figure. */
const LOW = 0.6
const HIGH = 1.6

export interface PlanEstimate {
  /** Tasks still to build. */
  tasks: number
  lowUsd: number
  highUsd: number
  /** On top, if trying the result out asks for every round of polish this quality allows. */
  polishUsd: number
  /** True once this project's own landed tasks corrected the figures. */
  calibrated: boolean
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

export function estimatePlan(tasks: readonly PlanTask[], quality: Quality, run?: PlanRunState | null): PlanEstimate {
  const landed = new Set((run?.tasks ?? []).filter((t) => t.status === 'landed').map((t) => t.id))
  const open = tasks.filter((t) => !t.done && !landed.has(t.id))
  const dependents = dependentsOf(tasks)
  const k = calibration(tasks, run)
  const typical = open.reduce((s, t) => s + typicalTaskUsd(t, quality, dependents[t.id] ?? 0), 0) * k
  const polishTask = priced(BASE.polish * SIZE.S, route({ role: 'build', quality, kind: 'polish', size: 'S' })) + priced(REVIEW, route({ role: 'review', quality, kind: 'polish' }))
  const round = priced(LOOK, route({ role: 'qa', quality })) + POLISH_PER_ROUND * polishTask
  const cents = (n: number): number => Math.round(n * 100) / 100
  return {
    tasks: open.length,
    lowUsd: cents(typical * LOW),
    highUsd: cents(typical * HIGH),
    polishUsd: cents(QA_ROUNDS[quality] * round * k),
    calibrated: k !== 1
  }
}

/** One line for the plan map: "Likely $9 to $24, plus up to $11 of polish". */
export function estimateLine(e: PlanEstimate): string {
  if (!e.tasks) return ''
  const usd = (n: number): string => (n >= 10 ? `$${Math.round(n)}` : `$${n.toFixed(n >= 1 ? 1 : 2).replace(/\.0$/, '')}`)
  return `Likely ${usd(e.lowUsd)} to ${usd(e.highUsd)}${e.polishUsd > 0 ? `, plus up to ${usd(e.polishUsd)} of polish` : ''}`
}

/** Whether a work limit is likely to stop the plan before its tasks are built. */
export const limitTooLow = (e: PlanEstimate, limitUsd: number): boolean => e.tasks > 0 && limitUsd > 0 && limitUsd < e.lowUsd
