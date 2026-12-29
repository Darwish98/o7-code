import { describe, expect, it } from 'vitest'
import { askedIn, decidedIn, detailParts } from './interviewTalk'

describe('the question, set apart from what leads up to it', () => {
  it('takes the last question, as a real interviewer wrote it', () => {
    const a = askedIn("Career Transit Map it is. The catch: only Microsoft has a public catalogue. I'd keep all three lines but make clear which stations are verified. Which would you like?")
    expect(a.ask).toBe('Which would you like?')
    expect(a.lead).toEqual(["Career Transit Map it is. The catch: only Microsoft has a public catalogue. I'd keep all three lines but make clear which stations are verified."])
  })

  it('keeps a hint after the question, and pages it read apart', () => {
    const a = askedIn('First, the look.\n\nWhich one feels right? Mix them if you like.\n\nSources: [Learn MCP](https://github.com/MicrosoftDocs/mcp) · [Docs](https://learn.microsoft.com/x)')
    expect(a.ask).toBe('Which one feels right?')
    expect(a.lead).toEqual(['First, the look.', 'Mix them if you like.'])
    expect(a.sources.map((s) => s.title)).toEqual(['Learn MCP', 'Docs'])
  })

  it('says so when nothing is asked, and leaves a paragraph-long question where it is', () => {
    expect(askedIn('The plan is **finished**.')).toEqual({ ask: '', lead: ['The plan is finished.'], sources: [] })
    const long = `${'What about this and that and the other thing '.repeat(6)}?`
    expect(askedIn(long).ask).toBe('')
  })
})

it('an option is read in the parts the interviewer named', () => {
  const p = detailParts('Your career as a metro map: every stop is a module. Memorable moments: the line draws itself. Tick one off and the train moves. Look and feel: a warm page, bold colours.')
  expect(p).toEqual([
    { name: '', text: 'Your career as a metro map: every stop is a module.' },
    { name: 'Memorable moments', text: 'The line draws itself. Tick one off and the train moves.' },
    { name: 'Look and feel', text: 'A warm page, bold colours.' }
  ])
  expect(detailParts('One confirmation each time')).toEqual([{ name: '', text: 'One confirmation each time' }])
  expect(detailParts('')).toEqual([])
})

it('what the person decided: the option they picked, or their own words', () => {
  const options = [{ label: 'Ask first', detail: 'One confirmation each time', recommended: true }]
  expect(
    decidedIn([
      { role: 'user', text: 'A branch cleaner' },
      { role: 'agent', text: 'Good. What should delete do?', options },
      { role: 'user', text: 'Ask first - One confirmation each time' },
      { role: 'agent', text: 'Who is it for?' },
      { role: 'user', text: 'Just me' }
    ]).map((d) => [d.asked, d.answer])
  ).toEqual([
    ['', 'A branch cleaner'],
    ['What should delete do?', 'Ask first'],
    ['Who is it for?', 'Just me']
  ])
})
