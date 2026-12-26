import { describe, expect, it } from 'vitest'
import type { WorkItem } from '../board'
import { deriveGoalBoard, reorderByGoals, rowStage } from './goalBoard'
import { addMustHave, dropGoal, goalsOf, markDropped } from './goals'
import { parsePlan } from './planGraph'
import type { PlanRunState, TaskRun } from './planRun'

const OVERVIEW = `# Notes - Overview

## Must-haves

1. Tag notes and filter by tag
2. Share a list with a link
3. Works offline

## Assumptions

- A1 Data: this browser | synced
`

const DIRECTION = `# Notes - Direction

## Signature moments

1. Calm, paper-like look
`

const item = (n: number, title: string, covers: string, needs = 'none', done = false): string =>
  [`- [${done ? 'x' : ' '}] ${n}. **${title}.** Build it.`, '      Done when: a test passes.', `      Covers: ${covers}`, '      Kind: feature · Size: S', `      Needs: ${needs}`].join('\n')

const plan = (...items: string[]): string => `# Plan\n\n## Items\n\n${items.join('\n\n')}\n\n## Not part of this build loop\n\n- Publishing.\n`

const PLAN = plan(
  item(1, 'First version', 'M1, M2, M3', 'none', true),
  item(2, 'Share link', 'M2', '1'),
  item(3, 'Share button', 'M2', '2'),
  item(4, 'Offline cache', 'M3', '1'),
  item(5, 'Paper theme', 'D1', '1'),
  item(6, 'Clean up', 'none', '1')
)

const tr = (id: string, title: string, status: TaskRun['status'], extra: Partial<TaskRun> = {}): TaskRun => ({ key: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), id, title, status, landAttempts: 0, costUsd: 0, tokens: 0, ...extra })

const run = (tasks: TaskRun[]): PlanRunState => ({ projectId: 'p', tasks, status: 'running' }) as unknown as PlanRunState

const card = (id: string, lane: WorkItem['lane'], extra: Partial<WorkItem> = {}): WorkItem =>
  ({ id, kind: 'run', lane, projectId: 'p', title: id, subtitle: '', updatedAt: 0, reasons: [], priority: 0, pipeline: [], parts: [], authors: [], authorSessions: [], ...extra }) as WorkItem

describe('the goal board', () => {
  const goals = goalsOf(OVERVIEW, DIRECTION)
  const tasks = parsePlan(PLAN)

  it('has the foundation first, a row per goal, and other work last', () => {
    const b = deriveGoalBoard({ goals, tasks, items: [] })
    expect(b.rows.map((r) => r.slot)).toEqual(['foundation', 'M1', 'M2', 'M3', 'D1', 'other'])
    expect(b.rows.find((r) => r.slot === 'M2')!.chips.map((c) => c.taskId)).toEqual(['2', '3'])
    expect(b.rows.find((r) => r.slot === 'other')!.chips.map((c) => c.taskId)).toEqual(['6'])
    expect(b.goals).toBe(4)
  })

  it('folds a goal only the foundation builds under it, and names each goal shortly', () => {
    const t = parsePlan(plan(item(1, 'First version', 'M1, M2, M3, D1'), item(2, 'Share link', 'M2', '1')))
    const b = deriveGoalBoard({ goals: goalsOf(OVERVIEW.replace('Works offline', 'Works offline: with no network at all'), DIRECTION), tasks: t, items: [] })
    expect(b.rows.filter((r) => r.underFoundation).map((r) => r.slot)).toEqual(['M1', 'M3', 'D1'])
    expect(b.rows.find((r) => r.slot === 'M2')!.underFoundation).toBeUndefined()
    expect(b.rows.find((r) => r.slot === 'M3')!.title).toBe('Works offline')
  })

  it('shows a goal only the foundation delivers through the foundation, and it is built when the foundation is', () => {
    const b = deriveGoalBoard({ goals, tasks, items: [] })
    const m1 = b.rows.find((r) => r.slot === 'M1')!
    expect(m1.chips).toEqual([expect.objectContaining({ via: true, stage: 'landed' })])
    expect(m1.state).toBe('built')
    expect(m1.proof).toBe('unchecked')
    expect(m1.movable).toBe(false)
    expect(b.rows[0].proof).toBe('tests')
  })

  it('places each task by its stage, and marks what needs you', () => {
    const r = run([tr('1', 'First version', 'landed'), tr('2', 'Share link', 'running', { runId: 'r2' }), tr('3', 'Share button', 'waiting'), tr('4', 'Offline cache', 'attention', { reason: 'Approve the package idb' }), tr('5', 'Paper theme', 'landing'), tr('6', 'Clean up', 'waiting')])
    const items = [card('run:r2', 'running', { run: { runId: 'r2' } as WorkItem['run'] }), card('plan:p:offline-cache', 'needs', { kind: 'plan', reasons: ['Approve the package idb'], planTask: r.tasks[3] })]
    const b = deriveGoalBoard({ goals, tasks, run: r, items })
    const row = (s: string) => b.rows.find((x) => x.slot === s)!
    expect(row('M2').chips.map((c) => c.stage)).toEqual(['building', 'planned'])
    expect(row('M2').chips[0].item?.id).toBe('run:r2')
    expect(row('M2').state).toBe('building')
    expect(row('M3').state).toBe('needs')
    expect(row('M3').chips[0]).toMatchObject({ needsYou: true, reason: 'Approve the package idb' })
    expect(row('D1').chips[0].stage).toBe('ready')
    expect(b.needs).toBe(1)
    expect(b.building).toBe(1)
    // Every card belongs to a task, so nothing is left over as other work but the chore.
    expect(row('other').chips.map((c) => c.taskId)).toEqual(['6'])
  })

  it('puts work outside the plan under other work, by its lane', () => {
    const b = deriveGoalBoard({ goals, tasks, items: [card('session:x', 'running'), card('branch:y', 'ready'), card('run:z', 'needs', { reasons: ['Failed'] })] })
    const other = b.rows.find((r) => r.slot === 'other')!
    expect(other.chips.slice(1).map((c) => [c.key, c.stage, c.needsYou])).toEqual([
      ['session:x', 'building', false],
      ['branch:y', 'ready', false],
      ['run:z', 'building', true]
    ])
  })

  it('proves a goal from its check, and asks the person to judge taste', () => {
    const done = parsePlan(plan(item(1, 'First version', 'M1, M2, M3', 'none', true), item(2, 'Paper theme', 'D1', '1', true)))
    const b = deriveGoalBoard({ goals, tasks: done, items: [], checks: { M1: { verdict: 'pass', saw: 'Tags filter the list' }, M3: { verdict: 'fail', saw: 'The list is gone after a reload' } } })
    const row = (s: string) => b.rows.find((x) => x.slot === s)!
    expect(row('M1')).toMatchObject({ proof: 'proven', saw: 'Tags filter the list' })
    expect(row('M2').proof).toBe('unchecked')
    expect(row('M3')).toMatchObject({ proof: 'failed', saw: 'The list is gone after a reload' })
    expect(row('D1').proof).toBe('judge')
    expect(b.proven).toBe(1)
    expect(b.built).toBe(4)
    expect(deriveGoalBoard({ goals, tasks: done, items: [], judged: new Set(['D1']) }).rows.find((r) => r.slot === 'D1')!.proof).toBe('proven')
  })

  it('asks for a new check when a task for the goal landed after it was checked', () => {
    const t = parsePlan(plan(item(1, 'First version', 'M1, M2, M3', 'none', true), item(2, 'Share link', 'M2', '1'), item(3, 'Share button', 'M2', '2')))
    const r = run([tr('1', 'First version', 'landed'), tr('2', 'Share link', 'landed'), tr('3', 'Share button', 'landed')])
    const checks = { M2: { verdict: 'pass' as const, saw: 'The link opens the list' } }
    const at = (landed: string[]) => deriveGoalBoard({ goals, tasks: t, run: r, items: [], checks, checkedLanded: { M2: landed } }).rows.find((x) => x.slot === 'M2')!
    expect(at([t[0].key, t[1].key, t[2].key]).proof).toBe('proven')
    expect(at([t[0].key, t[1].key]).proof).toBe('stale')
    // A change still to build makes a pass old news too; a failed check keeps saying what failed.
    const r2 = run([tr('1', 'First version', 'landed'), tr('2', 'Share link', 'landed'), tr('3', 'Share button', 'waiting')])
    const all = [t[0].key, t[1].key]
    expect(deriveGoalBoard({ goals, tasks: t, run: r2, items: [], checks, checkedLanded: { M2: all } }).rows.find((x) => x.slot === 'M2')!.proof).toBe('stale')
    const failed = { M2: { verdict: 'fail' as const, saw: 'No link' } }
    expect(deriveGoalBoard({ goals, tasks: t, run: r2, items: [], checks: failed, checkedLanded: { M2: all } }).rows.find((x) => x.slot === 'M2')!.proof).toBe('failed')
  })

  it('counts taste the person kept as proven', () => {
    const done = parsePlan(plan(item(1, 'Paper theme', 'D1', 'none', true)))
    const kept = goalsOf(OVERVIEW, DIRECTION.replace('look', 'look (kept by you)'))
    expect(deriveGoalBoard({ goals: kept, tasks: done, items: [] }).rows.find((r) => r.slot === 'D1')!.proof).toBe('proven')
  })

  it('counts a must-have the person looked at and kept as proven, whatever a check said', () => {
    const done = parsePlan(plan(item(1, 'First version', 'M1, M2, M3', 'none', true)))
    const kept = goalsOf(OVERVIEW.replace('Works offline', 'Works offline (kept by you)'), DIRECTION)
    const b = deriveGoalBoard({ goals: kept, tasks: done, items: [], checks: { M3: { verdict: 'fail', saw: 'Gone after a reload' } } })
    expect(b.rows.find((r) => r.slot === 'M3')!.proof).toBe('proven')
  })

  it('Hands-on: a task built and reviewed waits for the person to land it', () => {
    const r = run([tr('1', 'First version', 'landed'), tr('2', 'Share link', 'landing', { waitsForYou: true, reason: 'Built and reviewed. Land it when you have looked.' })])
    const chip = deriveGoalBoard({ goals, tasks, run: r, items: [] }).rows.find((x) => x.slot === 'M2')!.chips[0]
    expect(chip).toMatchObject({ needsYou: true, reason: 'Built and reviewed. Land it when you have looked.' })
  })

  it('says when nothing in the plan delivers a goal', () => {
    const b = deriveGoalBoard({ goals, tasks: parsePlan(plan(item(1, 'Tags', 'M1'))), items: [] })
    expect(b.rows.map((r) => [r.slot, r.state])).toEqual([
      ['M1', 'planned'],
      ['M2', 'uncovered'],
      ['M3', 'uncovered'],
      ['D1', 'uncovered']
    ])
  })

  it('leaves dropped goals out, and their tasks become other work', () => {
    const dropped = goalsOf(markDropped(OVERVIEW, 'M3'), DIRECTION)
    const b = deriveGoalBoard({ goals: dropped, tasks, items: [] })
    expect(b.rows.some((r) => r.slot === 'M3')).toBe(false)
    expect(b.dropped.map((g) => g.text)).toEqual(['Works offline'])
    expect(b.rows.find((r) => r.slot === 'other')!.chips.map((c) => c.taskId)).toEqual(['4', '6'])
  })
})

describe('reordering by goals', () => {
  it('moves the tasks that have not started so the goals build in the new order; a chore moves with the task before it', () => {
    const r = reorderByGoals(PLAN, ['D1', 'M3', 'M2', 'M1'], new Set())
    expect(r.changed).toBe(true)
    expect(parsePlan(r.text).map((t) => t.id)).toEqual(['1', '5', '6', '4', '2', '3'])
    // Everything outside the items stays.
    expect(r.text).toMatch(/## Not part of this build loop\n\n- Publishing\.\n$/)
    expect(parsePlan(r.text).find((t) => t.id === '5')!.covers).toEqual(['D1'])
  })

  it('keeps started work where it is, and never puts a task ahead of what it needs', () => {
    const r = reorderByGoals(PLAN, ['M3', 'D1', 'M2', 'M1'], new Set(['2']))
    // 2 is running: it stays second. 3 needs 2 but 2 is not moving, so 3 can move freely.
    expect(parsePlan(r.text).map((t) => t.id)).toEqual(['1', '2', '4', '5', '6', '3'])
    const needy = plan(item(1, 'A', 'M1'), item(2, 'B', 'M2'), item(3, 'C', 'M3', '2'))
    expect(parsePlan(reorderByGoals(needy, ['M3', 'M1', 'M2'], new Set()).text).map((t) => t.id)).toEqual(['2', '3', '1'])
  })

  it('changes nothing when the order already matches', () => {
    expect(reorderByGoals(PLAN, ['M2', 'M3', 'D1', 'M1'], new Set())).toEqual({ text: PLAN, changed: false })
  })
})

describe('adding and dropping goals', () => {
  it('adds a must-have at the end, so no other goal moves', () => {
    const r = addMustHave(OVERVIEW, '  Export to   PDF ')
    expect(r.id).toBe('M4')
    expect(r.text).toContain('3. Works offline\n4. Export to PDF\n\n## Assumptions')
    expect(goalsOf(r.text, '').map((g) => g.id)).toEqual(['M1', 'M2', 'M3', 'M4'])
    expect(addMustHave('# X\n\nIntro.\n', 'First').text).toBe('# X\n\nIntro.\n\n## Must-haves\n\n1. First\n')
  })

  it('strikes a dropped goal through and keeps its place', () => {
    const text = markDropped(OVERVIEW, 'M2')
    expect(text).toContain('2. ~~Share a list with a link~~ (dropped)\n3. Works offline')
    expect(markDropped(text, 'M2')).toBe(text)
    expect(goalsOf(text, DIRECTION)[1]).toEqual({ id: 'M2', text: 'Share a list with a link', taste: false, dropped: true })
    expect(markDropped(DIRECTION, 'D1')).toContain('1. ~~Calm, paper-like look~~ (dropped)')
  })

  it('removes only the dropped goal’s own tasks that have not started', () => {
    const r = dropGoal({ overview: OVERVIEW, direction: DIRECTION, plan: PLAN }, 'M2', new Set(['2']))
    expect(r.removed).toEqual(['3'])
    expect(parsePlan(r.plan).map((t) => t.id)).toEqual(['1', '2', '4', '5', '6'])
    expect(r.overview).toContain('~~Share a list with a link~~ (dropped)')
    expect(r.direction).toBe(DIRECTION)
    const taste = dropGoal({ overview: OVERVIEW, direction: DIRECTION, plan: PLAN }, 'D1', new Set())
    expect(taste.removed).toEqual(['5'])
    expect(taste.direction).toContain('(dropped)')
    expect(taste.overview).toBe(OVERVIEW)
  })
})

describe('a goal in one stage', () => {
  const chip = (stage: 'planned' | 'building' | 'ready' | 'landed') => ({ key: stage, title: stage, stage, needsYou: false })
  it('is as far as its least finished task, and nothing when no task builds it', () => {
    expect(rowStage({ chips: [chip('landed'), chip('building')] })).toBe('building')
    expect(rowStage({ chips: [chip('landed'), chip('landed')] })).toBe('landed')
    expect(rowStage({ chips: [] })).toBeNull()
  })
})
