import { describe, expect, it } from 'vitest'
import { guessesIn, guessStats, mergeGuesses, openGuesses, settleGuess, withoutGuesses, type Guess } from './guesses'
import { parseKnobs } from './knobs'
import { parsePlan } from './planGraph'
import { buildTaskBlueprint } from '../flows/patterns'
import type { TaskRun } from './planRun'

const LAST = [
  'Built the share link in src/share.ts; open a list and press Share. Verified in the browser.',
  '',
  'GUESS: Shared lists are: read-only | editable by anyone with the link',
  '- **GUESS:** Links expire: never | after 7 days | after 30 days.',
  'GUESS: no options here',
  'GUESS: Shared lists are: editable | read-only',
  'GUESS: The share button sits: in the header | on each list',
  'GUESS: Fourth one: a | b'
].join('\n')

const OVERVIEW = `# Notes - Overview

## Must-haves

1. Share a list with a link

## Assumptions

- A1 Data: this browser | synced
- A2 Who uses it: just me | me and a partner (me and a partner needs A1 = synced)

## Out of scope

- Publishing
`

describe('reading guesses', () => {
  it('reads at most three, each a decision with what was built and real alternatives', () => {
    expect(guessesIn(LAST)).toEqual([
      { decision: 'Shared lists are', chosen: 'read-only', others: ['editable by anyone with the link'] },
      { decision: 'Links expire', chosen: 'never', others: ['after 7 days', 'after 30 days'] },
      { decision: 'The share button sits', chosen: 'in the header', others: ['on each list'] }
    ])
  })

  it('finds none in a plain handoff, and leaves the handoff without them', () => {
    expect(guessesIn('Built it. Tests pass.')).toEqual([])
    expect(guessesIn(undefined)).toEqual([])
    expect(withoutGuesses(LAST)).toBe('Built the share link in src/share.ts; open a list and press Share. Verified in the browser.')
  })

  it('keeps what the person answered when the builder runs again', () => {
    const old: Guess[] = [{ decision: 'Shared lists are', chosen: 'read-only', others: ['editable'], answer: 'kept', knob: 'A3' }, { decision: 'Links expire', chosen: 'never', others: ['after 7 days'] }]
    expect(mergeGuesses(old, [])).toEqual(old)
    const again = mergeGuesses(old, guessesIn('GUESS: Shared lists are: editable | read-only\nGUESS: Sort order: newest | oldest'))
    expect(again.map((g) => [g.decision, g.answer])).toEqual([
      ['Shared lists are', 'kept'],
      ['Sort order', undefined]
    ])
  })
})

describe('settling a guess', () => {
  const g = { decision: 'Shared lists are', chosen: 'read-only', others: ['editable by anyone with the link'] }

  it('becomes the person’s decision, after the last assumption, with their choice first', () => {
    const kept = settleGuess(OVERVIEW, g, 'read-only')
    expect(kept.id).toBe('A3')
    expect(kept.text).toContain('- A2 Who uses it: just me | me and a partner (me and a partner needs A1 = synced)\n- ✓ A3 Shared lists are: read-only | editable by anyone with the link\n\n## Out of scope')
    expect(parseKnobs(kept.text).find((k) => k.id === 'A3')).toMatchObject({ value: 'read-only', settled: true })
    const changed = settleGuess(OVERVIEW, g, 'editable by anyone with the link')
    expect(parseKnobs(changed.text).find((k) => k.id === 'A3')).toMatchObject({ value: 'editable by anyone with the link', options: ['editable by anyone with the link', 'read-only'], settled: true })
  })

  it('takes a choice of the person’s own, and words that would break the line', () => {
    const own = settleGuess(OVERVIEW, { decision: 'Time: format', chosen: '24h | 12h', others: ['12h'] }, 'whatever the phone needs')
    const k = parseKnobs(own.text).find((x) => x.id === 'A3')!
    expect(k).toMatchObject({ name: 'Time - format', value: 'whatever the phone requires', requires: [] })
    expect(k.options).toContain('24h / 12h')
  })

  it('starts the Assumptions section when there is none, and keeps Windows line endings', () => {
    const none = settleGuess('# Notes\r\n\r\n## Must-haves\r\n\r\n1. Share\r\n', g, 'read-only')
    expect(none.id).toBe('A1')
    expect(none.text).toBe('# Notes\r\n\r\n## Must-haves\r\n\r\n1. Share\r\n\r\n## Assumptions\r\n\r\n- ✓ A1 Shared lists are: read-only | editable by anyone with the link\r\n')
    const empty = settleGuess('## Assumptions\n\n## Next\n', g, 'read-only')
    expect(empty.text).toBe('## Assumptions\n\n- ✓ A1 Shared lists are: read-only | editable by anyone with the link\n\n## Next\n')
  })
})

describe('guesses on the board', () => {
  const plan = parsePlan(
    [
      '- [x] 1. **First version.**\n      Covers: M1, M2\n      Needs: none',
      '- [ ] 2. **Share link.**\n      Covers: M1\n      Needs: 1',
      '- [ ] 3. **Docs.**\n      Covers: none\n      Needs: 1'
    ].join('\n\n')
  )
  const tr = (i: number, guesses: Guess[], status: TaskRun['status'] = 'landed'): TaskRun => ({ key: plan[i].key, id: plan[i].id, title: plan[i].title, status, landAttempts: 0, costUsd: 0, tokens: 0, guesses })
  const open = { decision: 'Links expire', chosen: 'never', others: ['after 7 days'] }
  const run = [tr(0, [open]), tr(1, [open, { ...open, decision: 'Shared lists are', answer: 'changed', choice: 'editable' }]), tr(2, [], 'running')]

  it('shows each open guess on its task’s goal row', () => {
    expect(openGuesses(run, plan).map((g) => [g.slot, g.taskId, g.index])).toEqual([
      ['foundation', '1', 0],
      ['M1', '2', 0]
    ])
  })

  it('counts guesses per landed task, and how they were settled', () => {
    expect(guessStats(run)).toEqual({ tasks: 2, guessed: 2, guesses: 3, kept: 0, changed: 1, open: 2, fromPicks: 0 })
  })
})

describe('the builder is told', () => {
  it('to end with at most three guesses, in product words, after its handoff', () => {
    const b = JSON.stringify(buildTaskBlueprint())
    expect(b).toContain('GUESS: <the decision, in product words>: <what you built> | <a real alternative>')
    expect(b).toContain('at most')
  })
})
