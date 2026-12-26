import { describe, expect, it } from 'vitest'
import { steady, STEADY_START, type Steady } from './speech'

const feed = (guesses: string[]): { state: Steady; shown: string }[] => {
  let s = STEADY_START
  return guesses.map((g) => {
    const r = steady(s, g)
    s = r.state
    return { state: s, shown: r.shown.join(' ') }
  })
}

describe('steady live words', () => {
  it('shows the first guess as it is', () => {
    expect(feed(['I want a'])[0].shown).toBe('I want a')
  })

  it('locks words two guesses agree on, ignoring case and punctuation', () => {
    const [, b] = feed(['I want a to-do', 'i want a to-do list.'])
    expect(b.state.locked).toEqual(['i', 'want', 'a', 'to-do'])
    expect(b.shown).toBe('i want a to-do list.')
  })

  it('keeps locked words when a later guess changes its start', () => {
    const r = feed(['a to do list that', 'a to do list that feels', 'H2D list that feels like a ruler'])
    expect(r[2].shown).toBe('a to do list that feels like a ruler')
  })

  it('holds the locked words when a guess lost the thread', () => {
    const r = feed(['the margin and', 'the margin and a', 'something else entirely'])
    expect(r[2].shown).toBe('the margin and a')
  })

  it('a shorter guess neither unlocks nor erases words', () => {
    const r = feed(['one two three', 'one two three four', 'one two'])
    expect(r[2].state.locked).toEqual(['one', 'two', 'three'])
    expect(r[2].shown).toBe('one two three four')
  })
})

describe('steady live words, swapped starts', () => {
  it('one stray guess does not move locked words', () => {
    const r = feed(['a to do', 'a to do list', 'H2D list that feels'])
    expect(r[2].state.locked).toEqual(['a', 'to', 'do'])
    expect(r[2].shown).toBe('a to do list that feels')
  })

  it('two guesses in a row agreeing on a different start replace a wrong early word', () => {
    const r = feed(['One, twenty,', 'One H. a. two.', 'I want a to-do list', 'I want a to-do list that'])
    expect(r[1].state.locked).toEqual(['One'])
    expect(r[3].shown).toBe('I want a to-do list that')
  })
})
