// The values in config/ a person may change from Settings, Advanced, and how a change is checked and applied.
//
// config/ holds the defaults. A person's changes are kept apart (config-overrides.json in Agent Ship's data folder,
// as `path -> value`) and applied over the defaults when Agent Ship starts, before anything reads them: the main
// process applies them first thing (src/main/configStore.ts), the window from its preload bridge
// (src/renderer/src/lib/applyConfig.ts). So a change takes effect on the next start. A value that does not fit
// (a model that does not exist, a negative limit, a field that is gone) is left out, never half applied.
import { CLAUDE, EFFORTS, FIXED_MODELS, OPENAI } from '../../config/models'
import { BUDGET, BUILD, REVIEW, ROLES } from '../../config/router'
import * as EST from '../../config/estimate'
import { MONEY, PARALLEL, QA, ROUNDS, TIME } from '../../config/limits'
import { QUALITIES, TASK_KINDS, type Quality } from './models/router'

/** A route is "model|effort", for example "opus|high". */
export type FieldValue = number | string
export type Overrides = Record<string, FieldValue>

/** The four pages of Settings, Advanced. Group and section ids are for the screen only: a change is saved by its path. */
export type GroupId = 'models' | 'limits' | 'rounds' | 'costs'
export type SectionId = 'plan' | 'build' | 'check' | 'small-jobs' | 'low-money' | 'money' | 'time' | 'parallel' | 'rounds' | 'qa' | 'estimate' | 'prices' | 'context'

export interface Group {
  id: GroupId
  title: string
  /** One line under the page tabs: what this page changes. */
  blurb: string
}

export const GROUPS: readonly Group[] = [
  { id: 'models', title: 'Models', blurb: 'Which Claude model works on each step, and how hard it thinks.' },
  { id: 'limits', title: 'Limits', blurb: 'How much a run may spend, how long a step may take, how much runs at once.' },
  { id: 'rounds', title: 'Rounds', blurb: 'How many tries before Agent Ship stops and asks you.' },
  { id: 'costs', title: 'Costs', blurb: 'The numbers behind the cost estimate and the OpenAI bill.' }
]

export interface Section {
  id: SectionId
  group: GroupId
  title: string
}

export const SECTIONS: readonly Section[] = [
  { id: 'plan', group: 'models', title: 'Planning' },
  { id: 'build', group: 'models', title: 'Building, by kind of task' },
  { id: 'check', group: 'models', title: 'Checking' },
  { id: 'small-jobs', group: 'models', title: 'Small jobs' },
  { id: 'low-money', group: 'models', title: 'When the money runs low' },
  { id: 'money', group: 'limits', title: 'Money' },
  { id: 'time', group: 'limits', title: 'Time' },
  { id: 'parallel', group: 'limits', title: 'At the same time' },
  { id: 'rounds', group: 'rounds', title: 'Tries before stopping' },
  { id: 'qa', group: 'rounds', title: 'Trying the finished app' },
  { id: 'estimate', group: 'costs', title: 'Cost estimate' },
  { id: 'prices', group: 'costs', title: 'OpenAI prices, $ per million tokens' },
  { id: 'context', group: 'costs', title: 'Context windows, in tokens' }
]

export interface Field {
  /** Stable id, as saved: "limits.MONEY.interviewCapUsd". */
  path: string
  section: SectionId
  label: string
  /** A few plain words on what the value does. */
  hint?: string
  /** route: "model|effort"; model: a tier; number: shown divided by `scale`, in `unit`. */
  kind: 'route' | 'model' | 'number'
  unit?: string
  /** The saved value is the shown one times this (seconds shown, milliseconds saved). */
  scale?: number
  /** How far the - and + buttons move the shown value. */
  step?: number
  min?: number
  max?: number
  integer?: boolean
  /** A route's row (its step) and column (the quality); a price's row (the model) and column (the kind of token). */
  row?: string
  col?: string
  get: () => FieldValue
  set: (v: FieldValue) => void
}

/** Plain names for the efforts, low to max. */
export const EFFORT_NAMES: Readonly<Record<string, string>> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }

const words = (key: string): string => key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())
const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
const tiers: readonly string[] = CLAUDE.tiers
const efforts: readonly string[] = EFFORTS

type Mutable = Record<string, unknown>
const num = (path: string, section: SectionId, label: string, obj: Mutable, key: string, o: Partial<Field> = {}): Field => ({
  path,
  section,
  label,
  kind: 'number',
  min: 0,
  ...o,
  get: () => obj[key] as number,
  set: (v) => {
    obj[key] = v
  }
})

const ROLE_NAMES: Record<string, [string, SectionId]> = {
  classify: ['Small calls', 'plan'],
  interview: ['Interview', 'plan'],
  director: ['Concepts', 'plan'],
  planner: ['Plan', 'plan'],
  qa: ['Try the result', 'check'],
  merge: ['Merge', 'check']
}
const KIND_NAMES: Record<string, string> = { slice: 'First version', core: 'Foundation', feature: 'Feature', ui: 'Screens', polish: 'Polish', integration: 'Joining parts', mechanical: 'Rote work' }
const JOBS: Record<string, [string, string]> = {
  judge: ['Judge', 'Picks the best of three tries'],
  resolver: ['Merge conflicts', 'Settles them when two tasks changed the same lines'],
  resolverStuck: ['Hard merge conflicts', 'Takes the ones the first could not settle'],
  orchestrator: ['Orchestrator', 'Decides which agent must hear what'],
  reader: ['Reviews and checks', 'Reads work against a playbook'],
  dependencies: ['Task order', 'Works out which task waits on which'],
  signInCheck: ['Sign-in check', 'Asks a CLI whether you are signed in']
}

function routeFields(): Field[] {
  const out: Field[] = []
  const add = (path: string, section: SectionId, row: string, entry: { table: unknown; why: string }): void => {
    const table = entry.table as Mutable
    for (const q of QUALITIES)
      out.push({
        path: `${path}.${q}`,
        section,
        label: `${row}, ${q}`,
        hint: sentence(entry.why),
        kind: 'route',
        row,
        col: q,
        get: () => (table[q] as readonly string[]).join('|'),
        set: (v) => {
          table[q] = String(v).split('|')
        }
      })
  }
  const roles = Object.entries(ROLES)
  const sectionOf = (role: string): SectionId => ROLE_NAMES[role]?.[1] ?? 'plan'
  const nameOf = (role: string): string => ROLE_NAMES[role]?.[0] ?? words(role)
  for (const [role, e] of roles) if (sectionOf(role) === 'plan') add(`router.ROLES.${role}`, 'plan', nameOf(role), e)
  for (const kind of TASK_KINDS) add(`router.BUILD.${kind}`, 'build', KIND_NAMES[kind] ?? words(kind), BUILD[kind])
  for (const [role, e] of roles) if (sectionOf(role) === 'check') add(`router.ROLES.${role}`, 'check', nameOf(role), e)
  add('router.REVIEW.heavy', 'check', 'Review key work', REVIEW.heavy)
  add('router.REVIEW.light', 'check', 'Review the rest', REVIEW.light)
  return out
}

const LIMITS: Record<string, [string, string, Partial<Field>]> = {
  defaultRunLimitUsd: ['A run may spend', 'Unless you give it another limit', { unit: '$' }],
  minRunLimitUsd: ['Smallest limit', 'The lowest limit a run may be given', { unit: '$', step: 0.05 }],
  minStartUsd: ['Start a task with at least', 'Less left, and no new task starts', { unit: '$', step: 0.05 }],
  interviewCapUsd: ['The interview may spend', 'Its questions and the plan together', { unit: '$' }],
  minLookUsd: ['Try the result with at least', 'Less left, and the finished app is not tried out', { unit: '$', step: 0.5 }],
  orchestratorUsd: ['One word from the orchestrator', 'Deciding which agents must hear what', { unit: '$', step: 0.05 }],
  resolveBaseUsd: ['Settling conflicts, to start', 'What an agent gets for any merge conflict', { unit: '$', step: 0.5 }],
  resolvePerFileUsd: ['And for each file', 'More files in conflict, more room', { unit: '$', step: 0.1 }],
  resolveMaxUsd: ['One go at conflicts', 'The most one agent may spend on them', { unit: '$', min: 1 }],
  resolveLeastUsd: ['Settle conflicts with at least', 'Less left, and it asks you for more first', { unit: '$', step: 0.1 }],
  mergeUsd: ['All goes at one merge', 'Every agent on the same conflicts together', { unit: '$', min: 1 }],
  repairUsd: ['Repair a failing merge', 'Each time the merged result fails its tests', { unit: '$', step: 0.5 }],
  minTopUpUsd: ['Smallest top-up', 'What a step that ran out is given to carry on', { unit: '$', step: 0.1 }],
  agentStepMinutes: ['An agent step', 'The longest one step may run', { unit: 'min', min: 1, step: 5 }],
  gateMinutes: ['A test or check', 'The longest a test command may run', { unit: 'min', min: 1 }],
  installMs: ['Installing packages', 'The longest an install may take', { unit: 'min', scale: 60_000, min: 1 }],
  appStartMs: ['The app to open', 'How long to wait when trying it out', { unit: 'sec', scale: 1000, min: 5, step: 10 }],
  appStartSlowMs: ['A slow app to open', 'Apps that build a lot first, like Next or Rails', { unit: 'sec', scale: 1000, min: 5, step: 10 }],
  resumeWindowMs: ['Keep a stopped run', 'How long it can still be resumed', { unit: 'days', scale: 86_400_000, min: 1 }],
  liveRuns: ['Runs', 'Runs going at the same time', { integer: true, min: 1, max: 16 }],
  copies: ['Copies of one step', 'Tries of one step side by side', { integer: true, min: 1, max: 16 }],
  planTasks: ['Plan tasks at once', 'Tasks of one plan built side by side, where the plan allows it', { integer: true, min: 1, max: 4 }],
  tasksPerSession: ['Tasks per session', 'Plan tasks one session builds before a fresh one starts', { integer: true, min: 1, max: 10 }],
  testRuns: ['Test runs at once', 'On this computer. One project never runs two', { integer: true, min: 1, max: 8 }],
  interviewTurns: ['Interview questions', 'Before it must write the plan', { integer: true, min: 1, max: 50 }],
  itemsPerSession: ['Autopilot items per session', 'Items one builder session works through', { integer: true, min: 1 }],
  rotateSessionTokens: ['Fresh session after', 'A session this long gets slow and costly', { unit: 'tokens', integer: true, min: 50_000, step: 50_000 }],
  idleRepairs: ['Repairs that change nothing', 'In a row, before a check gives up', { integer: true, min: 1 }],
  stalledSessions: ['Sessions that finish nothing', 'In a row, before the run stops', { integer: true, min: 1 }],
  autopilotPasses: ['Autopilot sessions', 'The most one Autopilot run starts', { integer: true, min: 1, step: 5 }],
  carryOn: ['Carry on after a timeout', 'Times a build that ran out of time goes on by itself', { integer: true }],
  landAttempts: ['Tries to land a task', 'Before it waits for you', { integer: true, min: 1 }],
  landRepairs: ['Repairs after merging', 'Fixes to a failing merged result before giving up', { integer: true }],
  resolvePasses: ['Goes at the same conflicts', 'Each agent takes what the last one left', { integer: true, min: 1, max: 6 }],
  landCatchUps: ['Catching up while shipping', 'Times it starts from the newest base when that moves', { integer: true, min: 1 }],
  buildCatchUps: ['Catching up while building', 'Times a task takes in what landed before its tests', { integer: true }],
  stepTopUps: ['Top-ups for one step', 'Times a step at its own limit gets more, while the run has it', { integer: true }]
}

function limitFields(): Field[] {
  const out: Field[] = []
  const groups: [SectionId, string, Mutable][] = [
    ['money', 'MONEY', MONEY],
    ['time', 'TIME', TIME],
    ['parallel', 'PARALLEL', PARALLEL],
    ['rounds', 'ROUNDS', ROUNDS]
  ]
  for (const [section, name, obj] of groups) {
    for (const key of Object.keys(obj)) {
      const [label, hint, o] = LIMITS[key] ?? [words(key), undefined, {}]
      out.push(num(`limits.${name}.${key}`, section, label, obj, key, { hint, ...o }))
    }
  }
  const quality: Record<Quality, string> = { fast: 'Fast', balanced: 'Balanced', best: 'Best' }
  for (const q of QUALITIES)
    out.push(num(`limits.QA.rounds.${q}`, 'qa', `Polish rounds at ${quality[q]}`, QA.rounds as Mutable, q, { hint: 'Most looks at the finished app, when After building suggests or fixes', integer: true, max: 10 }))
  out.push(num('limits.QA.maxTasks', 'qa', 'Fixes per round', QA as Mutable, 'maxTasks', { hint: 'Polish tasks one round may add', integer: true, min: 1 }))
  out.push(num('limits.QA.shipScore', 'qa', 'Score that ships', QA as Mutable, 'shipScore', { hint: 'Works, looks and feels must each score this', unit: 'of 10', min: 1, max: 10 }))
  return out
}

function estimateFields(): Field[] {
  const out: Field[] = []
  for (const k of TASK_KINDS)
    out.push(num(`estimate.TASK_USD.${k}`, 'estimate', `${KIND_NAMES[k] ?? words(k)} task`, EST.TASK_USD as Mutable, k, { hint: 'Typical cost, before the factors below', unit: '$', min: 0.01 }))
  for (const t of CLAUDE.tiers)
    out.push(num(`estimate.MODEL_FACTOR.${t}`, 'estimate', CLAUDE.names[t], EST.MODEL_FACTOR as Mutable, t, { hint: 'Model factor: times the typical cost', unit: '×', min: 0.01, step: 0.1 }))
  for (const e of EFFORTS)
    out.push(num(`estimate.EFFORT_FACTOR.${e}`, 'estimate', `${EFFORT_NAMES[e] ?? e} effort`, EST.EFFORT_FACTOR as Mutable, e, { hint: 'Effort factor: times the typical cost', unit: '×', min: 0.01, step: 0.1 }))
  const sizes: Record<string, string> = { S: 'Small', M: 'Medium', L: 'Large' }
  for (const s of ['S', 'M', 'L'])
    out.push(num(`estimate.SIZE_FACTOR.${s}`, 'estimate', `${sizes[s]} task`, EST.SIZE_FACTOR as Mutable, s, { hint: 'Size factor: times the typical cost', unit: '×', min: 0.01, step: 0.1 }))
  return out
}

const TOKEN_KINDS = { input: 'Input', cached: 'Cached', output: 'Output' } as const

function priceFields(): Field[] {
  const out: Field[] = []
  const add = (path: string, row: string, price: Mutable): void => {
    for (const [k, col] of Object.entries(TOKEN_KINDS)) out.push(num(`${path}.${k}`, 'prices', `${row}, ${k}`, price, k, { unit: '$', row, col, step: 0.1 }))
  }
  for (const p of OPENAI.prices) add(`models.OPENAI.prices.${p.name}`, p.name, p.price as unknown as Mutable)
  add('models.OPENAI.unknownPrice', 'Any other model', OPENAI.unknownPrice as unknown as Mutable)
  return out
}

function contextFields(): Field[] {
  const out = Object.keys(CLAUDE.contextWindow).map((m) =>
    num(`models.CLAUDE.contextWindow.${m}`, 'context', m, CLAUDE.contextWindow as Mutable, m, { hint: 'How much one session can hold', integer: true, min: 1000, step: 100_000 })
  )
  out.push(num('models.CLAUDE.defaultContextWindow', 'context', 'Any other model', CLAUDE as unknown as Mutable, 'defaultContextWindow', { hint: 'For a model not listed above', integer: true, min: 1000, step: 100_000 }))
  return out
}

/** Every field a person may change, in the order Settings shows them. */
export const FIELDS: readonly Field[] = [
  ...routeFields(),
  ...Object.keys(FIXED_MODELS).map(
    (job): Field => ({
      path: `models.FIXED_MODELS.${job}`,
      section: 'small-jobs',
      label: JOBS[job]?.[0] ?? words(job),
      hint: JOBS[job]?.[1],
      kind: 'model',
      get: () => (FIXED_MODELS as Mutable)[job] as string,
      set: (v) => {
        ;(FIXED_MODELS as Mutable)[job] = v
      }
    })
  ),
  num('router.BUDGET.tight', 'low-money', 'Think less below', BUDGET as unknown as Mutable, 'tight', {
    hint: 'Routine work lowers its effort when this much of the limit is left',
    unit: '% left',
    scale: 0.01,
    max: 1,
    step: 5
  }),
  num('router.BUDGET.veryTight', 'low-money', 'Cheaper model below', BUDGET as unknown as Mutable, 'veryTight', {
    hint: 'Routine work moves to a cheaper model. Planning and judging never do',
    unit: '% left',
    scale: 0.01,
    max: 1,
    step: 5
  }),
  ...limitFields(),
  ...estimateFields(),
  ...priceFields(),
  ...contextFields()
]

const BY_PATH = new Map(FIELDS.map((f) => [f.path, f]))

/** What config/ says, before any change: taken when this module first loads, before anything is applied. */
export const DEFAULTS: Readonly<Record<string, FieldValue>> = Object.fromEntries(FIELDS.map((f) => [f.path, f.get()]))

/** Why a value does not fit its field, or null when it does. */
export function problemWith(path: string, value: unknown): string | null {
  const f = BY_PATH.get(path)
  if (!f) return 'no such setting'
  if (f.kind === 'route') {
    const [m, e, extra] = typeof value === 'string' ? value.split('|') : []
    return tiers.includes(m) && efforts.includes(e) && extra === undefined ? null : 'not a model and effort'
  }
  if (f.kind === 'model') return typeof value === 'string' && tiers.includes(value) ? null : 'not a model'
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'not a number'
  if (f.integer && !Number.isInteger(value)) return 'must be a whole number'
  const scale = f.scale ?? 1
  const shown = (x: number): string => String(+(x / scale).toPrecision(6))
  if (f.min !== undefined && value < f.min) return `the lowest is ${shown(f.min)}`
  if (f.max !== undefined && value > f.max) return `the highest is ${shown(f.max)}`
  return null
}

/**
 * The changes that fit, and the ones that do not, with why. A change equal to the default is dropped: it changes
 * nothing, and leaving it out lets a later change of the default reach this person.
 */
export function checkOverrides(raw: unknown): { ok: Overrides; rejected: { path: string; why: string }[] } {
  const ok: Overrides = {}
  const rejected: { path: string; why: string }[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok, rejected }
  for (const [path, value] of Object.entries(raw as Record<string, unknown>)) {
    const why = problemWith(path, value)
    if (why) rejected.push({ path, why })
    else if (value !== DEFAULTS[path]) ok[path] = value as FieldValue
  }
  // Rules across fields: the run limit's floor below its default; "very tight" below "tight".
  const pick = (p: string): FieldValue => ok[p] ?? DEFAULTS[p]
  for (const [low, high, why] of CROSS_RULES) {
    if ((pick(low) as number) >= (pick(high) as number) && low in ok) {
      delete ok[low]
      rejected.push({ path: low, why })
    }
  }
  return { ok, rejected }
}

/** Two values that must stay in order: [the lower, the higher, why]. */
const CROSS_RULES: readonly [string, string, string][] = [
  ['limits.MONEY.minRunLimitUsd', 'limits.MONEY.defaultRunLimitUsd', 'must be below "A run may spend"'],
  ['router.BUDGET.veryTight', 'router.BUDGET.tight', 'must be below "Think less below"']
]

/** Why a whole set of changes breaks a rule across two values, by path: for marking it while it is edited. */
export function crossProblems(draft: Overrides): Record<string, string> {
  const pick = (p: string): FieldValue => draft[p] ?? DEFAULTS[p]
  const out: Record<string, string> = {}
  for (const [low, high, why] of CROSS_RULES) if ((pick(low) as number) >= (pick(high) as number)) out[low in draft ? low : high] = low in draft ? why : `must be above "${BY_PATH.get(low)!.label}"`
  return out
}

/** Applies the changes that fit over config/, in place. Run once, at start, before anything reads config/. */
export function applyOverrides(raw: unknown): { applied: Overrides; rejected: { path: string; why: string }[] } {
  const { ok, rejected } = checkOverrides(raw)
  for (const [path, value] of Object.entries(ok)) BY_PATH.get(path)!.set(value)
  return { applied: ok, rejected }
}

/** "Opus, High" for a route value. */
export function describeRouteValue(v: FieldValue): string {
  const [m, e] = String(v).split('|')
  return `${CLAUDE.names[m as keyof typeof CLAUDE.names] ?? m}, ${EFFORT_NAMES[e] ?? e}`
}
