// Which model, at which effort, does each step get. Every agent Agent Ship
// starts asks here, so the choice is made in one place, can be explained to the
// person, and can be tested. Pure: the role, the task and how the run is going
// in, a route out.
//
// The principle: spend the strongest model where one decision shapes
// everything after it (the concept, the plan, the first playable version,
// judging the result), and a cheaper one where the work is well specified and
// checked afterwards. A step that keeps failing climbs; a run running out of
// money steps the routine work down, never the judgement.

export type ModelTier = 'haiku' | 'sonnet' | 'opus' | 'fable'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** What the person chose to spend for: Fast is cheapest, Best spends where it shows. */
export type Quality = 'fast' | 'balanced' | 'best'

export type Role =
  /** The planning conversation with the person. */
  | 'interview'
  /** Turns an idea into distinct concepts and a creative direction. */
  | 'director'
  /** Writes or rewrites the plan and the design. */
  | 'planner'
  /** Builds a plan task (its kind says how hard). */
  | 'build'
  /** Reviews a built task before it lands. */
  | 'review'
  /** Uses the finished app and judges it: does it work, look and feel right. */
  | 'qa'
  /** Resolves merge conflicts and checks a merged result. */
  | 'merge'
  /** Small judgement calls: dependencies, labels. */
  | 'classify'

export type TaskKind =
  /** The smallest version a person can use end to end. Everything after builds on it. */
  | 'slice'
  /** A foundation other work relies on: data model, engine, architecture. */
  | 'core'
  /** A self-contained feature. */
  | 'feature'
  /** Something a person sees and touches: screens, layout, controls. */
  | 'ui'
  /** Feel and finish: animation, sound, juice, visual quality. */
  | 'polish'
  /** Joins pieces built apart. */
  | 'integration'
  /** Rote work: renames, config, docs. */
  | 'mechanical'

export type TaskSize = 'S' | 'M' | 'L'

export const TASK_KINDS: readonly TaskKind[] = ['slice', 'core', 'feature', 'ui', 'polish', 'integration', 'mechanical']
export const QUALITIES: readonly Quality[] = ['fast', 'balanced', 'best']

export interface RouteInput {
  role: Role
  quality?: Quality
  kind?: TaskKind
  size?: TaskSize
  /** How many tasks wait on this one. A foundation many build on deserves more care. */
  dependents?: number
  /** 1 for the first try. Each try after a failure climbs. */
  attempt?: number
  /** Share of the run's limit still unspent, 0..1. Absent when there is no limit. */
  budgetLeft?: number
  /** The least this project has needed for this kind of work (see `learnFloor`). */
  floor?: Pick<Route, 'model' | 'effort'>
}

export interface Route {
  model: ModelTier
  effort: Effort
  /** Tried in order when the model is overloaded or not on the person's plan. */
  fallback: ModelTier[]
  /** One line, for the person: why this model. */
  why: string
}

const TIERS: readonly ModelTier[] = ['haiku', 'sonnet', 'opus', 'fable']
const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const tierOf = (m: ModelTier): number => TIERS.indexOf(m)
const levelOf = (e: Effort): number => EFFORTS.indexOf(e)
const clampTier = (i: number): ModelTier => TIERS[Math.max(0, Math.min(TIERS.length - 1, i))]
const clampEffort = (i: number): Effort => EFFORTS[Math.max(0, Math.min(EFFORTS.length - 1, i))]

/** The strongest model each setting may climb to. Best is the latest Opus at its most thorough, never Fable. */
const CEILING: Record<Quality, ModelTier> = { fast: 'opus', balanced: 'opus', best: 'opus' }
/** The highest effort each setting may climb to. */
const EFFORT_CEILING: Record<Quality, Effort> = { fast: 'xhigh', balanced: 'xhigh', best: 'max' }

type Pick2 = readonly [ModelTier, Effort]
type Table = Record<Quality, Pick2>

const ROLE: Record<Exclude<Role, 'build' | 'review'>, { table: Table; why: string }> = {
  classify: { table: { fast: ['haiku', 'low'], balanced: ['haiku', 'low'], best: ['haiku', 'medium'] }, why: 'a small judgement call' },
  interview: { table: { fast: ['sonnet', 'medium'], balanced: ['opus', 'medium'], best: ['opus', 'high'] }, why: 'understands what you want and asks the right question' },
  director: { table: { fast: ['opus', 'medium'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'invents the concept: the strongest model for ideas' },
  planner: { table: { fast: ['opus', 'high'], balanced: ['opus', 'xhigh'], best: ['opus', 'max'] }, why: 'the plan shapes everything built after it' },
  qa: { table: { fast: ['sonnet', 'high'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'uses the app and judges it like a demanding user' },
  merge: { table: { fast: ['sonnet', 'medium'], balanced: ['sonnet', 'high'], best: ['opus', 'high'] }, why: 'joins branches and checks the result' }
}

/** Building, by kind of task. */
const BUILD: Record<TaskKind, { table: Table; why: string }> = {
  slice: { table: { fast: ['opus', 'high'], balanced: ['opus', 'xhigh'], best: ['opus', 'max'] }, why: 'the first playable version sets the bar for everything after it' },
  core: { table: { fast: ['sonnet', 'xhigh'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'a foundation other work relies on' },
  integration: { table: { fast: ['sonnet', 'xhigh'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'joins pieces built apart, where most bugs hide' },
  ui: { table: { fast: ['sonnet', 'high'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'what people see needs taste as well as correctness' },
  polish: { table: { fast: ['sonnet', 'high'], balanced: ['opus', 'high'], best: ['opus', 'xhigh'] }, why: 'feel and finish need taste' },
  feature: { table: { fast: ['sonnet', 'medium'], balanced: ['sonnet', 'high'], best: ['opus', 'high'] }, why: 'a well-specified feature, checked by tests and review' },
  mechanical: { table: { fast: ['haiku', 'high'], balanced: ['sonnet', 'medium'], best: ['sonnet', 'high'] }, why: 'rote work that is easy to check' }
}

/** Work judged by how it looks and feels: being small does not make it need less thought. */
const TASTE: ReadonlySet<TaskKind> = new Set(['slice', 'ui', 'polish'])

/** Reviewing: the work that shapes everything gets a stronger second pair of eyes. */
const REVIEW_HEAVY: ReadonlySet<TaskKind> = new Set(['slice', 'core', 'integration', 'ui', 'polish'])
const REVIEW: { heavy: Table; light: Table } = {
  heavy: { fast: ['sonnet', 'high'], balanced: ['opus', 'medium'], best: ['opus', 'high'] },
  light: { fast: ['sonnet', 'medium'], balanced: ['sonnet', 'high'], best: ['opus', 'medium'] }
}

/** Below this share of the limit left, routine work steps down a level, then a model. */
const TIGHT = 0.25
const VERY_TIGHT = 0.1
/** Roles whose quality is never traded for money: they decide what everything else does. */
const PROTECTED: ReadonlySet<Role> = new Set(['director', 'planner', 'qa'])

/** This many tasks waiting on one makes it a foundation, whatever it was labelled. */
export const FOUNDATION_DEPENDENTS = 3

const NAMES: Record<ModelTier, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' }

export function route(input: RouteInput): Route {
  const quality = input.quality ?? 'balanced'
  const kind: TaskKind = input.role === 'build' || input.role === 'review' ? effectiveKind(input.kind, input.dependents) : 'feature'
  const reasons: string[] = []

  let base: Pick2
  let why: string
  if (input.role === 'build') {
    base = BUILD[kind].table[quality]
    why = BUILD[kind].why
  } else if (input.role === 'review') {
    base = (REVIEW_HEAVY.has(kind) ? REVIEW.heavy : REVIEW.light)[quality]
    why = REVIEW_HEAVY.has(kind) ? 'reviews work that shapes what comes after' : 'checks the work against its task'
  } else {
    base = ROLE[input.role].table[quality]
    why = ROLE[input.role].why
  }
  let tier = tierOf(base[0])
  let level = levelOf(base[1])

  // A big task gets more thought; a small one less, never below low. Where taste is the job, a small one still
  // gets high: a whole calculator as the first version needs care, not the 30 minutes xhigh took on Codex.
  if (input.role === 'build') {
    if (input.size === 'L') {
      level++
      reasons.push('a large task')
    } else if (input.size === 'S') {
      const before = level
      level = TASTE.has(kind) ? Math.max(level - 1, Math.min(level, levelOf('high'))) : level - 1
      if (level < before) reasons.push('a small task')
    }
  }

  // What this project already learned it needs for this kind of work.
  if (input.floor && rank(input.floor.model, input.floor.effort) > tier * 10 + level) {
    tier = tierOf(input.floor.model)
    level = levelOf(input.floor.effort)
    reasons.push('this project needed more for this kind of task before')
  }

  // Trying again: think harder first, then a stronger model.
  const attempt = Math.max(1, input.attempt ?? 1)
  if (attempt === 2) {
    level++
    reasons.push('a second try')
  } else if (attempt >= 3) {
    const before = tier
    tier = Math.min(tier + 1, tierOf(CEILING[quality]))
    level = tier > before ? Math.max(level, levelOf('high')) : level + 2
    reasons.push(`try ${attempt}`)
  }

  // Short of money: routine work steps down, judgement does not.
  if (input.budgetLeft !== undefined && !PROTECTED.has(input.role) && kind !== 'slice') {
    if (input.budgetLeft < VERY_TIGHT) {
      tier = Math.max(tier - 1, tierOf('sonnet'))
      level = Math.min(level, levelOf('medium'))
      reasons.push('little of the limit left')
    } else if (input.budgetLeft < TIGHT) {
      level--
      reasons.push('the limit is getting close')
    }
  }

  const model = clampTier(Math.min(tier, tierOf(CEILING[quality])))
  const effort = clampEffort(Math.min(level, levelOf(EFFORT_CEILING[quality])))
  return { model, effort, fallback: fallbackFor(model), why: reasons.length ? `${why} (${reasons.join(', ')})` : why }
}

/** A foundation many tasks wait on is treated as core, whatever it was labelled. */
function effectiveKind(kind: TaskKind | undefined, dependents = 0): TaskKind {
  const k = kind ?? 'feature'
  if (dependents >= FOUNDATION_DEPENDENTS && (k === 'feature' || k === 'mechanical')) return 'core'
  return k
}

/** The model below, so an overloaded or unavailable model never stops a run. */
export function fallbackFor(model: ModelTier): ModelTier[] {
  if (model === 'fable') return ['opus', 'sonnet']
  if (model === 'opus') return ['sonnet']
  if (model === 'haiku') return ['sonnet']
  return []
}

/** "Opus · high", as the person sees it. */
export function describeRoute(r: Pick<Route, 'model' | 'effort'>): string {
  return `${NAMES[r.model]} · ${r.effort}`
}

/**
 * After a task of this kind needed a climb to pass, later ones of the same kind
 * start there. Only ever raises: one easy task says nothing about the next.
 */
export function learnFloor(current: Pick<Route, 'model' | 'effort'> | undefined, passed: Pick<Route, 'model' | 'effort'>): Pick<Route, 'model' | 'effort'> {
  if (!current || rank(passed.model, passed.effort) > rank(current.model, current.effort)) return { model: passed.model, effort: passed.effort }
  return current
}

/** One number that orders routes: model first, then effort. */
const rank = (model: ModelTier, effort: Effort): number => tierOf(model) * 10 + levelOf(effort)

// --- reading a task ------------------------------------------------------------

const KIND_WORDS: readonly [TaskKind, RegExp][] = [
  ['slice', /\b(playable|vertical slice|walking skeleton|end[- ]to[- ]end (?:first|version)|first (?:playable|usable|working) version|mvp)\b/i],
  ['integration', /\b(wire|wiring|integrat\w*|hook (?:it )?up|tie[sd]? (?:\w+ )?together|connect (?:the|it|them)|end[- ]to[- ]end)\b/i],
  ['polish', /\b(polish|juice|game feel|feel(?:s)? good|particles?|screen ?shake|animat\w*|sound|audio|tun(?:e|ing)|visual quality|micro-?interactions?)\b/i],
  ['mechanical', /\b(rename|readme|docs?|documentation|changelog|license|gitignore|bump|lint\w*|format\w*|typo|config(?:ure|uration)?|scaffold\w*|boilerplate)\b/i],
  ['core', /\b(engine|physics|architecture|state machine|data model|schema|database|migration|auth\w*|api|protocol|renderer|core|framework|algorithm|simulation)\b/i],
  ['ui', /\b(ui|screens?|pages?|menus?|hud|layout|css|styl\w+|components?|forms?|dashboard|buttons?|modal|dialog|theme|landing page|onboarding)\b/i]
]

/**
 * A task's kind when the plan did not say: from its words. Checked in order, so
 * "wire the menu to the game" is integration, not UI.
 */
export function guessKind(text: string): TaskKind {
  for (const [kind, re] of KIND_WORDS) if (re.test(text)) return kind
  return 'feature'
}

/** A task's size when the plan did not say: from how much it asks for. */
export function guessSize(text: string): TaskSize {
  const n = text.trim().length
  return n < 260 ? 'S' : n < 700 ? 'M' : 'L'
}

export function parseKind(raw: string | undefined): TaskKind | undefined {
  const k = raw?.trim().toLowerCase()
  return (TASK_KINDS as readonly string[]).includes(k ?? '') ? (k as TaskKind) : undefined
}

export function parseSize(raw: string | undefined): TaskSize | undefined {
  const s = raw?.trim().toUpperCase().charAt(0)
  return s === 'S' || s === 'M' || s === 'L' ? s : undefined
}

export function parseQuality(raw: unknown): Quality {
  return raw === 'fast' || raw === 'best' ? raw : 'balanced'
}
