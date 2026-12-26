// The person's goals, and which goal each plan item serves. Pure: the goal board,
// the plan map and the tests share one reading.
//
// A goal is something the person asked for: a must-have in OVERVIEW.md (M1, M2 …)
// or a signature moment in DIRECTION.md (D1, D2 …). Signature moments are taste:
// how it looks and feels, which only the person can judge.
//
// After the plan's first item (the foundation), every item covers exactly one goal,
// so each goal can have its own row. An item that covers several goals is shown
// under the foundation, and one that covers none is other work.
import { askedFor } from './knobs'
import { parsePlan, removeTask, type PlanTask } from './planGraph'
import type { PlanRunState } from './planRun'

export interface Goal {
  /** M1, M2 … or D1, D2 …, as the plan's `Covers:` lines name them. */
  id: string
  /** In the person's own words. */
  text: string
  /** A signature moment: how it looks and feels, judged by the person. */
  taste: boolean
  /** The person dropped it. It keeps its line (ids are positions), struck through. */
  dropped?: boolean
  /** Taste the person looked at in the built app and kept as it is. */
  kept?: boolean
}

/** Where an item belongs on the goal board: a goal's id, the foundation, or other work. */
export type GoalSlot = string | 'foundation' | 'other'

const DROPPED = /\s*\(dropped\)\s*$/i
const KEPT = /\s*\(kept by you\)\s*$/i

/** The goals in the order the plan documents list them: must-haves, then signature moments. */
export function goalsOf(overview: string, direction: string): Goal[] {
  return Object.entries(askedFor(overview, direction)).map(([id, raw]) => {
    const dropped = DROPPED.test(raw)
    const kept = KEPT.test(raw)
    const text = raw.replace(DROPPED, '').replace(KEPT, '').replace(/~~/g, '').trim()
    return { id, text, taste: id.startsWith('D'), ...(dropped ? { dropped } : {}), ...(kept ? { kept } : {}) }
  })
}

const MUST_HAVES = /^must-haves?\b/i
const MOMENTS = /^signature moments?\b/i
const LIST_ITEM = /^(\s*)(\d+[.)]|[-*+])(\s+)(.*)$/

/** The top-level list items under a heading: their line numbers, in order. */
function listLines(lines: readonly string[], heading: RegExp): { items: number[]; start: number; end: number } {
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && heading.test(l.replace(/^#+\s*/, '')))
  if (start < 0) return { items: [], start: -1, end: -1 }
  let end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l))
  if (end < 0) end = lines.length
  const items: number[] = []
  for (let i = start + 1; i < end; i++) {
    const m = LIST_ITEM.exec(lines[i])
    if (m && !m[1]) items.push(i)
  }
  return { items, start, end }
}

/** Adds a must-have at the end of the list, so no other goal's id moves. Returns its id. */
export function addMustHave(overview: string, text: string): { text: string; id: string } {
  const eol = overview.includes('\r\n') ? '\r\n' : '\n'
  const words = text.replace(/\s+/g, ' ').trim()
  const lines = overview.split(/\r?\n/)
  const { items, start, end } = listLines(lines, MUST_HAVES)
  const id = `M${items.length + 1}`
  if (start < 0) {
    const tail = lines.at(-1)?.trim() ? [''] : []
    return { text: [...lines, ...tail, '## Must-haves', '', `1. ${words}`, ''].join(eol), id }
  }
  const last = items.at(-1)
  const numbered = last === undefined || /^\d/.test(LIST_ITEM.exec(lines[last])![2])
  const line = numbered ? `${items.length + 1}. ${words}` : `- ${words}`
  // After the last item and anything wrapped under it, before the blank lines that end the section.
  let at = last === undefined ? start + 1 : last + 1
  while (at < end && lines[at].trim() && !LIST_ITEM.exec(lines[at])) at++
  if (last === undefined) {
    lines.splice(at, 0, '', line)
  } else {
    lines.splice(at, 0, line)
  }
  return { text: lines.join(eol), id }
}

/** Strikes a goal through and marks it dropped, keeping its line so the ids after it stay. */
export function markDropped(markdown: string, id: string): string {
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const lines = markdown.split(/\r?\n/)
  const { items } = listLines(lines, id.startsWith('D') ? MOMENTS : MUST_HAVES)
  const n = Number(id.slice(1)) - 1
  const at = items[n]
  if (at === undefined) return markdown
  const m = LIST_ITEM.exec(lines[at])!
  if (DROPPED.test(m[4])) return markdown
  lines[at] = `${m[1]}${m[2]}${m[3]}~~${m[4].trim()}~~ (dropped)`
  return lines.join(eol)
}

/** Marks taste the person looked at and kept: the line says so, for the person and for every agent that reads it. */
export function markKept(markdown: string, id: string): string {
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const lines = markdown.split(/\r?\n/)
  const { items } = listLines(lines, id.startsWith('D') ? MOMENTS : MUST_HAVES)
  const at = items[Number(id.slice(1)) - 1]
  if (at === undefined) return markdown
  const m = LIST_ITEM.exec(lines[at])!
  if (KEPT.test(m[4]) || DROPPED.test(m[4])) return markdown
  lines[at] = `${m[1]}${m[2]}${m[3]}${m[4].trim()} (kept by you)`
  return lines.join(eol)
}

/** Dropping a goal: it is struck through where it is written, and its own items that have not started leave the plan.
 *  Built work stays, and so does an item it shares with other goals. */
export function dropGoal(
  docs: { overview: string; direction: string; plan: string },
  id: string,
  started: ReadonlySet<string>
): { overview: string; direction: string; plan: string; removed: string[] } {
  const taste = id.startsWith('D')
  const overview = taste ? docs.overview : markDropped(docs.overview, id)
  const direction = taste ? markDropped(docs.direction, id) : docs.direction
  const removed = parsePlan(docs.plan)
    .filter((t) => !t.done && !started.has(t.id) && goalOf(t) === id)
    .map((t) => t.id)
  let plan = docs.plan
  for (const r of removed) plan = removeTask(plan, r)
  return { overview, direction, plan, removed }
}

/**
 * A goal as the board names it: a few words, not the whole paragraph. Plans write goals as "Name: what it does",
 * so the name is what comes before the colon; otherwise the first sentence, or the first words when that is long.
 */
export function goalName(text: string): string {
  const plain = text.replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim()
  const head = /^(.{2,48}?)(?::\s| [—–] )/.exec(plain)?.[1]
  if (head) return head.trim()
  const sentence = /^(.{2,60}?)[.!?](\s|$)/.exec(plain)?.[1]
  if (sentence) return sentence.trim()
  if (plain.length <= 60) return plain
  const cut = plain.slice(0, 50)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : 50).replace(/[,;:]$/, '')}…`
}

/**
 * What a goal means, in one plain line: the first sentence after its name, without the numbers and code
 * a plan keeps for the builders ("Ticking a to-do draws a hand-made ink line through the text"). Empty
 * when the goal is only a name.
 */
export function goalSummary(text: string): string {
  const plain = text
    .replace(/\(kept by you\)|\(dropped\)/gi, '')
    .replace(/\*\*|__|`|~~/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const head = /^(.{2,48}?)(?::\s| [—–] )/.exec(plain)
  const rest = head ? plain.slice(head[0].length) : ''
  if (!rest) return ''
  // The first sentence, without any parenthesis, and up to the first "over 250 ms"-style detail.
  let line = (/^(.+?[.!?])(\s|$)/.exec(rest)?.[1] ?? rest).replace(/\s*\([^)]*\)/g, '').replace(/[.!?]$/, '')
  line = line.replace(/\s+(in|over|within|for) \d[\d.,]*\s*(ms|s|px|%)\b.*$/i, '')
  line = line.charAt(0).toUpperCase() + line.slice(1)
  if (line.length <= 90) return line
  const cut = line.slice(0, 84)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : 84).replace(/[,;:]$/, '')}…`
}

/** Which row an item goes in. Several goals: the foundation. None, or no `Covers:` line: other work. */
export function goalOf(task: Pick<PlanTask, 'covers'>): GoalSlot {
  const covers = task.covers ?? []
  if (covers.length === 1) return covers[0]
  return covers.length > 1 ? 'foundation' : 'other'
}

/** Open items after the first that cover more than one goal, so they cannot have a goal's row. Fixes from trying the
 *  result out are left alone: they are written by an agent, not by the person or the planner. */
export function mixedItems(tasks: readonly PlanTask[]): PlanTask[] {
  return tasks.slice(1).filter((t) => !t.done && t.polishRound === undefined && (t.covers ?? []).length > 1)
}

/** One line about mixed items for the plan's status, or '' when every item has its own goal. */
export function mixedNote(tasks: readonly PlanTask[]): string {
  const mixed = mixedItems(tasks)
  if (!mixed.length) return ''
  if (mixed.length === 1) {
    const t = mixed[0]
    return `Task ${t.id} covers ${joinAnd(t.covers ?? [])}, so it shows under Foundation. Split it to give each goal its own row.`
  }
  return `Tasks ${joinAnd(mixed.map((t) => t.id))} each cover several goals, so they show under Foundation.`
}

function joinAnd(xs: readonly string[]): string {
  return xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`
}

/** The tasks that deliver a goal: its own, or, when only the foundation builds it, the foundation tasks that cover it. */
export function deliverersOf(goal: string, tasks: readonly PlanTask[]): { tasks: PlanTask[]; foundation: boolean } {
  const own = tasks.filter((t) => goalOf(t) === goal)
  if (own.length) return { tasks: own, foundation: false }
  return { tasks: tasks.filter((t) => goalOf(t) === 'foundation' && (t.covers ?? []).includes(goal)), foundation: true }
}

/**
 * The next goal to check on its own: one that is not taste (the person judges that), whose tasks have all landed,
 * that has not been checked since its last task landed, and that a one-goal look has not already started from.
 * Goals only the foundation builds are ready together when it lands, and are checked together in one look (`also`).
 */
export function goalToCheck(
  goals: readonly Goal[],
  tasks: readonly PlanTask[],
  run: Pick<PlanRunState, 'tasks' | 'qa' | 'goalLooked'>
): { goal: string; sig: string; also?: string[] } | null {
  const landed = new Set(run.tasks.filter((t) => t.status === 'landed').map((t) => t.key))
  const ready = (g: Goal): { sig: string; foundation: boolean } | null => {
    if (g.dropped || g.taste) return null
    const d = deliverersOf(g.id, tasks)
    if (!d.tasks.length || !d.tasks.every((t) => t.done || landed.has(t.key))) return null
    const sig = d.tasks
      .map((t) => t.key)
      .sort()
      .join('|')
    if (run.goalLooked?.[g.id] === sig) return null
    const seen = new Set(run.qa?.checkedLanded?.[g.id] ?? [])
    if (run.qa?.checks?.[g.id] && d.tasks.every((t) => seen.has(t.key))) return null
    return { sig, foundation: d.foundation }
  }
  for (const [i, g] of goals.entries()) {
    const r = ready(g)
    if (!r) continue
    const also = r.foundation ? goals.slice(i + 1).filter((o) => ready(o)?.foundation).map((o) => o.id) : []
    return { goal: g.id, sig: r.sig, ...(also.length ? { also } : {}) }
  }
  return null
}
