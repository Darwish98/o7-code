import { describe, expect, it } from 'vitest'
import { parsePlan } from './planGraph'
import { recordChecks, canContinue, chainFrom, groupSize, handoffFor, hitUsageLimit, polishLabel, initialRun, kindOf, landedOf, nextToLand, overallStatus, qaVerdict, readyToStart, retryTask, settle, statusLine, syncPlan, wantsQa, type PlanRunState, type TaskStatus } from './planRun'

const TEXT = `- [ ] 1. **Scaffold.**
      Needs: none

- [ ] 2. **API.**
      Needs: 1

- [ ] 3. **UI.**
      Needs: 1

- [ ] 4. **Wire up.**
      Needs: 2, 3

- [ ] 5. **Docs.**
      Needs: none
`
const tasks = parsePlan(TEXT)
const OPTS = { projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', parallel: 2, limitUsd: 10 }
const start = (): PlanRunState => initialRun(tasks, OPTS, 1)
const put = (r: PlanRunState, id: string, status: TaskStatus, extra: object = {}): PlanRunState =>
  settle({ ...r, tasks: r.tasks.map((t) => (t.id === id ? { ...t, status, ...extra } : t)) }, tasks)
const statusOf = (r: PlanRunState, id: string): TaskStatus => r.tasks.find((t) => t.id === id)!.status

const LANES = `- [ ] 1. **First version.**
      Kind: slice
      Area: all
      Needs: none

- [ ] 2. **More lines.**
      Area: lines
      Needs: 1

- [ ] 3. **Lines draw themselves.**
      Area: lines
      Needs: 1

- [ ] 4. **Held certs.**
      Area: stations
      Needs: 1

- [ ] 5. **Interchanges.**
      Area: stations, train
      Needs: 1

- [ ] 6. **The train moves.**
      Area: train
      Needs: 1
`
const lanes = parsePlan(LANES)

describe('tasks that change the same part of the app', () => {
  const at = (statuses: Record<string, TaskStatus>): PlanRunState => {
    const r = initialRun(lanes, { ...OPTS, parallel: 3 }, 1)
    return settle({ ...r, tasks: r.tasks.map((t) => ({ ...t, status: statuses[t.id] ?? t.status })) }, lanes)
  }
  const ready = (statuses: Record<string, TaskStatus>): string[] => readyToStart(at(statuses), lanes).map((t) => t.id)

  it('take turns, while other parts are built beside them', () => {
    expect(ready({ '1': 'landed', '2': 'running' })).toEqual(['4', '6'])
    // Built is not enough: the next one starts from the code once it is in the project.
    expect(ready({ '1': 'landed', '2': 'landing', '4': 'running', '6': 'running' })).toEqual([])
    expect(ready({ '1': 'landed', '2': 'landed', '4': 'running', '6': 'running' })).toEqual(['3'])
  })

  it('do not hold each other up when one fails', () => {
    const r = at({ '1': 'landed', '2': 'failed', '4': 'landed', '6': 'landed' })
    expect(statusOf(r, '3')).toBe('waiting')
    expect(readyToStart(r, lanes).map((t) => t.id)).toEqual(['3', '5'])
  })
})

describe('scheduling', () => {
  it('creates every task up front', () => {
    expect(start().tasks.map((t) => t.status)).toEqual(['waiting', 'waiting', 'waiting', 'waiting', 'waiting'])
  })

  it('counts an already ticked item as landed', () => {
    const r = initialRun(parsePlan(TEXT.replace('- [ ] 1.', '- [x] 1.')), OPTS, 1)
    expect(statusOf(r, '1')).toBe('landed')
  })

  it('starts only what has no open dependency, independent tasks in parallel', () => {
    expect(readyToStart(start(), tasks).map((t) => t.id)).toEqual(['1', '5'])
  })

  it('never starts a task before everything it needs has landed', () => {
    let r = put(start(), '1', 'landed')
    r = put(r, '5', 'landed')
    expect(readyToStart(r, tasks).map((t) => t.id)).toEqual(['2', '3'])
    r = put(r, '2', 'landed')
    r = put(r, '3', 'landing')
    expect(readyToStart(r, tasks)).toEqual([])
    r = put(r, '3', 'landed')
    expect(readyToStart(r, tasks).map((t) => t.id)).toEqual(['4'])
  })

  it('keeps to the parallel limit', () => {
    let r = put(start(), '1', 'running')
    expect(readyToStart(r, tasks).map((t) => t.id)).toEqual(['5'])
    r = put(r, '5', 'running')
    expect(readyToStart(r, tasks)).toEqual([])
  })

  it('starts nothing when the plan has a cycle', () => {
    const loop = parsePlan('- [ ] 1. **A.**\n      Needs: 2\n\n- [ ] 2. **B.**\n      Needs: 1\n\n- [ ] 3. **C.**\n      Needs: none\n')
    expect(readyToStart(initialRun(loop, OPTS, 1), loop)).toEqual([])
  })

  it('starts nothing once stopped', () => {
    expect(readyToStart({ ...start(), status: 'stopped' }, tasks)).toEqual([])
  })

  it('lands one at a time', () => {
    let r = put(start(), '1', 'landing')
    r = put(r, '5', 'landing')
    expect(nextToLand(r)?.id).toBe('1')
    expect(nextToLand(put(r, '1', 'landing', { landRunId: 'x' }))).toBeNull()
  })
})

describe('failure', () => {
  it('blocks everything downstream, and says why', () => {
    const r = put(start(), '1', 'failed')
    expect(statusOf(r, '2')).toBe('blocked')
    expect(statusOf(r, '4')).toBe('blocked')
    expect(r.tasks.find((t) => t.id === '4')!.reason).toBe('Blocked by 1. Scaffold')
  })

  it('leaves independent tasks free to go', () => {
    const r = put(start(), '1', 'failed')
    expect(statusOf(r, '5')).toBe('waiting')
    expect(readyToStart(r, tasks).map((t) => t.id)).toEqual(['5'])
  })

  it('unblocks when the failed task is retried', () => {
    const r = retryTask(put(start(), '1', 'failed'), tasks, 'scaffold')
    expect(statusOf(r, '1')).toBe('waiting')
    expect(statusOf(r, '2')).toBe('waiting')
    expect(r.status).toBe('running')
  })

  it('retries a built branch by landing it again, not rebuilding', () => {
    const r = retryTask(put(start(), '1', 'failed', { branch: 'b', runId: 'r' }), tasks, 'scaffold')
    expect(statusOf(r, '1')).toBe('landing')
    expect(r.tasks[0].runId).toBe('r')
  })

  it('reports blocked when nothing can move', () => {
    let r = put(start(), '1', 'failed')
    r = put(r, '5', 'landed')
    expect(overallStatus(r)).toBe('blocked')
    expect(statusLine({ ...r, status: 'blocked' })).toBe('1 of 5 shipped. 1 needs you, 3 blocked')
  })
})

describe('progress', () => {
  it('finishes when all have landed, at Fast, where nothing tries the result out', () => {
    const fast = initialRun(tasks, { ...OPTS, quality: 'fast' }, 1)
    const r = { ...fast, tasks: fast.tasks.map((t) => ({ ...t, status: 'landed' as const })) }
    expect(overallStatus(r)).toBe('finished')
    expect(landedOf(r)).toBe(5)
  })

  it('tries the result out before finishing, until it is good enough or the rounds are used up', () => {
    const all = { ...start(), tasks: start().tasks.map((t) => ({ ...t, status: 'landed' as const })) }
    expect(wantsQa(all)).toBe(true)
    expect(overallStatus(all)).toBe('running')
    const looking = { ...all, qa: { ...all.qa!, round: 1, status: 'running' as const } }
    expect(wantsQa(looking)).toBe(false)
    expect(overallStatus(looking)).toBe('running')
    expect(statusLine(looking)).toContain('Trying the result out')
    const shipped = { ...all, qa: { ...all.qa!, round: 1, status: 'done' as const, verdict: 'ship' as const, scores: { works: 9, looks: 8, feels: 8 } } }
    expect(overallStatus(shipped)).toBe('finished')
    expect(statusLine({ ...shipped, status: 'finished' })).toContain('looks 8')
    const usedUp = { ...all, qa: { ...all.qa!, round: all.qa!.maxRounds, status: 'done' as const, verdict: 'polish' as const } }
    expect(overallStatus(usedUp)).toBe('finished')
    // Not with too little of the limit left to look properly.
    const broke = { ...all, tasks: all.tasks.map((t, i) => (i ? t : { ...t, costUsd: 9.5 })) }
    expect(wantsQa(broke)).toBe(false)
  })

  it('ships only when every score is at the bar, and never with work left undone', () => {
    expect(qaVerdict({ works: 9, looks: 8, feels: 8 }, 'ship', 2)).toBe('ship')
    expect(qaVerdict({ works: 9, looks: 7, feels: 9 }, 'ship', 2)).toBe('polish')
    expect(qaVerdict({ works: 9, looks: 9, feels: 9 }, 'polish', 2)).toBe('polish')
    expect(qaVerdict({ works: 3, looks: 3, feels: 3 }, 'polish', 0)).toBe('ship')
  })

  it('stops at the spending limit once nothing is in flight', () => {
    const r = put(start(), '1', 'landed', { costUsd: 11 })
    expect(overallStatus(r)).toBe('budget')
    expect(overallStatus(put(r, '5', 'running'))).toBe('running')
  })

  it('stops at the limit, not at Needs you, when what is left cannot start a task or one ran out of money', () => {
    expect(overallStatus({ ...start(), needsMoney: true })).toBe('budget')
    const broke = put(start(), '1', 'failed', { outOfMoney: true })
    expect(overallStatus(broke)).toBe('budget')
    expect(statusLine({ ...broke, status: 'budget' })).toMatch(/raise it to continue/)
    // Trying it again forgets that it ran out.
    expect(retryTask(broke, tasks, broke.tasks[0].key).tasks[0].outOfMoney).toBeUndefined()
  })

  it('hands over what a task builds on first, then the rest of what exists, in brief', () => {
    let r = put(start(), '2', 'landed', { summary: 'Built the API.\nIt has tests.' })
    r = put(r, '3', 'landed', { summary: 'x'.repeat(2000) })
    r = put(r, '1', 'landed', { summary: 'y'.repeat(2000) })
    const lines = handoffFor(r, tasks[3]).split('\n')
    expect(lines[0]).toBe('- 2. API: Built the API. It has tests.')
    expect(lines[1].startsWith('- 3. UI:')).toBe(true)
    // What it needs gets more room than what merely exists.
    expect(lines[2].startsWith('- 1. Scaffold:')).toBe(true)
    expect(lines[1].length).toBeGreaterThan(lines[2].length)
    expect(lines[1].length).toBeLessThan(1000)
  })
})

describe('editing a running plan', () => {
  it('never duplicates a task', () => {
    const r = syncPlan(put(start(), '1', 'running', { runId: 'r' }), tasks)
    expect(r.tasks).toHaveLength(5)
    expect(r.tasks[0].runId).toBe('r')
  })

  it('keeps a task through a rename, by its number', () => {
    const edited = parsePlan(TEXT.replace('**API.**', '**Backend.**'))
    const r = syncPlan(put(start(), '2', 'landed', { costUsd: 3 }), edited)
    expect(r.tasks).toHaveLength(5)
    expect(r.tasks[1]).toMatchObject({ title: 'Backend', status: 'landed', costUsd: 3 })
  })

  it('keeps a task through a renumbering, by its title', () => {
    const edited = parsePlan(TEXT.replace('2. **API.**', '9. **API.**').replace('Needs: 2, 3', 'Needs: 9, 3'))
    const r = syncPlan(put(start(), '2', 'landed'), edited)
    expect(r.tasks.find((t) => t.title === 'API')).toMatchObject({ id: '9', status: 'landed' })
    expect(r.tasks).toHaveLength(5)
  })

  it('adds a new item and drops a removed one that never started', () => {
    const edited = parsePlan(`${TEXT.replace(/- \[ \] 5\.[\s\S]*$/, '')}- [ ] 6. **New.**\n      Needs: none\n`)
    const r = syncPlan(start(), edited)
    expect(r.tasks.map((t) => t.id)).toEqual(['1', '2', '3', '4', '6'])
  })

  it('keeps a removed item that is already running, so it can finish', () => {
    const edited = parsePlan(TEXT.replace(/- \[ \] 5\.[\s\S]*$/, ''))
    const r = syncPlan(put(start(), '5', 'running', { runId: 'r' }), edited)
    expect(r.tasks.find((t) => t.id === '5')?.runId).toBe('r')
  })
})

describe('building a chain in one session', () => {
  const CHAIN = `- [ ] 1. **A.**
      Needs: none

- [ ] 2. **B.**
      Needs: 1

- [ ] 3. **C.**
      Needs: 2

- [ ] 4. **D.**
      Needs: 3

- [ ] 5. **E.**
      Needs: 4
`
  const chain = parsePlan(CHAIN)
  const fresh = () => initialRun(chain, OPTS, 1)

  it('takes a straight chain, up to three', () => {
    expect(chainFrom(fresh(), chain, '1')).toEqual(['1', '2', '3'])
    expect(chainFrom(fresh(), chain, '1', 5)).toEqual(['1', '2', '3', '4', '5'])
  })

  it('never makes other work wait: a task two others need stays alone', () => {
    // In the main sample, 2 and 3 both need 1.
    expect(chainFrom(start(), tasks, '1')).toEqual(['1'])
  })

  it('stops at a task that also needs something else', () => {
    // 4 needs 2 and 3.
    let r = put(start(), '1', 'landed')
    r = put(r, '3', 'landed')
    expect(chainFrom(r, tasks, '2')).toEqual(['2'])
  })

  it('stops at a task already moving', () => {
    const r = { ...fresh(), tasks: fresh().tasks.map((t) => (t.id === '2' ? { ...t, status: 'running' as TaskStatus } : t)) }
    expect(chainFrom(r, chain, '1')).toEqual(['1'])
  })

  it('one session takes the tasks of one part of the app, and leaves the parts others are about to take', () => {
    const run = initialRun(lanes, { ...OPTS, parallel: 3 }, 1)
    const r = settle({ ...run, tasks: run.tasks.map((t) => (t.id === '1' ? { ...t, status: 'landed' as TaskStatus } : t)) }, lanes)
    const ready = readyToStart(r, lanes).map((t) => t.id)
    expect(ready).toEqual(['2', '4', '6'])
    expect(chainFrom(r, lanes, '2', 3, ready)).toEqual(['2', '3'])
    // 5 changes the stations and the train: with 6 about to start on the train, it waits its turn.
    expect(chainFrom(r, lanes, '4', 3, ready)).toEqual(['4'])
    expect(chainFrom(r, lanes, '4', 3, ['4'])).toEqual(['4', '5', '6'])
  })

  it('a grouped task follows the first of its group, and counts once for the parallel limit', () => {
    let r = fresh()
    r = { ...r, tasks: r.tasks.map((t) => (t.id === '1' ? { ...t, status: 'running' as TaskStatus, runId: 'x' } : t.id === '2' ? { ...t, status: 'running' as TaskStatus, groupOf: t.key === 'b' ? 'a' : 'a' } : t)) }
    r = settle(r, chain)
    expect(r.tasks[1]).toMatchObject({ status: 'running', reason: 'Built together with 1. A' })
    expect(readyToStart({ ...r, parallel: 2 }, chain)).toEqual([])
    r = settle({ ...r, tasks: r.tasks.map((t) => (t.id === '1' ? { ...t, status: 'landed' as TaskStatus, summary: 'Did A and B.' } : t)) }, chain)
    expect(r.tasks[1]).toMatchObject({ status: 'landed', summary: 'Did A and B.' })
    expect(r.tasks[2].status).toBe('waiting')
  })

  it('fails together, blocks what comes after, and tries again as one', () => {
    let r = fresh()
    r = { ...r, tasks: r.tasks.map((t) => (t.id === '1' ? { ...t, status: 'failed' as TaskStatus, reason: 'Tests failed.' } : t.id === '2' ? { ...t, status: 'running' as TaskStatus, groupOf: 'a' } : t)) }
    r = settle(r, chain)
    expect(r.tasks[1]).toMatchObject({ status: 'failed', reason: 'Built together with 1. A: Tests failed.' })
    expect(r.tasks[2]).toMatchObject({ status: 'blocked' })
    r = retryTask(r, chain, 'b')
    expect(r.tasks[0].status).toBe('waiting')
    expect(r.tasks[1]).toMatchObject({ status: 'waiting', groupOf: undefined })
  })

  it('keeps a group together when its first task is renamed while it builds', () => {
    let r = fresh()
    r = { ...r, tasks: r.tasks.map((t) => (t.id === '1' ? { ...t, status: 'running' as TaskStatus, runId: 'x' } : t.id === '2' ? { ...t, status: 'running' as TaskStatus, groupOf: 'a' } : t)) }
    r = syncPlan(r, parsePlan(CHAIN.replace('**A.**', '**Alpha.**')))
    expect(r.tasks[1]).toMatchObject({ status: 'running', groupOf: 'alpha' })
    expect(readyToStart(r, chain)).toEqual([])
  })

  it('lands a group once', () => {
    let r = fresh()
    r = settle({ ...r, tasks: r.tasks.map((t) => (t.id === '1' ? { ...t, status: 'landing' as TaskStatus, branch: 'b1' } : t.id === '2' ? { ...t, status: 'running' as TaskStatus, groupOf: 'a' } : t)) }, chain)
    expect(r.tasks[1].status).toBe('landing')
    expect(nextToLand(r)?.id).toBe('1')
  })
})

describe('the first usable version', () => {
  const SLICED = parsePlan(`- [ ] 1. **Playable core.** One hoop, one ball, shoot and score.
      Kind: slice
      Needs: none

- [ ] 2. **Levels.**
      Needs: 1

- [ ] 3. **Docs.**
      Needs: none
`)
  const run = (): PlanRunState => initialRun(SLICED, OPTS, 1)

  it('is read from its Kind line, or guessed from its words', () => {
    expect(kindOf(SLICED[0])).toBe('slice')
    expect(kindOf(SLICED[2])).toBe('mechanical')
  })

  it('is built alone: nothing starts beside it or while it runs', () => {
    expect(readyToStart(run(), SLICED).map((t) => t.id)).toEqual(['1'])
    const building = settle({ ...run(), tasks: run().tasks.map((t) => (t.id === '1' ? { ...t, status: 'running' as const } : t)) }, SLICED)
    expect(readyToStart(building, SLICED)).toEqual([])
    const done = settle({ ...run(), tasks: run().tasks.map((t) => (t.id === '1' ? { ...t, status: 'landed' as const } : t)) }, SLICED)
    expect(readyToStart(done, SLICED).map((t) => t.id)).toEqual(['2', '3'])
  })

  it('waits for anything already running before it starts', () => {
    const busy = settle({ ...run(), tasks: run().tasks.map((t) => (t.id === '3' ? { ...t, status: 'running' as const } : t)) }, SLICED)
    expect(readyToStart(busy, SLICED)).toEqual([])
  })
})

describe('picking a plan up again', () => {
  it('offers Continue for a plan that stopped short, and for tasks that only hit the usage limit', () => {
    expect(canContinue(null)).toBe(false)
    expect(canContinue({ ...start(), status: 'stopped' })).toBe(true)
    expect(canContinue({ ...start(), status: 'budget' })).toBe(true)
    expect(canContinue({ ...start(), status: 'running' })).toBe(false)
    const limited = { ...put(start(), '1', 'failed', { reason: "You've hit your session limit · resets 12:20pm (Europe/Stockholm)" }), status: 'blocked' as const }
    expect(hitUsageLimit(limited.tasks[0])).toBe(true)
    expect(canContinue(limited)).toBe(true)
    // A task that failed for real still needs a person, not Continue.
    expect(canContinue({ ...put(start(), '1', 'failed', { reason: 'Tests failed' }), status: 'blocked' })).toBe(false)
  })
})

describe('what a group and a polish task cost to think about', () => {
  it('sizes a group by its biggest task, not as large just for being a group', () => {
    expect(groupSize(['S', 'S'])).toBe('S')
    expect(groupSize(['S', 'M'])).toBe('M')
    expect(groupSize(['M', 'L', 'S'])).toBe('L')
    // Three small ones in one session are a medium piece of work.
    expect(groupSize(['S', 'S', 'S'])).toBe('M')
    expect(groupSize(['M'])).toBe('M')
  })

  it('never lets a polish task call itself a foundation, the first version, or large', () => {
    expect(polishLabel('core', 'L')).toEqual({ kind: 'feature', size: 'M' })
    expect(polishLabel('slice', 'S')).toEqual({ kind: 'feature', size: 'S' })
    expect(polishLabel('polish', 'M')).toEqual({ kind: 'polish', size: 'M' })
    expect(polishLabel(undefined, undefined)).toEqual({ kind: 'polish', size: 'S' })
    expect(polishLabel('mechanical', 'S')).toEqual({ kind: 'mechanical', size: 'S' })
  })
})

describe('checking each goal', () => {
  const qa = { round: 1, maxRounds: 2, status: 'done' as const, spentUsd: 1, tokens: 10 }
  it('keeps each goal\'s latest check, with what had landed when it was made', () => {
    const one = recordChecks(qa, { M1: { verdict: 'fail', saw: 'No filter' } }, ['a'])
    expect(one).toMatchObject({ checks: { M1: { verdict: 'fail' } }, checkedLanded: { M1: ['a'] } })
    const two = recordChecks(one, { M1: { verdict: 'pass', saw: 'Filters' }, M2: { verdict: 'unsure', saw: '' } }, ['a', 'b'])
    expect(two.checks).toEqual({ M1: { verdict: 'pass', saw: 'Filters' }, M2: { verdict: 'unsure', saw: '' } })
    expect(two.checkedLanded).toEqual({ M1: ['a', 'b'], M2: ['a', 'b'] })
    expect(two.spentUsd).toBe(1)
  })

  it('changes nothing when the look checked no goal', () => {
    expect(recordChecks(qa, {}, ['a'])).toBe(qa)
  })

  it('keeps how each look came out, by its run', () => {
    const one = recordChecks(qa, { M1: { verdict: 'pass', saw: '' }, M2: { verdict: 'fail', saw: '' }, M3: { verdict: 'unsure', saw: '' } }, [], 'r1', 5)
    expect(one.looks).toEqual([{ runId: 'r1', at: 5, total: 3, pass: 1, fail: 1 }])
    const two = recordChecks(one, { M2: { verdict: 'pass', saw: '' } }, [], 'r2', 6)
    expect(two.looks?.map((l) => [l.runId, l.pass, l.total])).toEqual([['r1', 1, 3], ['r2', 1, 1]])
    expect(recordChecks(qa, { M1: { verdict: 'pass', saw: '' } }, []).looks).toBeUndefined()
  })

  it('is off unless asked for', () => {
    expect(start().checkGoals).toBeUndefined()
    expect(initialRun(tasks, { ...OPTS, checkGoals: true }, 1).checkGoals).toBe(true)
  })
})
