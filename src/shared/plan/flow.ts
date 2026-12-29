import type { Stack } from './stack'

/**
 * The plan as a line you follow from left to right, like a metro map. A task is a stop; what it finishes for the
 * person is written under it, so no line has to run on to say so. Lines only join a task to what it builds on, or to
 * the one whose turn comes before it. They are level wherever words stand and bend only in the gaps between steps, so
 * a line never crosses a name.
 *
 * Pure layout: where each task stands, and the path of each line.
 */

export interface FlowNode {
  id: string
  x: number
  y: number
  /** From 1, at the left. */
  step: number
  /** Its ring's radius: a stop that serves many goals is a bigger one. */
  r: number
  /** Every goal it works on, in the goals' order. */
  goals: string[]
  /** The goals that are finished once it is built, written under it. */
  ends: string[]
}

export interface FlowLine {
  from: string
  to: string
  /** False when it only takes its turn after `from`. */
  needs: boolean
  d: string
}

export interface Flow {
  width: number
  height: number
  /** How wide a task's words may be. */
  words: number
  steps: { n: number; x: number; ids: string[] }[]
  /** Where the steps' names stand: just over the drawing. */
  headY: number
  nodes: Map<string, FlowNode>
  lines: FlowLine[]
}

export const FLOW = {
  /** The room a task's words get, and the least gap between two steps: level, and where a line has to bend. */
  words: 176,
  wordsMax: 216,
  gap: 28,
  bend: 72,
  gapMax: 130,
  /** Around the drawing. */
  side: 28,
  top: 14,
  bottom: 20,
  /** From the steps' names to the first stop, and between a task's words and the next stop under them. */
  head: 58,
  apart: 26
} as const

export const ringOf = (goals: number): number => (goals > 3 ? 23 : goals > 1 ? 18 : 14)

type Slot = { id: string; needs: string[]; up: number; down: number; real: boolean }

const n1 = (n: number): string => String(Math.round(n * 10) / 10)

/** Puts a step's slots, in their order, as near to where each wants to be as the room each needs allows. */
function settle(row: readonly Slot[], room: ReadonlyMap<string, { up: number; down: number }>, want: ReadonlyMap<string, number>, y: Map<string, number>): void {
  // Measured from where each would stand if all were packed, "in order and not too close" is just "never decreasing":
  // neighbours that want to overlap share the mean of what they want.
  const blocks: { sum: number; count: number }[] = []
  const packed: number[] = []
  row.forEach((s, i) => {
    packed.push(i ? packed[i - 1] + room.get(row[i - 1].id)!.down + FLOW.apart + room.get(s.id)!.up : 0)
    blocks.push({ sum: want.get(s.id)! - packed[i], count: 1 })
    while (blocks.length > 1 && blocks.at(-2)!.sum / blocks.at(-2)!.count > blocks.at(-1)!.sum / blocks.at(-1)!.count) {
      const last = blocks.pop()!
      blocks.at(-1)!.sum += last.sum
      blocks.at(-1)!.count += last.count
    }
  })
  let i = 0
  for (const b of blocks) for (let n = 0; n < b.count; n++, i++) y.set(row[i].id, packed[i] + b.sum / b.count)
}

/** `below` is how much room a task's words take under its ring, when they are `words` wide. */
export function flowLayout(stack: Stack, size: { width: number; height: number }, below: (id: string, ends: string[], words: number) => number): Flow {
  const columns = stack.steps.map((s) => s.ids)
  const stepOf = new Map<string, number>()
  columns.forEach((ids, i) => ids.forEach((id) => stepOf.set(id, i)))

  // A goal is written where it is finished: at the last task that builds it, the first of them if several end together.
  const goals = new Map<string, string[]>()
  const ends = new Map<string, string[]>()
  for (const [goal, ids] of stack.builds) {
    for (const id of ids) goals.set(id, [...(goals.get(id) ?? []), goal])
    const last = Math.max(...ids.map((id) => stepOf.get(id)!))
    const at = columns[last]?.find((id) => ids.includes(id))
    if (at) ends.set(at, [...(ends.get(at) ?? []), goal])
  }

  // What each task comes straight after. One it reaches through another is left out: the line already says so.
  const before = (id: string): string[] => [...(stack.under.get(id) ?? []), ...(stack.turns.get(id) ?? [])].filter((b) => stepOf.get(b)! < stepOf.get(id)!)
  const past = new Map<string, Set<string>>()
  for (const id of columns.flat()) past.set(id, new Set(before(id).flatMap((b) => [b, ...past.get(b)!])))
  const direct = new Map(columns.flat().map((id) => [id, [...new Set(before(id))].filter((b) => !before(id).some((o) => o !== b && past.get(o)!.has(b)))]))

  // The words get what the widest plan leaves them.
  const inner = size.width - FLOW.side * 2
  const words = Math.max(FLOW.words, Math.min(FLOW.wordsMax, (inner - (columns.length - 1) * FLOW.bend) / Math.max(1, columns.length)))

  // A line over a step it has nothing to do in gets a place of its own there, between that step's tasks.
  const rows: Slot[][] = columns.map((ids) => ids.map((id) => ({ id, needs: [], up: ringOf(goals.get(id)?.length ?? 0) + 6, down: below(id, ends.get(id) ?? [], words), real: true })))
  const via = new Map<string, string[]>()
  for (const [id, from] of direct)
    for (const b of from) {
      let last = b
      const pass: string[] = []
      for (let i = stepOf.get(b)! + 1; i < stepOf.get(id)!; i++) {
        const slot = `${b}>${id}@${i}`
        rows[i].push({ id: slot, needs: [last], up: 8, down: 8, real: false })
        pass.push(slot)
        last = slot
      }
      via.set(`${b}>${id}`, pass)
      rows[stepOf.get(id)!].find((s) => s.id === id)!.needs.push(last)
    }

  // Each stands level with what it comes after, as near as its neighbours allow. Then once more from the end, so a step
  // with little room pulls the ones before it straight.
  const y = new Map<string, number>()
  const mean = (ids: readonly string[]): number | null => (ids.length ? ids.reduce((s, id) => s + y.get(id)!, 0) / ids.length : null)
  const after = new Map<string, string[]>()
  for (const s of rows.flat()) for (const n of s.needs) after.set(n, [...(after.get(n) ?? []), s.id])
  // Where one simply follows another they are one lane: it takes the room of its tallest stop all along, so it runs straight.
  const lane = new Map<string, { up: number; down: number }>()
  for (const s of rows.flat()) {
    const same = s.needs.length === 1 && after.get(s.needs[0])!.length === 1 ? lane.get(s.needs[0])! : { up: 0, down: 0 }
    same.up = Math.max(same.up, s.up)
    same.down = Math.max(same.down, s.down)
    lane.set(s.id, same)
  }
  for (const row of rows) {
    const want = new Map(row.map((s) => [s.id, mean(s.needs) ?? 0]))
    const place = new Map(row.map((s, i) => [s.id, i]))
    row.sort((a, b) => want.get(a.id)! - want.get(b.id)! || place.get(a.id)! - place.get(b.id)!)
    settle(row, lane, want, y)
  }
  for (const row of [...rows].reverse()) settle(row, lane, new Map(row.map((s) => [s.id, mean(after.get(s.id) ?? []) ?? y.get(s.id)!])), y)
  for (const row of rows) settle(row, lane, new Map(row.map((s) => [s.id, mean(s.needs) ?? y.get(s.id)!])), y)

  const slots = rows.flat()
  const up = slots.length ? Math.min(...slots.map((s) => y.get(s.id)! - s.up)) : 0
  const down = slots.length ? Math.max(...slots.map((s) => y.get(s.id)! + s.down)) : 0
  const tall = FLOW.top + FLOW.head + (down - up) + FLOW.bottom
  const height = Math.max(size.height, tall)
  // A little over the middle, where the eye rests.
  const drop = FLOW.top + FLOW.head + (height - tall) * 0.4 - up

  // The gap before a step is wide only where a line bends in it.
  const gaps = rows.slice(1).map((row) => (row.some((s) => s.needs.some((n) => Math.abs(y.get(n)! - y.get(s.id)!) > 1)) ? FLOW.bend : FLOW.gap))
  const used = columns.length * words + gaps.reduce((a, b) => a + b, 0)
  const spare = Math.max(0, inner - used) / Math.max(1, gaps.length)
  const wide = gaps.map((g) => Math.min(FLOW.gapMax, g + spare))
  const drawn = columns.length * words + wide.reduce((a, b) => a + b, 0)
  const width = Math.max(size.width, drawn + FLOW.side * 2)
  const xs: number[] = []
  let x = Math.max(FLOW.side, (width - drawn) / 2) + words / 2
  columns.forEach((_, i) => {
    xs.push(x)
    x += words + (wide[i] ?? 0)
  })

  const nodes = new Map<string, FlowNode>()
  columns.forEach((_, i) => {
    for (const s of rows[i]) if (s.real) nodes.set(s.id, { id: s.id, x: xs[i], y: y.get(s.id)! + drop, step: i + 1, r: ringOf(goals.get(s.id)?.length ?? 0), goals: goals.get(s.id) ?? [], ends: ends.get(s.id) ?? [] })
  })

  const lines: FlowLine[] = []
  for (const [to, from] of direct)
    for (const b of from) {
      const [a, z] = [nodes.get(b)!, nodes.get(to)!]
      const stops = [...via.get(`${b}>${to}`)!.map((s) => y.get(s)! + drop), z.y]
      let d = `M${n1(a.x + a.r + 7)},${n1(a.y)}`
      let at = a.y
      stops.forEach((next, k) => {
        // Level past the words, then over the gap.
        const [l, r] = [xs[a.step - 1 + k] + words / 2, xs[a.step + k] - words / 2]
        const mid = (l + r) / 2
        d += ` L${n1(l)},${n1(at)} C${n1(mid)},${n1(at)} ${n1(mid)},${n1(next)} ${n1(r)},${n1(next)}`
        at = next
      })
      lines.push({ from: b, to, needs: Boolean(stack.under.get(to)?.includes(b)), d: `${d} L${n1(z.x - z.r - 7)},${n1(z.y)}` })
    }

  return { width, height, words, steps: columns.map((ids, i) => ({ n: i + 1, x: xs[i], ids })), headY: up + drop - FLOW.head, nodes, lines }
}

const WORDS = /[\p{L}\p{N}]+/gu
const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'as', 'is', 'are', 'it', 'its', 'your', 'you', 'with', 'while', 'add', 'plus'])
const said = (text: string): Set<string> => new Set((text.toLowerCase().match(WORDS) ?? []).filter((w) => !SMALL.has(w)))

/** Whether a task's name already says the goal, so writing both would only say it twice. */
export function saysSame(task: string, goal: string): boolean {
  const [a, b] = [said(task), said(goal)]
  if (!a.size || !b.size) return false
  const both = [...a].filter((w) => b.has(w)).length
  return both / Math.min(a.size, b.size) >= 0.6
}
