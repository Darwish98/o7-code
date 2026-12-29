import { describe, expect, it } from 'vitest'
import type { GoalRow } from './plan/goalBoard'
import { goalCount, monogram, nextMove, type MoveFacts } from './rail'

const row = (slot: string, state: GoalRow['state'], proof: GoalRow['proof'] = 'none', goal = true): GoalRow => ({
  slot,
  title: slot,
  chips: [],
  state,
  proof,
  guesses: 0,
  movable: true,
  ...(goal ? { goal: { id: slot, text: slot, taste: false } } : {})
})

const project = (over: Partial<NonNullable<MoveFacts['project']>> = {}): NonNullable<MoveFacts['project']> => ({ id: 'p', name: 'Notes', step: 'build', paused: false, yours: [], ready: 0, running: 0, ...over })
const move = (over: Partial<NonNullable<MoveFacts['project']>> = {}, waiting: MoveFacts['waiting'] = null) => nextMove({ projects: 1, waiting, project: project(over) })

it('counts the goals that are built, leaves out rows that are not goals, and takes back one whose check failed', () => {
  expect(goalCount({ rows: [row('foundation', 'built', 'tests', false), row('M1', 'planned'), row('M2', 'built', 'proven'), row('M3', 'building'), row('M4', 'built', 'failed')] })).toEqual({ built: 1, total: 4 })
})

describe('the next move', () => {
  it('starts with a project', () => {
    expect(nextMove({ projects: 0, waiting: null, project: null }).ask.kind).toBe('start')
  })

  it('puts what blocks an agent first, whichever project it is in', () => {
    const m = move({ yours: ['D1'], ready: 2 }, { count: 2, item: 'x', what: 'Tests failed', projectId: 'q', projectName: 'Shop' })
    expect(m).toMatchObject({ label: '2 need you', tone: 'needs', ask: { kind: 'item', item: 'x', projectId: 'q' } })
    expect(m.hint).toBe('Shop: Tests failed')
  })

  it('never starts paid work itself: a stopped plan is shown, not resumed', () => {
    expect(move({ paused: true }).ask).toEqual({ kind: 'project', projectId: 'p' })
  })

  it('then asks for a judgement, watches work, and ships what is finished', () => {
    expect(move({ yours: ['D1'], running: 1 }).ask).toEqual({ kind: 'goal', goal: 'D1', projectId: 'p' })
    expect(move({ running: 1, ready: 1 })).toMatchObject({ tone: 'quiet', ask: { kind: 'watch' } })
    expect(move({ ready: 3 })).toMatchObject({ label: 'Ship 3', ask: { kind: 'ready' } })
  })

  it('follows the journey when nothing else calls', () => {
    const at = (step: NonNullable<MoveFacts['project']>['step']): string => move({ step }).ask.kind
    expect([at('describe'), at('plan'), at('check'), at('preview')]).toEqual(['plan', 'plan', 'check', 'launch'])
  })

  it('is always a word or two', () => {
    const all = [move({ paused: true }), move({ yours: ['D1'] }), move({ running: 1 }), move({ ready: 12 }), ...(['describe', 'pick', 'plan', 'build', 'check', 'preview'] as const).map((step) => move({ step }))]
    for (const m of all) expect(m.label.length).toBeLessThanOrEqual(10)
  })
})

it('names a project in two letters', () => {
  expect([monogram('frontend-app'), monogram('Notes'), monogram('my cool shop'), monogram('')]).toEqual(['FA', 'NO', 'MC', '?'])
})
