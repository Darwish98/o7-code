// The pure half of the planning interview: what state it keeps, how an agent's
// structured turn is validated and merged into that state (never trusted as
// given), when the plan counts as buildable, and how the answers compile into
// the planning/ package. No I/O here, so it is all directly testable.
import { parseKnobs, setKnob, type Knob } from './knobs'
import { PLAN_TEMPLATE, planDoc, type PlanDocId } from './planTemplate'

export type SectionStatus = 'empty' | 'partial' | 'ready'

export interface SectionState {
  /** `${doc}/${section}`, e.g. `overview/goal`. */
  key: string
  doc: PlanDocId
  id: string
  title: string
  required: boolean
  status: SectionStatus
  /** Markdown, as it will appear in the document. */
  content: string
  /** The person wrote or changed this; the agent may not overwrite it. */
  edited: boolean
}

/** A small picture of an option, drawn by the app from these numbers. */
export type OptionPreview =
  /** Boxes on a 12 by 8 grid: a screen layout. */
  | { kind: 'layout'; blocks: { x: number; y: number; w: number; h: number; label: string }[] }
  /** A look: up to six colours. */
  | { kind: 'palette'; colors: string[] }
  /** A sequence: what happens, in order. */
  | { kind: 'flow'; steps: string[] }

export interface InterviewOption {
  label: string
  detail: string
  recommended: boolean
  preview?: OptionPreview
}

export interface InterviewMessage {
  role: 'agent' | 'user'
  text: string
  /** Only on an agent message: choices it proposes for the decision it is asking about. */
  options?: InterviewOption[]
}

export type InterviewStatus =
  /** Waiting for the person's answer. */
  | 'asking'
  /** A turn is running. */
  | 'working'
  /** Every required section is filled: buildable. The person can still keep going. */
  | 'ready'
  /** Ended early (budget, turn limit, cancelled, a failed turn): what exists can still be previewed and written. */
  | 'stopped'
  /** The package was written. */
  | 'finished'

export interface InterviewState {
  id: string
  projectId: string
  status: InterviewStatus
  messages: InterviewMessage[]
  sections: SectionState[]
  assumptions: string[]
  /**
   * Assumptions the person settled themselves (see settleKey): kept, or changed to what they chose. The
   * interviewer may not change or bring them back. Every other assumption is still a guess.
   */
  settled?: string[]
  /** What the person picked from the options offered, kept word for word for the plan. */
  choices: string[]
  spentUsd: number
  capUsd: number
  turns: number
  maxTurns: number
  /** 0..1: share of required sections that are ready. Computed here, never reported by the agent. */
  readiness: number
  /** Every required section is ready. Computed here: the agent saying "done" is not enough. */
  buildable: boolean
  /** Why the last turn failed or the interview stopped, if it did. */
  error?: string
  /** The lead planner has laid the plan out from everything said: what the person reviews is that plan. */
  planned?: boolean
}

export const sectionKey = (doc: PlanDocId, id: string): string => `${doc}/${id}`

export function emptySections(): SectionState[] {
  return PLAN_TEMPLATE.flatMap((d) =>
    d.sections.map((s) => ({ key: sectionKey(d.id, s.id), doc: d.id, id: s.id, title: s.title, required: s.required, status: 'empty' as SectionStatus, content: '', edited: false }))
  )
}

export function readinessOf(sections: readonly SectionState[]): { readiness: number; buildable: boolean } {
  const req = sections.filter((s) => s.required)
  const ready = req.filter((s) => s.status === 'ready').length
  return { readiness: req.length ? ready / req.length : 1, buildable: ready === req.length }
}

// --- the agent's turn ----------------------------------------------------------

export interface AgentTurn {
  message: string
  options: InterviewOption[]
  sections: { key: string; status: SectionStatus; content: string }[]
  assumptions: string[]
}

const MAX_SECTION_CHARS = 12_000
const MAX_MESSAGE_CHARS = 4_000

/** The contract handed to `--json-schema`. Deliberately loose on optional parts. */
export const TURN_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    message: { type: 'string', description: 'What you say to the person: usually one question.' },
    options: {
      type: 'array',
      description: 'Optional: 2-3 choices for the decision you are asking about.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          detail: { type: 'string' },
          recommended: { type: 'boolean' },
          preview: {
            type: 'object',
            description: 'Only where a picture helps choose. Either {kind:"layout",blocks:[{x,y,w,h,label}]} on a 12x8 grid, each label one or two words and at most 12 characters, {kind:"palette",colors:["#rrggbb"]}, or {kind:"flow",steps:["..."]}.'
          }
        },
        required: ['label']
      }
    },
    sections: {
      type: 'array',
      description: 'Only the plan sections that changed this turn, each with its full updated markdown.',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'e.g. overview/goal' },
          status: { type: 'string', enum: ['empty', 'partial', 'ready'] },
          content: { type: 'string' }
        },
        required: ['key', 'status', 'content']
      }
    },
    assumptions: { type: 'array', items: { type: 'string' }, description: 'Assumptions you are making, in full, so they can be corrected.' }
  },
  required: ['message', 'sections']
})

const STATUSES: readonly string[] = ['empty', 'partial', 'ready']

const HEX = /^#[0-9a-fA-F]{6}$/
const clamp = (n: unknown, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.round(Number(n) || 0)))

/** A malformed picture is dropped, never guessed at: the option still works without it. */
export function parsePreview(raw: unknown): OptionPreview | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  if (r.kind === 'palette' && Array.isArray(r.colors)) {
    const colors = [...new Set(r.colors.filter((c): c is string => typeof c === 'string' && HEX.test(c)))].slice(0, 6)
    return colors.length >= 2 ? { kind: 'palette', colors } : undefined
  }
  if (r.kind === 'flow' && Array.isArray(r.steps)) {
    const steps = r.steps.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().slice(0, 28)).slice(0, 5)
    return steps.length >= 2 ? { kind: 'flow', steps } : undefined
  }
  if (r.kind === 'layout' && Array.isArray(r.blocks)) {
    const blocks = r.blocks
      .filter((b): b is Record<string, unknown> => Boolean(b) && typeof b === 'object')
      .slice(0, 8)
      .map((b) => {
        const x = clamp(b.x, 0, 11)
        const y = clamp(b.y, 0, 7)
        return { x, y, w: clamp(b.w, 1, 12 - x), h: clamp(b.h, 1, 8 - y), label: typeof b.label === 'string' ? b.label.trim().slice(0, 14) : '' }
      })
    return blocks.length ? { kind: 'layout', blocks } : undefined
  }
  return undefined
}

/** Validates what the agent sent. Anything malformed is rejected or dropped,
 *  never guessed at: a plan built on a misread turn is worse than a retry. */
export function parseTurn(raw: unknown, known: ReadonlySet<string>): { ok: true; turn: AgentTurn } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'The interviewer sent no structured answer.' }
  const o = raw as Record<string, unknown>
  const message = typeof o.message === 'string' ? o.message.trim().slice(0, MAX_MESSAGE_CHARS) : ''
  if (!message) return { ok: false, error: 'The interviewer sent an empty message.' }

  const options: InterviewOption[] = []
  if (Array.isArray(o.options)) {
    for (const x of o.options.slice(0, 4)) {
      if (!x || typeof x !== 'object') continue
      const r = x as Record<string, unknown>
      const label = typeof r.label === 'string' ? r.label.trim().slice(0, 200) : ''
      if (!label) continue
      const preview = parsePreview(r.preview)
      options.push({ label, detail: typeof r.detail === 'string' ? r.detail.trim().slice(0, 600) : '', recommended: r.recommended === true, ...(preview ? { preview } : {}) })
    }
  }

  const sections: AgentTurn['sections'] = []
  if (Array.isArray(o.sections)) {
    for (const x of o.sections) {
      if (!x || typeof x !== 'object') continue
      const r = x as Record<string, unknown>
      if (typeof r.key !== 'string' || !known.has(r.key)) continue
      const content = typeof r.content === 'string' ? r.content.trim().slice(0, MAX_SECTION_CHARS) : ''
      let status = typeof r.status === 'string' && STATUSES.includes(r.status) ? (r.status as SectionStatus) : 'partial'
      // "ready" with nothing written is not ready.
      if (!content) status = 'empty'
      else if (status === 'empty') status = 'partial'
      sections.push({ key: r.key, status, content })
    }
  }

  const assumptions = Array.isArray(o.assumptions)
    ? o.assumptions.filter((a): a is string => typeof a === 'string' && !!a.trim()).map((a) => a.trim().slice(0, 500)).slice(0, 30)
    : []
  return { ok: true, turn: { message, options, sections, assumptions } }
}

/** Folds a validated turn into the state. A section the person edited keeps
 *  their text; the agent's version of it is dropped. So is its version of an
 *  assumption the person settled: a knob they chose, or a guess they replaced. */
export function applyTurn(sections: readonly SectionState[], assumptions: readonly string[], turn: AgentTurn, settled: readonly string[] = []): { sections: SectionState[]; assumptions: string[] } {
  const next = sections.map((s) => ({ ...s }))
  for (const u of turn.sections) {
    const s = next.find((x) => x.key === u.key)
    if (!s || s.edited) continue
    s.status = u.status
    s.content = u.content
  }
  return { sections: next, assumptions: mergeAssumptions(assumptions, turn.assumptions, settled) }
}

/** An assumption's number, however it is written: "A2 …", "✓ A2 …", "- **A2 …**". */
const assumptionId = (a: string): string | null => /^(A\d+)\b/i.exec(plainAssumption(a))?.[1].toUpperCase() ?? null
/** Its words, without a list dash, a "✓" or markdown emphasis. */
const plainAssumption = (a: string): string => a.replace(/[*_`]/g, '').replace(/^\s*(?:-\s+)?(?:✓\s*)?/, '').trim()
/** What it is about: "Platform" in "A1 Platform: …". Null for a plain sentence. */
const assumptionTopic = (a: string): string | null => (assumptionId(a) && /^A\d+[.:)]?\s*([^:]+?)\s*:/i.exec(plainAssumption(a))?.[1].toLowerCase()) || null

/** Two lines about the same thing: the same number, the same topic under another number, or the same words. */
function sameAssumption(a: string, b: string): boolean {
  const [x, y] = [assumptionId(a), assumptionId(b)]
  if (x && y) return x === y || (assumptionTopic(a) !== null && assumptionTopic(a) === assumptionTopic(b))
  if (x || y) return false
  const words = (s: string): string => settleKey(s).replace(/^-\s+/, '').replace(/[.\s]+$/, '')
  return words(a) === words(b)
}

/**
 * What the interviewer said this turn, folded into the list: each thing is on it once, in the place it was first
 * said. It says an assumption again when it corrects it, and with a "✓" when the person picks it, so the later
 * line takes the earlier one's place. One the person settled in the list keeps what they settled.
 */
export function mergeAssumptions(list: readonly string[], said: readonly string[], settled: readonly string[] = []): string[] {
  const merged: string[] = []
  const add = (a: string): void => {
    const at = merged.findIndex((m) => sameAssumption(m, a))
    if (at < 0) return void merged.push(a)
    const was = merged[at]
    // Under a new number it is still the one the plan's items name by the old number.
    const [from, to] = [assumptionId(a), assumptionId(was)]
    let next = from && to && from !== to ? a.replace(new RegExp(`\\b${from}\\b`, 'i'), to) : a
    // A "✓" stays when the same choice is said again without one.
    if (/^\s*✓/.test(was) && !/^\s*✓/.test(next) && settleKey(was) === settleKey(next)) next = `✓ ${next.trim()}`
    merged[at] = next
  }
  list.forEach(add)
  const pinned = new Set(settled)
  for (const a of said) {
    const at = merged.find((m) => sameAssumption(m, a))
    const id = (at && assumptionId(at)) ?? assumptionId(a)
    if (id ? settled.some((k) => k.startsWith(`${id}=`)) : pinned.has(settleKey(a))) continue
    add(a)
  }
  return merged
}

/** The person's own edit of a section: it counts as ready and the agent may not overwrite it. */
export function editSection(sections: readonly SectionState[], key: string, text: string): SectionState[] | null {
  if (!sections.some((s) => s.key === key)) return null
  const content = text.trim().slice(0, MAX_SECTION_CHARS)
  return sections.map((s) => (s.key === key ? { ...s, content, status: content ? 'ready' : 'empty', edited: content !== '' } : s))
}

// --- settling assumptions --------------------------------------------------------

/** An assumption line as a knob, when it has real alternatives ("A1 Currency: € | $ | £"). */
export function assumptionKnob(a: string): Knob | null {
  return parseKnobs(`## Assumptions\n- ${a.replace(/\s*\n\s*/g, ' ')}`)[0] ?? null
}

/**
 * What the person settled about an assumption. A knob by its id and the option in use, so a knob the
 * interviewer later sets to something else is a guess again; anything else by its words.
 */
export function settleKey(a: string): string {
  const knob = assumptionKnob(a)
  if (knob) return `${knob.id}=${knob.value.toLowerCase()}`
  return a.replace(/[*_`]/g, '').replace(/^\s*✓\s*/, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/** The assumptions that are still the interviewer's guesses. */
export function guessesOf(assumptions: readonly string[], settled: readonly string[] = []): string[] {
  const mine = new Set(settled)
  // "✓": the interviewer wrote down that the person picked or confirmed it.
  return assumptions.filter((a) => !/^\s*✓/.test(a) && !mine.has(settleKey(a)))
}

export type AssumptionChange =
  /** As assumed: now it is the person's decision. */
  | { assumption: string; keep: true }
  /** Another of a knob's options. */
  | { assumption: string; option: string }
  /** In the person's own words, instead of what was assumed. */
  | { assumption: string; text: string }

export const MAX_CHANGE_CHARS = 500

/** What the window sent, as changes: anything malformed is dropped. */
export function parseChanges(raw: unknown): AssumptionChange[] {
  if (!Array.isArray(raw)) return []
  const out: AssumptionChange[] = []
  for (const x of raw.slice(0, 50)) {
    if (!x || typeof x !== 'object') continue
    const r = x as Record<string, unknown>
    if (typeof r.assumption !== 'string' || !r.assumption || r.assumption.length > 2_000) continue
    if (typeof r.text === 'string' && r.text.trim()) out.push({ assumption: r.assumption, text: r.text.slice(0, MAX_CHANGE_CHARS) })
    else if (typeof r.option === 'string' && r.option.trim()) out.push({ assumption: r.assumption, option: r.option.slice(0, 200) })
    else if (r.keep === true) out.push({ assumption: r.assumption, keep: true })
  }
  return out
}

/**
 * Applies what the person settled, with no model: kept assumptions are marked theirs, a knob moves to
 * the option they chose (and any knob it forces), and an assumption they rewrote is replaced by their
 * words, which join their decisions. `said` lists what the plan must now be changed for; keeps need nothing.
 */
export function reviseAssumptions(
  s: { assumptions: readonly string[]; settled?: readonly string[]; choices: readonly string[] },
  changes: readonly AssumptionChange[]
): { assumptions: string[]; settled: string[]; choices: string[]; said: string[] } {
  let assumptions = [...s.assumptions]
  const settled = new Set(s.settled ?? [])
  const choices = [...s.choices]
  const said: string[] = []
  const choose = (c: string): void => {
    if (!choices.includes(c)) choices.push(c)
  }
  /** Settles a knob at a value, forgetting any value it was settled at before. */
  const settleKnob = (id: string, value: string): void => {
    for (const k of [...settled]) if (k.startsWith(`${id}=`)) settled.delete(k)
    settled.add(`${id}=${value.toLowerCase()}`)
  }
  for (const c of changes) {
    const a = assumptions.find((x) => x === c.assumption)
    if (!a) continue
    const knob = assumptionKnob(a)
    if ('text' in c) {
      const text = c.text.replace(/\s+/g, ' ').trim().slice(0, MAX_CHANGE_CHARS)
      if (!text) continue
      assumptions = assumptions.filter((x) => x !== a)
      // Its words stay settled, so the interviewer cannot bring the guess back; a knob's id too.
      settled.add(settleKey(a))
      if (knob) settleKnob(knob.id, `(replaced) ${text}`)
      const what = knob ? `${knob.name} (${knob.id})` : `"${a.replace(/\s+/g, ' ').trim()}"`
      choose(`${knob ? `${knob.name}: ` : ''}**${text}**`)
      said.push(`Instead of ${what}: ${text}`)
      continue
    }
    if ('option' in c && knob && knob.value.toLowerCase() !== c.option.trim().toLowerCase()) {
      // setKnob works on a document: the list as OVERVIEW's Assumptions section, one line per assumption.
      const doc = ['## Assumptions', ...assumptions.map((x) => `- ${x.replace(/\s*\n\s*/g, ' ')}`)].join('\n')
      const { text, changes: moved } = setKnob(doc, knob.id, c.option)
      if (!moved.length) continue
      const lines = text.split('\n').slice(1)
      assumptions = assumptions.map((x, i) => (lines[i] === `- ${x.replace(/\s*\n\s*/g, ' ')}` ? x : lines[i].replace(/^- /, '')))
      for (const m of moved) {
        settleKnob(m.id, m.to)
        choose(`${m.name}: **${m.to}**`)
        said.push(`${m.id} ${m.name}: "${m.to}" instead of "${m.from}"`)
      }
      continue
    }
    // Kept as assumed (or a knob set to the option it already had).
    if (knob) settleKnob(knob.id, knob.value)
    else settled.add(settleKey(a))
  }
  return { assumptions, settled: [...settled], choices, said }
}

// --- the package ---------------------------------------------------------------

export interface PackageFile {
  path: string
  content: string
}

const NOT_DECIDED = '_Not decided yet - the interview ended before this was settled._'

/** Compiles the interview into the planning/ files. Deterministic, so the
 *  preview the person approves is exactly what is written. */
/** A section's text without a heading at its top that repeats the section's name: an agent may write one, and the document adds its own. */
export function withoutOwnHeading(content: string, title: string): string {
  const lines = content.replace(/^\s+/, '').split('\n')
  const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(lines[0] ?? '')
  return m && m[1].trim().toLowerCase() === title.trim().toLowerCase() ? lines.slice(1).join('\n').trim() : content
}

/**
 * What makes two assumption lines the same: their id ("A5") when they have one, else their words. Markdown
 * emphasis is not part of it: the planner writes "**A3 Keyboard mapping:**" for the same A3.
 */
const assumptionKey = (line: string): string => {
  const plain = line.replace(/[*_`]/g, '').replace(/^\s*✓\s*/, '').trim()
  return /^(A\d+)\b/.exec(plain)?.[1] ?? plain.toLowerCase()
}

/** "(chosen)" or "(chosen; a detail)": an agent's way of saying the person picked it. The "✓" says that instead. */
const CHOSEN = /\s*\((?:chosen|picked|your choice|you chose)\s*(?:[;:,–—-]\s*([^()]*?))?\s*\)/gi

/** Settled words compared loosely: a detail added in brackets, emphasis or end punctuation is not a different choice. */
const loose = (s: string): string =>
  s
    .replace(/\([^()]*\)/g, ' ')
    .replace(/[*_`"“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;:,]+$/, '')
    .toLowerCase()
const alike = (a: string, b: string): boolean => {
  const x = loose(a)
  const y = loose(b)
  if (!x || !y) return false
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)))
}

/** A choice from a question ("Filter: **several tags combined**", or the question then the pick) that picked this knob's option. */
function pickedKnob(choice: string, knob: Knob): boolean {
  const picks = [...choice.matchAll(/\*\*(.+?)\*\*/g)]
  const label = picks.at(-1)?.[1]
  if (!label || !alike(label, knob.value)) return false
  const named = /^([^:*]{1,60}):\s*\*\*/.exec(choice)
  return !named || alike(named[1], knob.name)
}

/**
 * An assumption line with "✓" when the person settled it: they ticked it (by its id and the option in use, however
 * the planner worded it since), picked that option when asked, or an agent wrote that they chose it.
 */
export function markSettled(line: string, settled: readonly string[], choices: readonly string[] = []): string {
  const m = /^(\s*[-*]\s+)(✓\s*)?([\s\S]*)$/.exec(line)
  if (!m) return line
  let said = false
  const text = m[3].replace(CHOSEN, (_: string, more: string | undefined) => {
    said = true
    return more?.trim() ? ` (${more.trim()})` : ''
  })
  if (!text.trim()) return line
  let mine = Boolean(m[2]) || said
  if (!mine) {
    const knob = assumptionKnob(text)
    mine = knob
      ? settled.some((k) => k.startsWith(`${knob.id}=`) && alike(k.slice(knob.id.length + 1), knob.value)) || choices.some((c) => pickedKnob(c, knob))
      : settled.includes(settleKey(text))
  }
  return `${m[1]}${mine ? '✓ ' : ''}${text}`
}

export function compilePackage(
  sections: readonly SectionState[],
  assumptions: readonly string[],
  projectName: string,
  choices: readonly string[] = [],
  settled: readonly string[] = []
): { files: PackageFile[]; warnings: string[] } {
  const files: PackageFile[] = []
  const warnings: string[] = []
  for (const doc of PLAN_TEMPLATE) {
    const mine = sections.filter((s) => s.doc === doc.id)
    // The design doc is skipped when nothing was said about the mechanism: a
    // small idea has no design to write down.
    if (doc.id === 'design' && mine.every((s) => !s.content)) continue
    const parts: string[] = [`# ${projectName ? `${projectName} - ` : ''}${doc.title}`, '', doc.purpose, '']
    for (const s of mine) {
      let body = withoutOwnHeading(s.content, s.title)
      if (doc.id === 'overview' && s.id === 'assumptions') {
        // "✓": the person settled it. The plan map reads the same mark on a knob. An agent may write the list into
        // the section itself, so its lines are marked too, and only what it does not list is added.
        body = body
          .split('\n')
          .map((l) => markSettled(l, settled, choices))
          .join('\n')
        const said = new Set(body.split('\n').map((l) => assumptionKey(l.replace(/^\s*[-*]\s*/, ''))))
        const list = assumptions
          .filter((a) => !said.has(assumptionKey(a)))
          .map((a) => markSettled(`- ${a}`, settled, choices))
          .join('\n')
        body = [body, list].filter(Boolean).join('\n\n')
      }
      if (!body) {
        if (!s.required) continue
        warnings.push(`${planDoc(doc.id).title}: "${s.title}" was never settled.`)
        body = NOT_DECIDED
      }
      parts.push(`## ${s.title}`, '', body, '')
    }
    if (doc.id === 'overview' && choices.length) parts.push('## Decisions you made', '', ...choices.map((c) => `- ${c}`), '')
    files.push({ path: doc.file, content: `${parts.join('\n').trimEnd()}\n` })
  }
  return { files, warnings }
}

/** The option an answer picked, if it picked one: `label` or `label - detail`, as the picker sends it. */
export function pickedOption(options: readonly InterviewOption[] | undefined, answer: string): InterviewOption | null {
  const text = answer.trim()
  return (options ?? []).find((o) => text === o.label || text.startsWith(`${o.label} - `)) ?? null
}
