import { describe, expect, it } from 'vitest'
import { askedFor, blastRadius, parseKnobs, setKnob } from './knobs'
import { parsePlan } from './planGraph'

const OVERVIEW = `# Spend - Overview

## Must-haves

1. **Add an expense** with an amount, a category and a date.
2. **See this month as charts**, by category and by day.
3. **Keep the data** across reloads.

## Assumptions

- A1 Currency: € | $ | £
- **A2 Who uses it**: just me | me and a partner (me and a partner needs A3 = synced)
- A3 Data: this browser | synced
- Dates are shown in the local format.

## Roadmap

1. Later: budgets.
`

const DIRECTION = `## Signature moments

- Coins drop into the jar as you add.
- The month closes with a summary.
`

const PLAN = `## Items

- [x] 1. **Log a line, see your month.** Everything asked for.
      Covers: M1, M2, M3
      Rests on: A1, A2
      Needs: none

- [ ] 2. **Charts by category.** Donut and bars.
      Covers: M2
      Rests on: none
      Needs: 1

- [ ] 3. **Keep data safe.** Export and undo.
      Covers: M3
      Rests on: A3
      Needs: 1

- [ ] 4. **Make it feel alive.** Motion.
      Covers: D1, D2
      Needs: 2, 3
`

describe('knobs', () => {
  it('reads the assumptions with options as knobs, and leaves plain notes alone', () => {
    const knobs = parseKnobs(OVERVIEW)
    expect(knobs.map((k) => [k.id, k.name, k.value, k.options.length])).toEqual([
      ['A1', 'Currency', '€', 3],
      ['A2', 'Who uses it', 'just me', 2],
      ['A3', 'Data', 'this browser', 2]
    ])
    expect(knobs[1].requires).toEqual([{ when: 'me and a partner', knob: 'A3', value: 'synced' }])
  })

  it('flips a knob by moving the chosen option first, and flips what that option needs', () => {
    const { text, changes } = setKnob(OVERVIEW, 'A2', 'me and a partner')
    expect(changes).toEqual([
      { id: 'A2', name: 'Who uses it', from: 'just me', to: 'me and a partner' },
      { id: 'A3', name: 'Data', from: 'this browser', to: 'synced' }
    ])
    const after = parseKnobs(text)
    expect(after.find((k) => k.id === 'A2')!.value).toBe('me and a partner')
    expect(after.find((k) => k.id === 'A2')!.requires).toHaveLength(1)
    expect(after.find((k) => k.id === 'A3')!.value).toBe('synced')
    // Nothing else in the file moved.
    expect(text.split('\n').filter((l, i) => l !== OVERVIEW.split('\n')[i])).toHaveLength(2)
    // Choosing what is already chosen, or an option that does not exist, changes nothing.
    expect(setKnob(OVERVIEW, 'A1', '€').changes).toEqual([])
    expect(setKnob(OVERVIEW, 'A1', 'yen').text).toBe(OVERVIEW)
  })

  it('knows what each Covers reference stands for, in the words of the documents', () => {
    const asked = askedFor(OVERVIEW, DIRECTION)
    expect(asked.M1).toBe('Add an expense with an amount, a category and a date.')
    expect(asked.M3).toBe('Keep the data across reloads.')
    expect(asked.D2).toBe('The month closes with a summary.')
  })

  it('reads Covers and Rests on from the plan, and says what a flip would touch', () => {
    const tasks = parsePlan(PLAN)
    expect(tasks[0].covers).toEqual(['M1', 'M2', 'M3'])
    expect(tasks[0].restsOn).toEqual(['A1', 'A2'])
    expect(tasks[1].restsOn).toEqual([])
    expect(tasks[3].restsOn).toBeUndefined()
    // Currency: item 1 rests on it, and everything built on item 1 may move with it.
    expect(blastRadius(tasks, ['A1'])).toEqual({ direct: ['1'], downstream: ['2', '3', '4'] })
    // Where data lives: only item 3, and the finish that needs it.
    expect(blastRadius(tasks, ['A3'])).toEqual({ direct: ['3'], downstream: ['4'] })
    expect(blastRadius(tasks, [])).toEqual({ direct: [], downstream: [] })
  })
})

describe('knobs the person settled', () => {
  const doc = '## Assumptions\n\n- ✓ A1 Currency: € | $\n- A2 Data: this browser | synced (synced needs A1 = $)\n'
  it('a tick marks a knob the person chose', () => {
    expect(parseKnobs(doc).map((k) => [k.id, k.value, k.settled])).toEqual([
      ['A1', '€', true],
      ['A2', 'this browser', false]
    ])
  })
  it('a flip by the person ticks every knob it changes, and keeps an existing tick single', () => {
    const { text, changes } = setKnob(doc, 'A2', 'synced', { settle: true })
    expect(changes.map((c) => c.id)).toEqual(['A2', 'A1'])
    expect(text).toContain('- ✓ A2 Data: synced | this browser (synced needs A1 = $)')
    expect(text).toContain('- ✓ A1 Currency: $ | €')
    expect(text).not.toContain('✓ ✓')
  })
  it('settling the option already in use only adds the tick', () => {
    const { text, changes } = setKnob(doc, 'A2', 'this browser', { settle: true })
    expect(changes).toEqual([])
    expect(text).toContain('- ✓ A2 Data: this browser | synced')
  })
  it('a flip without settle leaves ticks as they are', () => {
    expect(setKnob(doc, 'A2', 'synced').text).toContain('- A2 Data: synced | this browser')
  })
})
