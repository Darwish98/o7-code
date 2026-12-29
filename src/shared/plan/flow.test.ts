import { describe, expect, it } from 'vitest'
import { FLOW, flowLayout, saysSame, type Flow } from './flow'
import { stackLayout, type Stack, type StackTask } from './stack'

const SIZE = { width: 1300, height: 640 }
/** Words of different lengths under different tasks. */
const down = (id: string): number => 90 - (Number(id) % 3) * 20

function plan(tasks: StackTask[], goals: string[], size = SIZE): { stack: Stack; flow: Flow } {
  const layer: Record<string, number> = {}
  const depth = (id: string): number => {
    const t = tasks.find((x) => x.id === id)!
    return (layer[id] ??= Math.max(-1, ...[...(t.needs ?? []), ...(t.turns ?? [])].map(depth)) + 1)
  }
  tasks.forEach((t) => depth(t.id))
  const stack = stackLayout(tasks, layer, goals.map((id) => ({ id, name: id })))
  return { stack, flow: flowLayout(stack, size, down) }
}

/** Points along a line, with how it runs between them: straight pieces are level, curves stay inside their gap. */
function pieces(d: string): { kind: string; from: [number, number]; to: [number, number] }[] {
  const out: { kind: string; from: [number, number]; to: [number, number] }[] = []
  let at: [number, number] = [0, 0]
  for (const [, kind, rest] of d.matchAll(/([MLC])([^MLC]+)/g)) {
    const to = rest.trim().split(' ').at(-1)!.split(',').map(Number) as [number, number]
    if (kind !== 'M') out.push({ kind, from: at, to })
    at = to
  }
  return out
}

function sound({ stack, flow }: { stack: Stack; flow: Flow }): void {
  const nodes = [...flow.nodes.values()]
  // Nothing stands on anything else.
  for (const a of nodes)
    for (const b of nodes) if (a !== b && a.step === b.step && a.y <= b.y) expect(b.y - b.r - (a.y + down(a.id)), `${a.id} over ${b.id}`).toBeGreaterThanOrEqual(0)
  // A line is level wherever words stand, and never runs through a stop or its words.
  for (const l of flow.lines)
    for (const p of pieces(l.d)) {
      if (p.kind === 'C') continue
      expect(p.from[1]).toBeCloseTo(p.to[1], 0)
      for (const n of nodes) {
        if (n.id === l.from || n.id === l.to || p.to[0] < n.x || p.from[0] > n.x) continue
        expect(p.from[1] < n.y - n.r || p.from[1] > n.y + down(n.id), `${l.from}>${l.to} runs over ${n.id}`).toBe(true)
      }
    }
  // Every goal is written once, at a task that builds it.
  for (const [goal, ids] of stack.builds) expect(nodes.filter((n) => n.ends.includes(goal)).map((n) => ids.includes(n.id))).toEqual(ids.length ? [true] : [])
  expect(nodes.every((n) => n.y - n.r >= FLOW.top && n.y + down(n.id) <= flow.height)).toBe(true)
}

describe('flowLayout', () => {
  const made = plan(
    [
      { id: '1', needs: [], covers: ['a', 'b', 'c'] },
      { id: '2', needs: ['1'], covers: ['a'] },
      { id: '3', needs: ['1'], covers: ['d'] },
      { id: '4', needs: ['1'], turns: ['2'] },
      { id: '5', needs: ['1', '3'], covers: ['e'] }
    ],
    ['a', 'b', 'c', 'd', 'e', 'none']
  )
  const { flow } = made

  it('writes each goal where it is finished', () => {
    sound(made)
    expect(Object.fromEntries([...flow.nodes.values()].map((n) => [n.id, n.ends]))).toEqual({ '1': ['b', 'c'], '2': ['a'], '3': ['d'], '4': [], '5': ['e'] })
    expect(flow.nodes.get('1')!.goals).toEqual(['a', 'b', 'c'])
  })

  it('joins each task to what it comes straight after, and tells a turn from a need', () => {
    // 4 and 5 need 1 as well: their lines through 2 and 3 already say so.
    expect(flow.lines.map((l) => [l.from, l.to, l.needs])).toEqual([
      ['1', '2', true],
      ['1', '3', true],
      ['2', '4', false],
      ['3', '5', true]
    ])
  })

  it('keeps one long queue on one level line', () => {
    const queue = plan(Array.from({ length: 7 }, (_, i) => ({ id: String(i), needs: i ? [String(i - 1)] : [], covers: ['a'] })), ['a']).flow
    expect(new Set([...queue.nodes.values()].map((n) => n.y)).size).toBe(1)
    expect(queue.width).toBeGreaterThanOrEqual(7 * FLOW.words)
  })

  it('keeps lanes that only follow each other straight', () => {
    const lanes = plan([{ id: '1' }, ...['2', '3', '4'].map((id) => ({ id, needs: ['1'] })), ...['5', '6', '7'].map((id, i) => ({ id, turns: [String(i + 2)] })), { id: '8', needs: ['5', '6', '7'] }], []).flow
    for (const [a, b] of [['2', '5'], ['3', '6'], ['4', '7'], ['1', '8']]) expect(lanes.nodes.get(a)!.y).toBeCloseTo(lanes.nodes.get(b)!.y, 5)
  })

  it('leads a line round a step it has nothing to do in', () => {
    const p = plan([{ id: '1' }, { id: '2', needs: ['1'] }, { id: '3', needs: ['2'] }, { id: '4' }, { id: '5', needs: ['3', '4'] }], [])
    sound(p)
    expect(p.flow.lines.find((l) => l.from === '4')!.d.match(/C/g)).toHaveLength(3)
  })

  it('is sound for all kinds of plans', () => {
    let seed = 7
    const dice = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    for (let i = 0; i < 200; i++) {
      const goals = Array.from({ length: 1 + dice(8) }, (_, g) => `g${g}`)
      const some = (t: number): string[] => [...new Set(Array.from({ length: t ? dice(3) : 0 }, () => String(dice(t))))]
      const tasks = Array.from({ length: 1 + dice(20) }, (_, t) => ({ id: String(t), needs: some(t), turns: dice(3) ? [] : some(t), covers: goals.filter(() => dice(4) === 0) }))
      sound(plan(tasks, goals, dice(2) ? SIZE : { width: 700, height: 300 }))
    }
  })

  it('lays out an empty plan', () => {
    expect(plan([], []).flow.lines).toEqual([])
  })
})

describe('saysSame', () => {
  it('spots a task named after its goal', () => {
    expect(saysSame('AWS and Google lines', 'Add AWS and Google lines')).toBe(true)
    expect(saysSame('Certs you hold as stations already passed', 'Certs you hold show as stations already passed')).toBe(true)
    expect(saysSame('Ticking moves the train, plus the finish', 'Ticking off a module moves the train')).toBe(true)
    expect(saysSame('Timetable and departure-board terminus', 'The terminus flips like a departure board')).toBe(true)
  })
  it('keeps a goal the task does not name', () => {
    expect(saysSame('Card design', 'Key metrics at a glance')).toBe(false)
    expect(saysSame('First usable route map', 'Read the route as a metro map')).toBe(false)
  })
})
