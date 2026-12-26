// Which model, at which effort, each step gets. src/shared/models/router.ts applies these tables (and climbs on retries,
// starts from what a project learned, steps routine work down near a limit); the numbers live here.
//
// Each table gives [model tier, effort] for the three qualities a person picks: Fast, Balanced, Best. Tiers are
// Claude's (config/models.ts); on another company they become a rung of its own ladder.
//
// The principle: the strongest model where one decision shapes everything after it (the concept, the plan, the
// first version, judging the result), a cheaper one where the work is well specified and checked afterwards.
import type { Effort, ModelTier, Quality, Role, TaskKind } from '../src/shared/models/router'

type Pick = readonly [ModelTier, Effort]
type Table = Readonly<Record<Quality, Pick>>
type Entry = { readonly table: Table; readonly why: string }

/** Every role but building and reviewing, which depend on the kind of task (below). `why` is shown to the person. */
export const ROLES: Readonly<Record<Exclude<Role, 'build' | 'review'>, Entry>> = {
  classify: { table: { fast: ['haiku', 'low'], balanced: ['haiku', 'low'], best: ['haiku', 'medium'] }, why: 'a small judgement call' },
  interview: { table: { fast: ['sonnet', 'medium'], balanced: ['opus', 'medium'], best: ['opus', 'high'] }, why: 'understands what you want and asks the right question' },
  director: { table: { fast: ['opus', 'medium'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'invents the concept: the strongest model for ideas' },
  planner: { table: { fast: ['opus', 'high'], balanced: ['opus', 'xhigh'], best: ['opus', 'max'] }, why: 'the plan shapes everything built after it' },
  qa: { table: { fast: ['sonnet', 'high'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'uses the app and judges it like a demanding user' },
  merge: { table: { fast: ['sonnet', 'medium'], balanced: ['sonnet', 'high'], best: ['opus', 'high'] }, why: 'joins branches and checks the result' }
}

/** Building, by the kind of task the plan says it is. */
export const BUILD: Readonly<Record<TaskKind, Entry>> = {
  slice: { table: { fast: ['opus', 'high'], balanced: ['opus', 'xhigh'], best: ['opus', 'max'] }, why: 'the first playable version sets the bar for everything after it' },
  core: { table: { fast: ['sonnet', 'xhigh'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'a foundation other work relies on' },
  integration: { table: { fast: ['sonnet', 'xhigh'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'joins pieces built apart, where most bugs hide' },
  ui: { table: { fast: ['sonnet', 'high'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'what people see needs taste as well as correctness' },
  polish: { table: { fast: ['sonnet', 'high'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'feel and finish need taste' },
  feature: { table: { fast: ['sonnet', 'medium'], balanced: ['sonnet', 'high'], best: ['opus', 'high'] }, why: 'a well-specified feature, checked by tests and review' },
  mechanical: { table: { fast: ['haiku', 'high'], balanced: ['sonnet', 'medium'], best: ['sonnet', 'high'] }, why: 'rote work that is easy to check' }
}

/** Reviewing: work that shapes what comes after (`heavy` kinds) gets a stronger second pair of eyes. */
export const REVIEW = {
  heavyKinds: ['slice', 'core', 'integration', 'ui', 'polish'] as readonly TaskKind[],
  heavy: { table: { fast: ['sonnet', 'high'], balanced: ['opus', 'medium'], best: ['opus', 'high'] }, why: 'reviews work that shapes what comes after' } as Entry,
  light: { table: { fast: ['sonnet', 'medium'], balanced: ['sonnet', 'high'], best: ['opus', 'medium'] }, why: 'checks the work against its task' } as Entry
}

/** How the size the plan gives a task changes its effort. */
export const SIZE = {
  /** A large task thinks one level harder; a small one one level less. */
  step: 1,
  /** Work judged by how it looks and feels: a small one still gets at least `tasteFloor` (a whole calculator needs care). */
  tasteKinds: ['slice', 'ui', 'polish'] as readonly TaskKind[],
  tasteFloor: 'high' as Effort
}

/** The strongest model and the highest effort each quality may climb to on retries. */
export const CEILING: Readonly<Record<Quality, { model: ModelTier; effort: Effort }>> = {
  fast: { model: 'opus', effort: 'xhigh' },
  balanced: { model: 'opus', effort: 'xhigh' },
  best: { model: 'opus', effort: 'max' }
}

/** A run short of money: routine work steps down, judgement does not. */
export const BUDGET = {
  /** Below this share of the limit left, routine work thinks one level less. */
  tight: 0.25,
  /** Below this share, routine work drops a model (never below `lowestModel`) and to at most `veryTightEffort`. */
  veryTight: 0.1,
  lowestModel: 'sonnet' as ModelTier,
  veryTightEffort: 'medium' as Effort,
  /** Roles never traded for money: they decide what everything else does. The first version (slice) is kept too. */
  protectedRoles: ['director', 'planner', 'qa'] as readonly Role[]
}

/** This many tasks waiting on one makes it a foundation (built as `core`), whatever the plan called it. */
export const FOUNDATION_DEPENDENTS = 3

/** What a task the plan did not label is taken to be, when its words do not say. */
export const DEFAULT_KIND: TaskKind = 'feature'
