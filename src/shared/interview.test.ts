import { describe, expect, it } from 'vitest'
import { applyTurn, compilePackage, emptySections, parsePreview, parseTurn, pickedOption } from './interview'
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
