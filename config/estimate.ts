// What a plan is expected to cost before anything runs (src/shared/plan/estimate.ts applies these). Measured from real
// runs; a plan that has already landed tasks corrects them by its own spend. Change them when new models cost
// differently, or when real runs say they are off.
import type { Effort, ModelTier, TaskKind, TaskSize } from '../src/shared/models/router'

/** A task of each kind on Opus at high effort, medium size, in dollars at API prices (web run, 3 Nov 2026). */
export const TASK_USD: Readonly<Record<TaskKind, number>> = { slice: 1.6, core: 1.4, integration: 1.4, ui: 1.4, polish: 1.4, feature: 1.2, mechanical: 0.5 }

/**
 * Price of the same work on each model, next to Opus. Sonnet is cheaper per token and used more of them: the one
 * Sonnet task measured (benchmark, 12 Nov 2026) cost $1.74 where half of Opus would have been $0.95, and a second
 * ran out at $0.69. Until more are measured it counts as no cheaper, because a figure that is too low starts tasks
 * the limit cannot pay for.
 */
export const MODEL_FACTOR: Readonly<Record<ModelTier, number>> = { haiku: 0.08, sonnet: 1, opus: 1 }
export const EFFORT_FACTOR: Readonly<Record<Effort, number>> = { low: 0.6, medium: 0.8, high: 1, xhigh: 1.25, max: 1.6 }
export const SIZE_FACTOR: Readonly<Record<TaskSize, number>> = { S: 0.75, M: 1, L: 1.5 }

/** An independent review of one task, on Opus at high effort, in dollars. */
export const REVIEW_USD = 0.35
/** One look at the finished product by the QA agent, on Opus at high effort, in dollars. */
export const LOOK_USD = 0.9
/** Polish tasks a look usually asks for. */
export const POLISH_TASKS_PER_ROUND = 4

/** Real runs land between this much under and over the typical figure. */
export const RANGE = { low: 0.6, high: 1.6 }
/** Kept spare in the limit the app proposes, so one task running over does not stop the plan. */
export const SPARE = 1.25
