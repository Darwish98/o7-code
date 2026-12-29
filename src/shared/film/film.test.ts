import { describe, expect, it } from 'vitest'
import { isEmptyFrame, isKind, lengthProblem, readAsk, stillTimes } from './film'

it('looks at moments spread over the film, never its first or last frame', () => {
  expect(stillTimes(20, 4)).toEqual([2.5, 7.5, 12.5, 17.5])
})

it('says what is wrong with a length, in words the filmmaker can act on', () => {
  expect(lengthProblem(24)).toBe('')
  expect(lengthProblem(undefined)).toContain('not a number')
  expect(lengthProblem(200)).toContain('between 8 and 75')
})

it('knows a frame with nothing on it', () => {
  const flat = new Uint8Array(400).fill(20)
  expect(isEmptyFrame(flat)).toBe(true)
  flat[200] = 90
  expect(isEmptyFrame(flat)).toBe(false)
})

describe('what comes over the bridge', () => {
  it('is held to its shape', () => {
    const a = readAsk({ projectId: 'p', name: ' Corner \n Shop ', goals: ['One', 4, ''], shot: 'data:text/html;base64,AAAA', note: ' slower ', change: 'yes' })
    expect(a).toEqual({ kind: 'film', projectId: 'p', name: 'Corner Shop', line: '', goals: ['One'], link: '', shot: '', note: 'slower', change: false })
    expect(readAsk(null).projectId).toBe('')
    expect(readAsk({ kind: 'picture' }).kind).toBe('picture')
    expect(isKind('../films')).toBe(false)
  })

  it('keeps a real picture', () => {
    expect(readAsk({ shot: 'data:image/jpeg;base64,AAAA' }).shot).toBe('data:image/jpeg;base64,AAAA')
  })
})
