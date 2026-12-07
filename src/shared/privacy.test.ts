import { describe, expect, it } from 'vitest'
import { allowedMcp, DEFAULT_PRIVACY, parsePrivacy } from './privacy'

describe('privacy choices', () => {
  it('a missing file, or nonsense in it, means the defaults', () => {
    expect(parsePrivacy(undefined)).toEqual(DEFAULT_PRIVACY)
    expect(parsePrivacy([false])).toEqual(DEFAULT_PRIVACY)
    expect(parsePrivacy({ updateChecks: 'no', liveHook: 0 })).toEqual(DEFAULT_PRIVACY)
  })

  it('keeps what the person turned off, and nothing else that was in the file', () => {
    expect(parsePrivacy({ updateChecks: false, docsLookups: false, extra: true })).toEqual({ updateChecks: false, docsLookups: false, liveHook: true })
  })

  it('with docs lookups off, no step gets Context7; the other servers stay', () => {
    expect(allowedMcp(['docs', 'browser'], { docsLookups: false })).toEqual(['browser'])
    expect(allowedMcp(['docs', 'browser'], { docsLookups: true })).toEqual(['docs', 'browser'])
  })
})
