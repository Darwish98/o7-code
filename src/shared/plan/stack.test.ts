import { describe, expect, it } from 'vitest'
import { above, below, stackLayout } from './stack'

const goals = [
  { id: 'M1', name: 'It remembers' },
  { id: 'M2', name: 'Works on a phone' },
  { id: 'D1', name: 'Numbers count up' },
  { id: 'M3', name: 'Exports to CSV' }
]

describe('stackLayout', () => {
  const tasks = [
    { id: '1', needs: [], covers: ['M1', 'M2', 'D1'] },
    { id: '2', needs: ['1'], covers: ['M2'] },
    { id: '3', needs: ['1'], covers: ['M1'] },
    { id: '4', needs: ['2', '3'], covers: ['D1'] },
    { id: '5', needs: ['1'] }
  ]
  const layer = { '1': 0, '2': 1, '3': 1, '4': 2, '5': 1 }
  const s = stackLayout(tasks, layer, goals)

  it('puts tasks that can be built at the same time in one step, first to last', () => {
    expect(s.steps.map((x) => [x.n, x.ids.length])).toEqual([
      [1, 1],
      [2, 3],
      [3, 1]
    ])
    expect(s.steps[0].ids).toEqual(['1'])
    expect(s.steps[2].ids).toEqual(['4'])
  })

  it('says which goals nothing builds yet', () => {
    expect(s.unbuilt).toEqual(['M3'])
  })

  it('knows what each task rests on and what rests on it, near and far', () => {
    expect(s.under.get('4')).toEqual(['2', '3'])
    expect(s.over.get('1')!.sort()).toEqual(['2', '3', '5'])
    expect([...above(s, '1')].sort()).toEqual(['2', '3', '4', '5'])
    expect([...below(s, '4')].sort()).toEqual(['1', '2', '3'])
    expect(s.builds.get('M1')).toEqual(['1', '3'])
    expect(s.color.get('D1')).toBe(2)
  })

  it('stands a task level with what it rests on', () => {
    // The first step holds a, b; the second's y rests on b and x on a, so x comes first though it is later in the plan.
    const t = [
      { id: 'a', needs: [] },
      { id: 'b', needs: [] },
      { id: 'y', needs: ['b'] },
      { id: 'x', needs: ['a'] }
    ]
    const r = stackLayout(t, { a: 0, b: 0, y: 1, x: 1 }, [])
    expect(r.steps[1].ids).toEqual(['x', 'y'])
  })

  it('drops steps with nothing in them and ignores needs outside the plan', () => {
    const r = stackLayout(
      [
        { id: '1', needs: ['9'] },
        { id: '2', needs: ['1'] }
      ],
      { '1': 0, '2': 3 },
      []
    )
    expect(r.steps.map((f) => f.ids)).toEqual([['1'], ['2']])
    expect(r.under.get('1')).toEqual([])
  })

  it('lays out an empty plan as no steps', () => {
    const r = stackLayout([], {}, goals)
    expect(r.steps).toEqual([])
    expect(r.unbuilt).toEqual(['M1', 'M2', 'D1', 'M3'])
  })
})
