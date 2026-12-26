// Knobs: the assumptions a plan rests on, written so a person can flip them.
//
// OVERVIEW.md lists them under "## Assumptions", one per line:
//
//   - A1 Currency: € | $ | £
//   - A2 Who uses it: just me | me and a partner (me and a partner needs A3 = synced)
//   - A3 Data: this browser | synced
//
// The first option is the one the plan is built on; the rest are real alternatives. A bracket says when
// choosing an option forces another knob. Lines without options are plain notes, not knobs. A "✓" before
// the id ("- ✓ A1 Currency: …") marks a knob the person settled themselves; the rest were assumed for them.
//
// PLAN.md items say which assumptions they rest on ("Rests on: A1, A3") and what they deliver of what
// was asked ("Covers: M1, D2", the must-haves in OVERVIEW and the signature moments in DIRECTION, in
// order). From those two lines alone the app can show what flipping a knob would touch, before any code.
import type { PlanTask } from './planGraph'

export interface KnobRule {
  /** The option of this knob that forces another one. */
  when: string
  knob: string
  value: string
}

export interface Knob {
  id: string
  name: string
  /** In the order written. The first is the one in use. */
  options: string[]
  value: string
  requires: KnobRule[]
  /** The person chose it ("✓"); otherwise it was assumed for them. */
  settled: boolean
  /** The line of OVERVIEW.md it sits on. */
  line: number
}

const KNOB_LINE = /^\s*[-*]\s+(✓\s*)?\**\s*(A\d+)\b[.:)]?\s*\**\s*([^:]+?)\s*\**\s*:\s*(.+)$/i
/** Where a "✓" goes on a list line that has none yet. */
const UNMARKED = /^(\s*[-*]\s+)(?!✓)/
const RULE = /^(.+?)\s+needs\s+(A\d+)\s*=\s*(.+)$/i

const clean = (s: string): string => s.replace(/\*\*|__|`/g, '').trim()

/** The lines under a `## heading` (any level), up to the next heading. */
function section(markdown: string, heading: RegExp): { lines: string[]; start: number } {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && heading.test(l.replace(/^#+\s*/, '')))
  if (start < 0) return { lines: [], start: -1 }
  const end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l))
  return { lines: lines.slice(start + 1, end < 0 ? undefined : end), start: start + 1 }
}

export function parseKnobs(overview: string): Knob[] {
  const { lines, start } = section(overview, /^assumptions\b/i)
  const knobs: Knob[] = []
  lines.forEach((raw, i) => {
    const m = KNOB_LINE.exec(raw)
    if (!m) return
    let body = m[4].trim()
    const requires: KnobRule[] = []
    // Brackets at the end hold the rules; any other bracket is part of an option.
    const tail = /\(([^()]*\bneeds\b[^()]*)\)\s*\.?\s*$/i.exec(body)
    if (tail) {
      body = body.slice(0, tail.index).trim()
      for (const part of tail[1].split(/;|,\s*(?=[^,]+\bneeds\b)/)) {
        const r = RULE.exec(part.trim())
        if (r) requires.push({ when: clean(r[1]).replace(/^(if|when)\s+/i, '').replace(/:$/, ''), knob: r[2].toUpperCase(), value: clean(r[3]).replace(/\.$/, '') })
      }
    }
    const options = body.split('|').map(clean).filter(Boolean)
    if (options.length < 2) return
    knobs.push({ id: m[2].toUpperCase(), name: clean(m[3]), options, value: options[0], requires, settled: Boolean(m[1]), line: start + i })
  })
  return knobs
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

export interface KnobChange {
  id: string
  name: string
  from: string
  to: string
}

/**
 * OVERVIEW.md with a knob set to another of its options, and any knob that option forces set too.
 * The chosen option moves to the front of its line; nothing else in the file changes. With `settle`,
 * the person chose it: each knob it changes is marked "✓".
 */
export function setKnob(overview: string, id: string, value: string, opts: { settle?: boolean } = {}): { text: string; changes: KnobChange[] } {
  const lines = overview.split(/\r?\n/)
  const changes: KnobChange[] = []
  const queue: { id: string; value: string }[] = [{ id, value }]
  for (let guard = 0; queue.length && guard < 20; guard++) {
    const next = queue.shift()!
    const knob = parseKnobs(lines.join('\n')).find((k) => k.id === next.id.toUpperCase())
    const option = knob?.options.find((o) => same(o, next.value))
    if (!knob || !option) continue
    const line = lines[knob.line]
    if (same(knob.value, option)) {
      // Already the choice: settling it only marks it as the person's.
      if (opts.settle) lines[knob.line] = line.replace(UNMARKED, '$1✓ ')
      continue
    }
    const colon = line.indexOf(':', line.search(new RegExp(`\\b${knob.id}\\b`, 'i')) + knob.id.length + knob.name.length)
    const rest = line.slice(colon + 1)
    const tail = /\s*\(([^()]*\bneeds\b[^()]*)\)\s*\.?\s*$/i.exec(rest)
    const ordered = [option, ...knob.options.filter((o) => o !== option)]
    const head = line.slice(0, colon + 1)
    lines[knob.line] = `${opts.settle ? head.replace(UNMARKED, '$1✓ ') : head} ${ordered.join(' | ')}${tail ? tail[0] : ''}`
    changes.push({ id: knob.id, name: knob.name, from: knob.value, to: option })
    for (const r of knob.requires) if (same(r.when, option)) queue.push({ id: r.knob, value: r.value })
  }
  return { text: lines.join(overview.includes('\r\n') ? '\r\n' : '\n'), changes }
}

/** The numbered items of a list under a heading: the must-haves are M1, M2 … in this order. */
export function listItems(markdown: string, heading: RegExp): string[] {
  const items: string[] = []
  for (const line of section(markdown, heading).lines) {
    const m = /^(?:\d+[.)]|[-*+])\s+(.*)$/.exec(line)
    if (m) items.push(clean(m[1]))
  }
  return items
}

/** What each `Covers:` reference stands for, in the person's own words. */
export function askedFor(overview: string, direction: string): Record<string, string> {
  const out: Record<string, string> = {}
  listItems(overview, /^must-haves?\b/i).forEach((t, i) => (out[`M${i + 1}`] = t))
  listItems(direction, /^signature moments?\b/i).forEach((t, i) => (out[`D${i + 1}`] = t))
  return out
}

export interface Radius {
  /** Items that rest on a changed knob. */
  direct: string[]
  /** Items that build on those, and may change with them. */
  downstream: string[]
}

/** What flipping these knobs would touch: the items resting on them, and everything that builds on those. */
export function blastRadius(tasks: readonly PlanTask[], knobIds: readonly string[]): Radius {
  const ids = new Set(knobIds.map((k) => k.toUpperCase()))
  const direct = tasks.filter((t) => (t.restsOn ?? []).some((r) => ids.has(r))).map((t) => t.id)
  const hit = new Set(direct)
  const downstream: string[] = []
  for (let grew = true; grew; ) {
    grew = false
    for (const t of tasks) {
      if (hit.has(t.id) || !(t.needs ?? []).some((n) => hit.has(n))) continue
      hit.add(t.id)
      downstream.push(t.id)
      grew = true
    }
  }
  return { direct, downstream }
}
