import { describe, expect, it } from 'vitest'
import { metroPath, ROUTE, routeLayout } from './route'

const goals = [
  { id: 'M1', name: 'It remembers' },
  { id: 'M2', name: 'Works on a phone' },
  { id: 'D1', name: 'Numbers count up' },
  { id: 'M3', name: 'Exports to CSV' }
]

describe('routeLayout', () => {
  const tasks = [
    { id: '1', needs: [], covers: ['M1', 'M2', 'D1'] },
    { id: '2', needs: ['1'], covers: ['M2'] },
    { id: '3', needs: ['1'], covers: ['M1'] },
    { id: '4', needs: ['2', '3'], covers: ['D1'] },
    { id: '5', needs: ['1'] }
  ]
  const layer = { '1': 0, '2': 1, '3': 1, '4': 2, '5': 1 }
  const r = routeLayout(tasks, layer, goals)

  it('puts tasks that can run together in one column, left to right in build order', () => {
    const s = r.stations
    expect(s.get('1')!.x).toBeLessThan(s.get('2')!.x)
    expect(s.get('2')!.x).toBe(s.get('3')!.x)
    expect(s.get('4')!.x).toBeGreaterThan(s.get('3')!.x)
    expect(r.columns.map((c) => c.count)).toEqual([1, 3, 1])
  })

  it('runs one line per goal through the tasks that build it, ending at the goal', () => {
    expect(r.lines.map((l) => [l.goal, l.stops])).toEqual([
      ['M1', ['1', '3']],
      ['M2', ['1', '2']],
      ['D1', ['1', '4']]
    ])
    // Two stops and the terminus: two segments.
    expect(r.lines[0].paths).toHaveLength(2)
  })

  it('makes a station several lines stop at an interchange, taller than a single stop', () => {
    expect(r.stations.get('1')!.lines).toEqual(['M1', 'M2', 'D1'])
    expect(r.stations.get('1')!.h).toBeGreaterThan(r.stations.get('2')!.h)
  })

  it('lists every goal at the end, the ones no task builds last', () => {
    expect(r.termini).toHaveLength(4)
    expect(r.termini[3]).toMatchObject({ goal: 'M3', stops: [] })
    const ys = r.termini.map((t) => t.y)
    expect([...ys].sort((a, b) => a - b)).toEqual(ys)
  })

  it('lays track for every dependency, and from the start to the first tasks', () => {
    expect(r.tracks.map((t) => `${t.from}>${t.to}`).sort()).toEqual(['1>2', '1>3', '1>5', '2>4', '3>4', 'start>1'])
  })

  it('makes room for the goal names on the right', () => {
    expect(r.width).toBe(r.termini[0].x + ROUTE.termW)
  })
})

describe('metroPath', () => {
  it('is a straight line when level, and an S-bend between two levels otherwise', () => {
    expect(metroPath(0, 10, 100, 10)).toBe('M0 10 L100 10')
    expect(metroPath(0, 0, 200, 50)).toMatch(/^M0 0 L[\d.]+ 0 C.* L200 50$/)
  })
})
