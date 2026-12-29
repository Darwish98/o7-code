import { describe, expect, it } from 'vitest'
import { addTask, analyzeGraph, followsOf, applyNeeds, dependentsOf, editTask, isQueue, normalizePlan, parsePlan, removeTask, sequentialNeeds, sharesArea, stepsOf, taskBrief, tickTasks, turnsOf, untickAll } from './planGraph'

const PLAN = `# Slug tool - Plan

Some intro text.

- [x] 1. **Scaffold.** Set up the project.
      Why: everything builds on it.
      Done when: \`npm test\` runs.
      Needs: none

- [ ] 2. **Slugify.** Add src/slug.js.
      Done when: a test passes.
      Needs: 1

- [ ] 3. **Word count.** Add src/words.js.
      Done when: a test passes.

## Later

Notes that are not tasks.
`

describe('a plan written as one queue', () => {
  const task = (id: number, needs: string, more = ''): string => `- [${id === 9 ? 'x' : ' '}] ${id}. **T${id}.**\n${more}      Needs: ${needs}\n`
  const queue = [task(1, 'none'), task(2, '1'), task(3, '2'), task(4, '3')].join('\n')

  it('is noticed, but not a short one, one with parts, or one that already splits', () => {
    expect(isQueue(parsePlan(queue))).toBe(true)
    expect(isQueue(parsePlan([task(1, 'none'), task(2, '1'), task(3, '2')].join('\n')))).toBe(false)
    expect(isQueue(parsePlan([task(1, 'none'), task(2, '1'), task(3, '1'), task(4, '3')].join('\n')))).toBe(false)
    expect(isQueue(parsePlan([task(1, 'none'), task(2, '1', '      Area: map\n'), task(3, '2'), task(4, '3')].join('\n')))).toBe(false)
  })

  it('gets its new order written, and counts its steps with turns in them', () => {
    const next = applyNeeds(queue, { 1: [], 2: ['1'], 3: ['1'], 4: ['1'] }, { 2: ['map'], 3: ['list'], 4: ['map'] }, true)
    const tasks = parsePlan(next)
    expect(tasks.map((t) => t.needs)).toEqual([[], ['1'], ['1'], ['1']])
    expect(tasks.map((t) => t.area)).toEqual([undefined, ['map'], ['list'], ['map']])
    expect([stepsOf(parsePlan(queue)), stepsOf(tasks), stepsOf([])]).toEqual([4, 3, 0])
    // Without being asked, what a plan already says stays.
    expect(applyNeeds(queue, { 4: [] }, { 4: ['map'] })).toBe(queue)
  })
})

describe('parts of the app', () => {
  const task = (id: string, area: string, needs = 'none'): string => `- [ ] ${id}. **T${id}.**\n      ${area ? `Area: ${area}\n      ` : ''}Needs: ${needs}\n`
  const plan = (...items: string[]) => parsePlan(items.join('\n'))

  it('reads the parts a task changes, however they are written', () => {
    const [a, b, c] = plan(task('1', 'Map, Station panel'), task('2', ''), task('3', 'none'))
    expect(a.area).toEqual(['map', 'station-panel'])
    expect(b.area).toBeUndefined()
    expect(c.area).toEqual([])
    expect(sharesArea(a, { area: ['station-panel'] })).toBe(true)
    expect(sharesArea(a, { area: ['all'] })).toBe(true)
    expect(sharesArea(a, b)).toBe(false)
    expect(sharesArea(b, { area: ['all'] })).toBe(false)
  })

  it('puts tasks of one part one after the other, in the order of the plan', () => {
    const t = plan(task('1', 'all'), task('2', 'map', '1'), task('3', 'export', '1'), task('4', 'map', '1'), task('5', 'map, export', '1'))
    expect(turnsOf(t)).toEqual({ '1': [], '2': [], '3': [], '4': ['2'], '5': ['4', '3'] })
  })

  it('never makes a loop: what needs a later task goes after it', () => {
    const t = plan(task('1', 'map', '2'), task('2', 'map'), task('3', 'map'))
    expect(turnsOf(t)).toEqual({ '1': [], '2': [], '3': ['1'] })
  })
})

describe('parsePlan', () => {
  it('reads tasks, status, done-when and needs', () => {
    const t = parsePlan(PLAN)
    expect(t.map((x) => x.id)).toEqual(['1', '2', '3'])
    expect(t[0]).toMatchObject({ title: 'Scaffold', done: true, needs: [], doneWhen: '`npm test` runs.' })
    expect(t[1]).toMatchObject({ title: 'Slugify', done: false, needs: ['1'], detail: 'Add src/slug.js.' })
  })

  it('tells "needs nothing" apart from "nobody said"', () => {
    const t = parsePlan(PLAN)
    expect(t[0].needs).toEqual([])
    expect(t[2].needs).toBeNull()
  })

  it('stops an item at a heading or an unindented paragraph', () => {
    const t = parsePlan(PLAN)
    expect(PLAN.split('\n').slice(t[2].start, t[2].end).join('\n')).not.toContain('Later')
    expect(parsePlan('- [ ] 1. A\n\nA paragraph.\n\n- [ ] 2. B\n')[0].end).toBe(1)
  })

  it('reads items with no number or no bold title', () => {
    const t = parsePlan('- [ ] First thing\n- [X] Second thing. With more.\n')
    expect(t.map((x) => [x.id, x.title, x.done])).toEqual([
      ['1', 'First thing', false],
      ['2', 'Second thing', true]
    ])
  })

  it('gives the same key to a renumbered item', () => {
    expect(parsePlan('- [ ] 7. **Login form.**')[0].key).toBe(parsePlan('- [ ] 2. **Login form.**')[0].key)
  })

  it('handles Windows line endings', () => {
    const t = parsePlan('- [ ] 1. **A.**\r\n      Needs: none\r\n\r\n- [ ] 2. **B.**\r\n      Needs: 1\r\n')
    expect(t[1].needs).toEqual(['1'])
  })
})

describe('analyzeGraph', () => {
  const graph = (s: string) => analyzeGraph(parsePlan(s))

  it('lays tasks out by their longest chain', () => {
    const g = graph('- [ ] 1. **A.**\n      Needs: none\n\n- [ ] 2. **B.**\n      Needs: 1\n\n- [ ] 3. **C.**\n      Needs: none\n\n- [ ] 4. **D.**\n      Needs: 2, 3\n')
    expect(g.layer).toEqual({ 1: 0, 2: 1, 3: 0, 4: 2 })
    expect(g.cycle).toBeNull()
  })

  it('finds a cycle and names it', () => {
    const g = graph('- [ ] 1. **A.**\n      Needs: 3\n\n- [ ] 2. **B.**\n      Needs: 1\n\n- [ ] 3. **C.**\n      Needs: 2\n')
    expect(g.cycle).toHaveLength(3)
    expect(new Set(g.cycle)).toEqual(new Set(['1', '2', '3']))
  })

  it('treats a task needing itself as a cycle', () => {
    expect(graph('- [ ] 1. **A.**\n      Needs: 1\n').cycle).toEqual(['1'])
  })

  it('reports a need that names no task', () => {
    expect(graph('- [ ] 1. **A.**\n      Needs: 9\n').unknown).toEqual({ 1: ['9'] })
  })
})

describe('edits', () => {
  it('numbers items and separates neighbours', () => {
    const out = normalizePlan('- [ ] First\n- [x] Second\n')
    expect(parsePlan(out).map((t) => t.id)).toEqual(['1', '2'])
    expect(out).toContain('First\n\n- [x] 2.')
  })

  it('leaves a clean plan alone', () => {
    expect(normalizePlan(PLAN)).toBe(PLAN)
  })

  it('splits duplicate numbers apart', () => {
    expect(parsePlan(normalizePlan('- [ ] 1. A\n\n- [ ] 1. B\n')).map((t) => t.id)).toEqual(['1', '2'])
  })

  it('edits title, done-when and needs in place, keeping the rest', () => {
    const out = editTask(PLAN, '2', { title: 'Slug it', doneWhen: 'it works', needs: [] })
    const t = parsePlan(out)[1]
    expect(t).toMatchObject({ title: 'Slug it', doneWhen: 'it works', needs: [], detail: 'Add src/slug.js.' })
    expect(out).toContain('Why: everything builds on it.')
    expect(out).toContain('## Later')
  })

  it('writes inferred needs only where none were given', () => {
    const out = applyNeeds(PLAN, { 2: ['3'], 3: ['1'] })
    const t = parsePlan(out)
    expect(t[1].needs).toEqual(['1'])
    expect(t[2].needs).toEqual(['1'])
  })

  it('adds a task with the next number, after the last item', () => {
    const { text, id } = addTask(PLAN, 'Docs', 'README exists', ['2'])
    expect(id).toBe('4')
    expect(parsePlan(text)[3]).toMatchObject({ title: 'Docs', needs: ['2'], doneWhen: 'README exists' })
    expect(text.indexOf('Docs')).toBeLessThan(text.indexOf('## Later'))
  })

  it('adds the first task to an empty plan', () => {
    expect(parsePlan(addTask('# Plan\n', 'A', '', []).text)[0].title).toBe('A')
  })

  it('removes a task and every need of it', () => {
    const t = parsePlan(removeTask(PLAN, '1'))
    expect(t.map((x) => x.id)).toEqual(['2', '3'])
    expect(t[0].needs).toEqual([])
  })

  it('never edits a task that is not there', () => {
    expect(editTask(PLAN, '99', { title: 'x' })).toBe(PLAN)
    expect(removeTask(PLAN, '99')).toBe(PLAN)
  })

  it('reads an unsaid plan in order', () => {
    expect(sequentialNeeds(parsePlan('- [ ] 1. A\n\n- [ ] 2. B\n\n- [ ] 3. C\n      Needs: 1\n'))).toEqual({ 1: [], 2: ['1'], 3: ['1'] })
  })

  it('briefs a task with only its own text', () => {
    const b = taskBrief(PLAN, '2')
    expect(b.split('\n')[0]).toBe('Slugify')
    expect(b).toContain('a test passes')
    expect(b).not.toContain('Needs:')
    expect(b).not.toContain('Scaffold')
  })
})

describe('what a task says about itself', () => {
  const TEXT = `- [ ] 1. **Court.** Add a floor and lines.
      Done when: a test sees the floor mesh.
      In the app: the hoop stands on a lit court.
      Kind: ui · Size: m
      Needs: none

- [ ] 2. **Docs.**
      Kind: mechanical
      Size: S
      Needs: 1
`

  it('reads its In the app, Kind and Size lines', () => {
    const [court, docs] = parsePlan(TEXT)
    expect(court).toMatchObject({ inApp: 'the hoop stands on a lit court.', kind: 'ui', size: 'M', doneWhen: 'a test sees the floor mesh.' })
    expect(docs).toMatchObject({ kind: 'mechanical', size: 'S', inApp: '' })
  })

  it('keeps the labels out of the builder\'s brief, and what a person sees in it', () => {
    const brief = taskBrief(TEXT, '1')
    expect(brief).toContain('In the app: the hoop stands on a lit court.')
    expect(brief).not.toContain('Kind:')
  })

  it('writes them for a new task, on one line each', () => {
    const { text, id } = addTask(TEXT, 'Swish effects.', 'a test sees the burst', ['1'], { detail: 'Particles\non a basket.', inApp: 'a basket bursts into light', kind: 'polish', size: 'S' })
    const t = parsePlan(text).find((x) => x.id === id)!
    expect(t).toMatchObject({ title: 'Swish effects', detail: 'Particles on a basket.', inApp: 'a basket bursts into light', kind: 'polish', size: 'S', needs: ['1'] })
  })

  it('writes the one goal a new task covers, and nothing that is not a goal', () => {
    const t = (covers: string[]) => parsePlan(addTask(TEXT, 'Softer colours', 'the person keeps it', [], { covers }).text).at(-1)!
    expect(t(['D1']).covers).toEqual(['D1'])
    expect(t(['D1', 'x; rm -rf'])).toMatchObject({ covers: ['D1'] })
    expect(addTask(TEXT, 'Softer colours', 'the person keeps it', [], { covers: ['nope'] }).text).not.toContain('Covers:')
    expect(parsePlan(addTask(TEXT, 'Links expire', 'a test', [], { restsOn: ['A3', 'x'] }).text).at(-1)!.restsOn).toEqual(['A3'])
  })

  it('counts the open tasks waiting on each', () => {
    expect(dependentsOf(parsePlan(TEXT))).toEqual({ '1': 1, '2': 0 })
  })
})

describe('starting a plan over', () => {
  it('unticks every task and changes nothing else', () => {
    const text = '# Plan\r\n\r\n- [x] 1. **One.** Done [x] in prose.\r\n      Done when: it works.\r\n- [X] 2. **Two.**\r\n- [ ] 3. **Three.**\r\n'
    const out = untickAll(text)
    expect(parsePlan(out).map((t) => t.done)).toEqual([false, false, false])
    expect(out).toContain('Done [x] in prose.')
    expect(out).toBe(text.replace('- [x] 1.', '- [ ] 1.').replace('- [X] 2.', '- [ ] 2.'))
  })
})

describe('ticking tasks', () => {
  it('ticks only the tasks named, and says when nothing changed', () => {
    const text = '# Plan\r\n\r\n- [ ] 1. **One.** a\r\n- [x] 2. **Two.** b\r\n- [ ] 3. **Three.** c\r\n- [ ] 10. **Ten.** d\r\n'
    const t = tickTasks(text, ['1', '2', '10'])
    expect(t.changed).toBe(true)
    expect(t.text).toBe('# Plan\r\n\r\n- [x] 1. **One.** a\r\n- [x] 2. **Two.** b\r\n- [ ] 3. **Three.** c\r\n- [x] 10. **Ten.** d\r\n')
    expect(tickTasks(t.text, ['2', '99']).changed).toBe(false)
  })
})

describe('followsOf', () => {
  const plan = `- [x] 1. **Map.** All.
      Covers: M1
      Area: all
      Needs: none

- [x] 2. **Lines.** Two clouds.
      Covers: M3
      Area: lines
      Needs: 1

- [x] 3. **Docs.** Words.
      Area: docs
      Needs: none

- [x] 4. **Shrinks to fit.** Task 1 built "scrolls"; the person says "shrinks" (A3). Change that, and nothing else.
      Needs: none

- [x] 5. **Badges.** On every map.
      Covers: M3
      Kind: ui · Size: M · From: try-out 1
      Needs: none

- [ ] 6. **Something else.**
      Needs: none
`
  it('what was added later stands after what it grew out of; what was planned side by side stays so', () => {
    expect(followsOf(parsePlan(plan))).toEqual({ '4': '1', '5': '2', '6': '1' })
  })
  it('a hand-written plan with no areas is left as it is', () => {
    expect(followsOf(parsePlan('- [ ] 1. **A.**\n      Needs: none\n\n- [ ] 2. **B.**\n      Needs: none\n'))).toEqual({})
  })
})
