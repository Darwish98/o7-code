import { describe, expect, it } from 'vitest'
import { addTask, analyzeGraph, applyNeeds, dependentsOf, editTask, normalizePlan, parsePlan, removeTask, sequentialNeeds, taskBrief, tickTasks, untickAll } from './planGraph'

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
