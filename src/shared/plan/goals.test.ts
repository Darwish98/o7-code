import { describe, expect, it } from 'vitest'
import { buildQaBlueprint } from '../flows/patterns'
import { goalName, goalSummary, goalOf, goalsOf, goalToCheck, markDropped, markKept, mixedItems, mixedNote } from './goals'
import type { PlanRunState, TaskRun } from './planRun'
import { parsePlan } from './planGraph'
import { PLAN_RULES } from './planTemplate'

const OVERVIEW = `# Notes - Overview

## Must-haves

1. Tag notes and filter by tag
2. Share a list with a link
3. Works offline
`

const DIRECTION = `# Notes - Direction

## Signature moments

1. Calm, paper-like look
`

const item = (n: number, title: string, covers: string, extra = ''): string =>
  [`- [${extra.includes('done') ? 'x' : ' '}] ${n}. **${title}.** Build it.`, '      Done when: a test passes.', `      Covers: ${covers}`, extra.includes('fix') ? '      Kind: polish · Size: S · From: try-out 1' : '      Kind: feature · Size: S'].join('\n')

const plan = (...items: string[]): string => `# Plan\n\n## Items\n\n${items.join('\n\n')}\n`

describe('goal names on the board', () => {
  it('names a goal by the words before its colon, as plans write them', () => {
    expect(goalName('**Add a to-do:** type text on the writing line and press Enter. It appears in the list right away.')).toBe('Add a to-do')
    expect(goalName('The page remembers: after a reload, the page is simply there as you left it.')).toBe('The page remembers')
    expect(goalName('Offline — works with no network at all')).toBe('Offline')
  })

  it('says what a goal means in one plain line, without the builders’ numbers', () => {
    expect(goalSummary('**The pen stroke:** ticking a to-do draws a hand-made ink line through the text from left to right in 250 ms. (kept by you)')).toBe(
      'Ticking a to-do draws a hand-made ink line through the text from left to right'
    )
    expect(goalSummary('**Pencil in the margin:** tags sit to the left of the red margin line in grey pencil. (kept by you)')).toBe('Tags sit to the left of the red margin line in grey pencil')
    expect(goalSummary('**Written in ink:** when you press Enter, the new to-do appears as the last open line, just above the writing line, as if just written. The ink dries.').length).toBeLessThanOrEqual(91)
    expect(goalSummary('Tag notes and filter by tag')).toBe('')
  })

  it('falls back to the first sentence, then to the first words', () => {
    expect(goalName('Tag notes and filter by tag')).toBe('Tag notes and filter by tag')
    expect(goalName('Lists sync quickly. Every device sees a change within a second.')).toBe('Lists sync quickly')
    const long = goalName('Every list can be shared with anyone through a link that opens it read only in any browser without an account')
    expect(long.endsWith('…')).toBe(true)
    expect(long.length).toBeLessThanOrEqual(51)
  })
})

describe('goals', () => {
  it('reads the must-haves and signature moments in order, and marks the moments as taste', () => {
    expect(goalsOf(OVERVIEW, DIRECTION)).toEqual([
      { id: 'M1', text: 'Tag notes and filter by tag', taste: false },
      { id: 'M2', text: 'Share a list with a link', taste: false },
      { id: 'M3', text: 'Works offline', taste: false },
      { id: 'D1', text: 'Calm, paper-like look', taste: true }
    ])
    expect(goalsOf(OVERVIEW, '')).toHaveLength(3)
  })

  it('puts an item in its one goal’s row, several goals under the foundation, none under other work', () => {
    const tasks = parsePlan(plan(item(1, 'First version', 'M1, M2, M3'), item(2, 'Share link', 'M2'), item(3, 'Clean up', 'none'), '- [ ] 4. **Old style.** No covers line.'))
    expect(tasks.map(goalOf)).toEqual(['foundation', 'M2', 'other', 'other'])
  })
})

describe('items that mix goals', () => {
  it('flags open items after the first that cover several goals', () => {
    const tasks = parsePlan(plan(item(1, 'First version', 'M1, M2, M3'), item(2, 'Share and sync', 'M2, M3'), item(3, 'Paper look', 'D1')))
    expect(mixedItems(tasks).map((t) => t.id)).toEqual(['2'])
    expect(mixedNote(tasks)).toBe('Task 2 covers M2 and M3, so it shows under Foundation. Split it to give each goal its own row.')
  })

  it('leaves the first item, built items and fixes from a try-out alone', () => {
    const tasks = parsePlan(plan(item(1, 'First version', 'M1, M2'), item(2, 'Built', 'M1, M2', 'done'), item(3, 'Fix', 'M1, M2', 'fix')))
    expect(mixedItems(tasks)).toEqual([])
    expect(mixedNote(tasks)).toBe('')
  })

  it('names several mixed items in one line', () => {
    const tasks = parsePlan(plan(item(1, 'First', 'M1'), item(2, 'A', 'M1, M2'), item(3, 'B', 'M2, M3, D1')))
    expect(mixedNote(tasks)).toBe('Tasks 2 and 3 each cover several goals, so they show under Foundation.')
  })
})

describe('the planner is told', () => {
  it('to give every item after the first exactly one goal', () => {
    expect(PLAN_RULES).toMatch(/after item 1 every item covers exactly one goal/)
    expect(PLAN_RULES).toMatch(/Covers: none/)
  })
})

describe('taste the person kept', () => {
  it('marks a kept moment on its own line, and reads it back', () => {
    const kept = markKept(DIRECTION, 'D1')
    expect(kept).toContain('1. Calm, paper-like look (kept by you)')
    expect(goalsOf(OVERVIEW, kept).find((g) => g.id === 'D1')).toEqual({ id: 'D1', text: 'Calm, paper-like look', taste: true, kept: true })
    // Once is enough, and a dropped goal is not kept.
    expect(markKept(kept, 'D1')).toBe(kept)
    const dropped = markDropped(OVERVIEW, 'M2')
    expect(markKept(dropped, 'M2')).toBe(dropped)
    expect(markKept(OVERVIEW, 'M9')).toBe(OVERVIEW)
  })

  it('keeps Windows line endings', () => {
    expect(markKept(DIRECTION.replace(/\n/g, '\r\n'), 'D1')).toContain('look (kept by you)\r\n')
  })
})

describe('which goal to check on its own', () => {
  const goals = goalsOf(OVERVIEW, DIRECTION)
  const tasks = parsePlan(plan(item(1, 'First version', 'M1, M2', 'done'), item(2, 'Tag filter', 'M1'), item(3, 'Share link', 'M2'), item(4, 'Paper theme', 'D1')))
  const tr = (t: { key: string; id: string; title: string }, status: TaskRun['status']): TaskRun => ({ key: t.key, id: t.id, title: t.title, status, landAttempts: 0, costUsd: 0, tokens: 0 })
  const run = (statuses: TaskRun['status'][], extra: Partial<PlanRunState> = {}): Pick<PlanRunState, 'tasks' | 'qa' | 'goalLooked'> => ({ tasks: tasks.map((t, i) => tr(t, statuses[i])), ...extra })

  it('is the first goal whose own tasks have all landed', () => {
    expect(goalToCheck(goals, tasks, run(['landed', 'running', 'waiting', 'landed']))).toBeNull()
    expect(goalToCheck(goals, tasks, run(['landed', 'landed', 'waiting', 'waiting']))).toEqual({ goal: 'M1', sig: tasks[1].key })
  })

  it('skips taste, which the person judges, and goals it already looked at or checked', () => {
    expect(goalToCheck(goals, tasks, run(['landed', 'waiting', 'waiting', 'landed']))).toBeNull()
    const both = run(['landed', 'landed', 'landed', 'waiting'], { goalLooked: { M1: tasks[1].key } })
    expect(goalToCheck(goals, tasks, both)?.goal).toBe('M2')
    const checked = run(['landed', 'landed', 'landed', 'waiting'], {
      qa: { round: 0, maxRounds: 0, status: 'idle', spentUsd: 0, tokens: 0, checks: { M1: { verdict: 'pass', saw: '' }, M2: { verdict: 'fail', saw: '' } }, checkedLanded: { M1: [tasks[1].key], M2: [tasks[2].key] } }
    })
    expect(goalToCheck(goals, tasks, checked)).toBeNull()
  })

  it('checks the goals only the foundation builds together, once it has landed', () => {
    // As a real plan had it: item 1 delivers every must-have, and only a taste item follows.
    const t = parsePlan(plan(item(1, 'First version', 'M1, M2, M3, D1'), item(2, 'Paper theme', 'D1')))
    const at = (s: TaskRun['status'], extra: Partial<PlanRunState> = {}): Pick<PlanRunState, 'tasks' | 'qa' | 'goalLooked'> => ({ tasks: [tr(t[0], s), tr(t[1], 'waiting')], ...extra })
    expect(goalToCheck(goals, t, at('running'))).toBeNull()
    expect(goalToCheck(goals, t, at('landed'))).toEqual({ goal: 'M1', sig: t[0].key, also: ['M2', 'M3'] })
    // Looked at once: not again until something changes.
    expect(goalToCheck(goals, t, at('landed', { goalLooked: { M1: t[0].key, M2: t[0].key, M3: t[0].key } }))).toBeNull()
  })
})

describe('the try-out is told', () => {
  const look = JSON.stringify(buildQaBlueprint({ quality: 'balanced', maxTasks: 3 }))
  it('to check each goal in the person’s own words, and name the goal each fix is for', () => {
    expect(look).toContain('{{focus}}')
    expect(look).toMatch(/goals[\s\S]*verdict[\s\S]*pass[\s\S]*fail[\s\S]*unsure/)
    expect(look).toMatch(/\\"goal\\"/)
  })
})
