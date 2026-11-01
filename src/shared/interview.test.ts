import { describe, expect, it } from 'vitest'
import { compilePackage, emptySections, parsePreview, parseTurn, pickedOption } from './interview'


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
