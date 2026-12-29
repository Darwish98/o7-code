import { describe, expect, it } from 'vitest'
import { applyTurn, compilePackage, emptySections, guessesOf, mergeAssumptions, parseChanges, parsePreview, parseTurn, pickedOption, reviseAssumptions } from './interview'
import { parseKnobs } from './knobs'


describe('option previews', () => {
  it('keeps a valid layout, clamped to the grid', () => {
    const p = parsePreview({ kind: 'layout', blocks: [{ x: 10, y: 0, w: 99, h: 99, label: 'A very long label indeed' }] })
    expect(p).toEqual({ kind: 'layout', blocks: [{ x: 10, y: 0, w: 2, h: 8, label: 'A very long la' }] })
  })

  it('only accepts real hex colours, so nothing else reaches a style', () => {
    expect(parsePreview({ kind: 'palette', colors: ['#112233', 'url(x)', 'red', '#445566'] })).toEqual({ kind: 'palette', colors: ['#112233', '#445566'] })
    expect(parsePreview({ kind: 'palette', colors: ['red', 'blue'] })).toBeUndefined()
  })

  it('drops a malformed picture and keeps the option', () => {
    expect(parsePreview('nope')).toBeUndefined()
    expect(parsePreview({ kind: 'video' })).toBeUndefined()
    const r = parseTurn({ message: 'Pick', sections: [], options: [{ label: 'A', preview: { kind: 'flow', steps: [] } }] }, new Set())
    expect(r.ok && r.turn.options[0]).toEqual({ label: 'A', detail: '', recommended: false })
  })

  it('carries a good picture through a turn', () => {
    const r = parseTurn({ message: 'Pick', sections: [], options: [{ label: 'A', preview: { kind: 'flow', steps: ['one', 'two'] } }] }, new Set())
    expect(r.ok && r.turn.options[0].preview).toEqual({ kind: 'flow', steps: ['one', 'two'] })
  })
})

describe('choices', () => {
  const options = [{ label: 'Ask first', detail: 'One confirmation', recommended: true }]

  it('recognises what the picker sends, and not a free answer', () => {
    expect(pickedOption(options, 'Ask first - One confirmation')?.label).toBe('Ask first')
    expect(pickedOption(options, 'Ask first')?.label).toBe('Ask first')
    expect(pickedOption(options, 'I would rather ask first, mostly')).toBeNull()
  })

  it('writes them into the plan word for word', () => {
    const { files } = compilePackage(emptySections(), [], 'Demo', ['Delete behaviour? **Ask first**'])
    expect(files.find((f) => f.path.endsWith('OVERVIEW.md'))!.content).toContain('- Delete behaviour? **Ask first**')
  })
})

describe('assumptions written as knobs', () => {
  it('keeps one line per knob when a turn corrects it, and writes them so the app can read them as knobs', () => {
    const turn = (assumptions: string[]) => ({ message: '', options: [], sections: [], assumptions })
    let state = applyTurn(emptySections(), [], turn(['A1 Currency: € | $', 'Dates use the local format.']))
    state = applyTurn(state.sections, state.assumptions, turn(['A1 Currency: $ | €', 'A2 Data: this browser | synced']))
    expect(state.assumptions).toEqual(['A1 Currency: $ | €', 'Dates use the local format.', 'A2 Data: this browser | synced'])
    const overview = compilePackage(state.sections, state.assumptions, 'Demo').files.find((f) => f.path.endsWith('OVERVIEW.md'))!.content
    expect(parseKnobs(overview).map((k) => `${k.id} ${k.value}`)).toEqual(['A1 $', 'A2 this browser'])
  })
})

describe('each guess is listed once', () => {
  const after = (turns: string[][], settled: string[] = []) => turns.reduce((list, t) => mergeAssumptions(list, t, settled), [] as string[])

  it('a real interview that listed four guesses twice: the ✓ version takes the place of the guess', () => {
    // What the interviewer sent, turn by turn (2026-12-26). Every ✓ line used to be added below its own guess.
    const list = after([
      ['The repo is empty.', 'A1 Platform: web app | desktop app', 'A3 AI model: Claude API | local model', 'A4 Providers in v1: Learn only | all three', 'A6 Language: English | multilingual'],
      ['A4 Providers in v1: all three, Azure verified | Azure only'],
      ['✓ A4 Providers in v1: all three, Azure verified | Azure only', 'A1 Platform: web app | desktop app'],
      ['✓ A1 Platform: web app | desktop app', '✓ A3 AI model: Claude API | local model', '✓ A4 Providers in v1: all three, Azure verified | Azure only', 'A7 Timetable: dates | hours'],
      ['A6 Language: English | multilingual', '✓ A7 Timetable: dates | hours']
    ])
    expect(list).toEqual([
      'The repo is empty.',
      '✓ A1 Platform: web app | desktop app',
      '✓ A3 AI model: Claude API | local model',
      '✓ A4 Providers in v1: all three, Azure verified | Azure only',
      'A6 Language: English | multilingual',
      '✓ A7 Timetable: dates | hours'
    ])
    expect(guessesOf(list)).toEqual(['The repo is empty.', 'A6 Language: English | multilingual'])
  })

  it('keeps a ✓ when the same choice is said again without one, and drops it when the choice changed', () => {
    expect(after([['✓ A1 Data: local | synced'], ['A1 Data: local | synced']])).toEqual(['✓ A1 Data: local | synced'])
    expect(after([['✓ A1 Data: local | synced'], ['A1 Data: synced | local']])).toEqual(['A1 Data: synced | local'])
  })

  it('the same topic under a new number keeps the number the plan already names', () => {
    expect(after([['A1 Platform: web | desktop'], ['A9 Platform: desktop | web']])).toEqual(['A1 Platform: desktop | web'])
    // Settled by the person: a new number is no way around it.
    expect(mergeAssumptions(['A1 Platform: web | desktop'], ['A9 Platform: desktop | web'], ['A1=web'])).toEqual(['A1 Platform: web | desktop'])
  })

  it('a sentence said again in other punctuation, bold or with a ✓ is the same one; a different sentence is not', () => {
    expect(after([['The repo is empty.'], ['the repo is **empty**'], ['✓ The repo is empty.'], ['Tests run offline.']])).toEqual(['✓ The repo is empty.', 'Tests run offline.'])
  })

  it('cleans up a list that already has doubles', () => {
    expect(mergeAssumptions(['A1 Data: local | synced', '✓ A1 Data: local | synced'], [])).toEqual(['✓ A1 Data: local | synced'])
  })
})

describe('writing the plan documents from what an agent said', () => {
  it('does not repeat a heading the agent wrote into a section, nor assumptions it already listed', () => {
    // As a real Codex interview wrote them: each section starting with its own heading, the list inside.
    const sections = emptySections().map((s) =>
      s.id === 'goal' ? { ...s, content: '## Goal\n\nQuick everyday sums.' } : s.id === 'assumptions' ? { ...s, content: '## Assumptions\n- A1 Scope: four operations | more' } : s
    )
    const overview = compilePackage(sections, ['A1 Scope: four operations | more', 'A2 Sound: silent | key sounds'], 'Calc').files.find((f) => f.path.endsWith('OVERVIEW.md'))!.content
    expect(overview.match(/^## Goal$/gm)).toHaveLength(1)
    expect(overview.match(/^## Assumptions$/gm)).toHaveLength(1)
    expect(overview.match(/A1 Scope/g)).toHaveLength(1)
    expect(overview).toContain('- A2 Sound: silent | key sounds')
    expect(overview).toContain('Quick everyday sums.')
  })

  it('knows a bold assumption is the same one', () => {
    // The second real Codex run wrote "**A3 Keyboard mapping:**" in the section, and the plain line came again below it.
    const sections = emptySections().map((s) => (s.id === 'assumptions' ? { ...s, content: '- **A1 Scope:** four operations | more' } : s))
    const overview = compilePackage(sections, ['A1 Scope: four operations | more', 'A2 Sound: silent | key sounds'], 'Calc').files.find((f) => f.path.endsWith('OVERVIEW.md'))!.content
    expect(overview.match(/A1 Scope/g)).toHaveLength(1)
    expect(overview).toContain('- A2 Sound: silent | key sounds')
  })
})

describe('what the person settled, in the written plan', () => {
  // As a real interview wrote it: the planner listed the knobs in the section itself and said "(chosen)" in words.
  const body = [
    '- A1 Storage: localStorage (single JSON blob, key `ink-ruled:v1`) | IndexedDB',
    '- A2 Adding tags: inline #tags in the text (chosen) | a separate tag field',
    '- A3 Filter: several tags combined (chosen; a line must have all selected tags) | one tag at a time',
    '- A4 Done items: sink to the bottom | stay in place, struck through',
    '- A5 Platform: desktop and phone browsers (responsive) | desktop only',
    '- A6 Order: oldest at top | newest at top',
    '- The stack is Rust (chosen): Leptos compiled to WebAssembly.'
  ].join('\n')
  const sections = emptySections().map((s) => (s.id === 'assumptions' ? { ...s, content: body } : s))
  // Ticked in the interview before the planner added detail to A1; A4 picked in answer to a question.
  const settled = ['A1=localstorage', 'A5=desktop and phone browsers (responsive)', 'sound is off by default.']
  const choices = ['Done items: **sink to the bottom**', 'Ink & Ruled it is. Next question: how should you add tags? **Inline #tags**', '**Rust**']
  const overview = compilePackage(sections, ['A1 Storage: localStorage | IndexedDB', 'Sound is off by default.', 'Tags are lowercase.'], 'Ink', choices, settled).files.find((f) => f.path.endsWith('OVERVIEW.md'))!.content

  it('marks every knob the person ticked, picked or was said to have chosen, and nothing else', () => {
    expect(parseKnobs(overview).map((k) => `${k.id} ${k.settled ? 'yours' : 'guessed'}`)).toEqual(['A1 yours', 'A2 yours', 'A3 yours', 'A4 yours', 'A5 yours', 'A6 guessed'])
  })

  it('takes "(chosen)" out of the words, keeping any detail it carried', () => {
    expect(overview).not.toMatch(/chosen/i)
    expect(overview).toContain('- ✓ A2 Adding tags: inline #tags in the text | a separate tag field')
    expect(overview).toContain('- ✓ A3 Filter: several tags combined (a line must have all selected tags) | one tag at a time')
    expect(overview).toContain('- ✓ The stack is Rust: Leptos compiled to WebAssembly.')
  })

  it('marks the plain notes the person kept, and lists each assumption once', () => {
    expect(overview).toContain('- ✓ Sound is off by default.')
    expect(overview).toContain('- Tags are lowercase.')
    expect(overview.match(/A1 Storage/g)).toHaveLength(1)
  })

  it('counts an assumption the interviewer marked ✓ as settled in the interview too', () => {
    expect(guessesOf(['✓ A1 Data: this browser | synced', 'A2 Who: me | a team'], [])).toEqual(['A2 Who: me | a team'])
  })
})

describe('settling assumptions', () => {
  const base = { assumptions: ['A1 Data: this browser | synced', 'A2 Who: just me | a team (a team needs A1 = synced)', 'No login'], settled: [] as string[], choices: [] as string[] }

  it('every assumption starts as a guess; keeping one makes it the person\'s, and costs no turn', () => {
    expect(guessesOf(base.assumptions)).toHaveLength(3)
    const r = reviseAssumptions(base, [{ assumption: 'No login', keep: true }, { assumption: base.assumptions[0], keep: true }])
    expect(r.said).toEqual([])
    expect(r.assumptions).toEqual(base.assumptions)
    expect(guessesOf(r.assumptions, r.settled)).toEqual([base.assumptions[1]])
  })

  it('another option moves the knob, settles any knob it forces, and joins the decisions', () => {
    const r = reviseAssumptions(base, [{ assumption: base.assumptions[1], option: 'a team' }])
    expect(r.assumptions[0]).toBe('A1 Data: synced | this browser')
    expect(r.assumptions[1]).toMatch(/^A2 Who: a team \| just me/)
    expect(guessesOf(r.assumptions, r.settled)).toEqual(['No login'])
    expect(r.choices).toEqual(['Who: **a team**', 'Data: **synced**'])
    expect(r.said).toEqual(['A2 Who: "a team" instead of "just me"', 'A1 Data: "synced" instead of "this browser"'])
  })

  it("the person's own words replace a guess, which then cannot come back", () => {
    const r = reviseAssumptions(base, [{ assumption: 'No login', text: '  Sign in with   email ' }])
    expect(r.assumptions).toEqual(base.assumptions.slice(0, 2))
    expect(r.choices).toEqual(['**Sign in with email**'])
    expect(r.said).toEqual(['Instead of "No login": Sign in with email'])
    const again = applyTurn(emptySections(), r.assumptions, { message: 'm', options: [], sections: [], assumptions: ['No login', 'Dark mode'] }, r.settled)
    expect(again.assumptions).toEqual([...base.assumptions.slice(0, 2), 'Dark mode'])
  })

  it('the interviewer cannot flip a knob the person settled', () => {
    const r = reviseAssumptions(base, [{ assumption: base.assumptions[0], keep: true }])
    const next = applyTurn(emptySections(), r.assumptions, { message: 'm', options: [], sections: [], assumptions: ['A1 Data: synced | this browser'] }, r.settled)
    expect(next.assumptions[0]).toBe('A1 Data: this browser | synced')
    // A knob nobody settled can still be changed by the interviewer, as before.
    const free = applyTurn(emptySections(), base.assumptions, { message: 'm', options: [], sections: [], assumptions: ['A1 Data: synced | this browser'] })
    expect(free.assumptions[0]).toBe('A1 Data: synced | this browser')
  })

  it('a change to something that is not there, or empty words, does nothing', () => {
    const r = reviseAssumptions(base, [{ assumption: 'Gone', keep: true }, { assumption: 'No login', text: '   ' }, { assumption: base.assumptions[0], option: 'nowhere' }])
    expect(r).toEqual({ assumptions: base.assumptions, settled: [], choices: [], said: [] })
  })

  it('settled ones are ticked in OVERVIEW, where the plan map reads the tick', () => {
    const sections = emptySections()
    const r = reviseAssumptions(base, [{ assumption: base.assumptions[0], keep: true }, { assumption: 'No login', keep: true }])
    const overview = compilePackage(sections, r.assumptions, 'X', r.choices, r.settled).files.find((f) => f.path.endsWith('OVERVIEW.md'))!.content
    expect(overview).toContain('- ✓ A1 Data: this browser | synced')
    expect(overview).toContain('- A2 Who: just me | a team')
    expect(overview).toContain('- ✓ No login')
    expect(parseKnobs(overview).map((k) => [k.id, k.settled])).toEqual([
      ['A1', true],
      ['A2', false]
    ])
  })

  it('only well-formed changes get through from the window', () => {
    expect(parseChanges([{ assumption: 'a', keep: true }, { assumption: 'b', option: 'x' }, { assumption: 'c', text: 'y' }, { assumption: 'd' }, null, 'e', { keep: true }])).toEqual([
      { assumption: 'a', keep: true },
      { assumption: 'b', option: 'x' },
      { assumption: 'c', text: 'y' }
    ])
    expect(parseChanges('nope')).toEqual([])
  })
})
