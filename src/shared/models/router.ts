// Which model, at which effort, does each step get. Every agent Agent Ship
// starts asks here, so the choice is made in one place, can be explained to the
// person, and can be tested. Pure: the role, the task and how the run is going
// in, a route out.
//
// The tables (which model and effort for each role, kind of task and quality),
// the budget thresholds and the ceilings are in config/router.ts, the models in
// config/models.ts. This file applies them: a big task thinks harder, a step
// that keeps failing climbs, a project's learned floor is respected, and a run
// running out of money steps the routine work down, never the judgement.
import { CLAUDE, EFFORTS as EFFORT_LIST } from '../../../config/models'
import { BUDGET, BUILD, CEILING, DEFAULT_KIND, FOUNDATION_DEPENDENTS as FOUNDATION, REVIEW, ROLES, SIZE } from '../../../config/router'

export type ModelTier = (typeof CLAUDE.tiers)[number]
export type Effort = (typeof EFFORT_LIST)[number]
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

const TIERS: readonly ModelTier[] = CLAUDE.tiers
const EFFORTS: readonly Effort[] = EFFORT_LIST
const tierOf = (m: ModelTier): number => TIERS.indexOf(m)
const levelOf = (e: Effort): number => EFFORTS.indexOf(e)
const clampTier = (i: number): ModelTier => TIERS[Math.max(0, Math.min(TIERS.length - 1, i))]
const clampEffort = (i: number): Effort => EFFORTS[Math.max(0, Math.min(EFFORTS.length - 1, i))]

/** Work judged by how it looks and feels: being small does not make it need less thought. */
const TASTE: ReadonlySet<TaskKind> = new Set(SIZE.tasteKinds)
const REVIEW_HEAVY: ReadonlySet<TaskKind> = new Set(REVIEW.heavyKinds)
const PROTECTED: ReadonlySet<Role> = new Set(BUDGET.protectedRoles)

/** This many tasks waiting on one makes it a foundation, whatever it was labelled (config/router.ts). */
export const FOUNDATION_DEPENDENTS = FOUNDATION

export function route(input: RouteInput): Route {
  const quality = input.quality ?? 'balanced'
  const kind: TaskKind = input.role === 'build' || input.role === 'review' ? effectiveKind(input.kind, input.dependents) : DEFAULT_KIND
  const reasons: string[] = []

  const entry = input.role === 'build' ? BUILD[kind] : input.role === 'review' ? (REVIEW_HEAVY.has(kind) ? REVIEW.heavy : REVIEW.light) : ROLES[input.role]
  const [baseModel, baseEffort] = entry.table[quality]
  const why = entry.why
  let tier = tierOf(baseModel)
  let level = levelOf(baseEffort)

  // A big task gets more thought; a small one less, never below low. Where taste is the job, a small one still
  // gets the taste floor: a whole calculator as the first version needs care, not the 30 minutes xhigh took on Codex.
  if (input.role === 'build') {
    if (input.size === 'L') {
      level += SIZE.step
      reasons.push('a large task')
    } else if (input.size === 'S') {
      const before = level
      level = TASTE.has(kind) ? Math.max(level - SIZE.step, Math.min(level, levelOf(SIZE.tasteFloor))) : level - SIZE.step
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
    tier = Math.min(tier + 1, tierOf(CEILING[quality].model))
    level = tier > before ? Math.max(level, levelOf('high')) : level + 2
    reasons.push(`try ${attempt}`)
  }

  // Short of money: routine work steps down, judgement does not.
  if (input.budgetLeft !== undefined && !PROTECTED.has(input.role) && kind !== 'slice') {
    if (input.budgetLeft < BUDGET.veryTight) {
      tier = Math.max(tier - 1, tierOf(BUDGET.lowestModel))
      level = Math.min(level, levelOf(BUDGET.veryTightEffort))
      reasons.push('little of the limit left')
    } else if (input.budgetLeft < BUDGET.tight) {
      level--
      reasons.push('the limit is getting close')
    }
  }

  const model = clampTier(Math.min(tier, tierOf(CEILING[quality].model)))
  const effort = clampEffort(Math.min(level, levelOf(CEILING[quality].effort)))
  return { model, effort, fallback: fallbackFor(model), why: reasons.length ? `${why} (${reasons.join(', ')})` : why }
}

/** A foundation many tasks wait on is treated as core, whatever it was labelled. */
function effectiveKind(kind: TaskKind | undefined, dependents = 0): TaskKind {
  const k = kind ?? DEFAULT_KIND
  if (dependents >= FOUNDATION_DEPENDENTS && (k === 'feature' || k === 'mechanical')) return 'core'
  return k
}

/** The model below, so an overloaded or unavailable model never stops a run (config/models.ts). */
export function fallbackFor(model: ModelTier): ModelTier[] {
  return [...CLAUDE.fallback[model]]
}

/** "Opus · high", as the person sees it. */
export function describeRoute(r: Pick<Route, 'model' | 'effort'>): string {
  return `${CLAUDE.names[r.model]} · ${r.effort}`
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
