import { describe, expect, it } from 'vitest'
import { parseProxyAnswers, proxyPrompt } from './proxy'
import type { Guess } from './guesses'

const guesses: Guess[] = [
  { decision: 'Lists are', chosen: 'private', others: ['shared with a link'] },
  { decision: 'Dark mode', chosen: 'follows the system', others: ['always light'] },
  { decision: 'Undo', chosen: 'none', others: ['5 seconds'], answer: 'kept' }
]

describe('the proxy that answers from the person’s picks', () => {
  it('keeps decided answers that quote a pick, and maps a choice to its option', () => {
    const raw = {
      answers: [
        { index: 0, decided: true, choice: 'Shared With A Link', cite: 'OVERVIEW, Decisions you made: "Lists can be shared"' },
        { index: 1, decided: false, choice: 'always light', cite: 'nothing decides this' }
      ]
    }
    expect(parseProxyAnswers(raw, guesses)).toEqual([{ index: 0, choice: 'shared with a link', cite: 'OVERVIEW, Decisions you made: "Lists can be shared"' }])
  })

  it('drops answers without a pick to cite, for settled or unknown guesses, and repeats', () => {
    const raw = {
      answers: [
        { index: 1, decided: true, choice: 'always light', cite: 'taste' },
        { index: 2, decided: true, choice: '5 seconds', cite: 'DIRECTION: "Mistakes are cheap"' },
        { index: 7, decided: true, choice: 'x', cite: 'OVERVIEW: "something long"' },
        { index: 0, decided: true, choice: 'private', cite: 'OVERVIEW, Must-haves: "My lists are mine"' },
        { index: 0, decided: true, choice: 'shared with a link', cite: 'OVERVIEW, Must-haves: "Share a list"' }
      ]
    }
    expect(parseProxyAnswers(raw, guesses)).toEqual([{ index: 0, choice: 'private', cite: 'OVERVIEW, Must-haves: "My lists are mine"' }])
    expect(parseProxyAnswers('nonsense', guesses)).toEqual([])
    expect(parseProxyAnswers({ answers: 'x' }, guesses)).toEqual([])
  })

  it('asks only about open guesses, and never to decide by taste', () => {
    const p = proxyPrompt(guesses, 'planning')
    expect(p).toContain('Lists are')
    expect(p).toContain('Dark mode')
    expect(p).not.toContain('5 seconds')
    expect(p.toLowerCase()).toContain('taste')
  })
})
