import { describe, expect, it } from 'vitest'
import { plainError } from './adapter'

describe('a failed Claude call, said plainly', () => {
  it('turns an expired or missing sign-in into what to do about it', () => {
    const told = 'Your Claude sign-in has expired. Run claude in a terminal, sign in again, then try once more.'
    expect(plainError('Failed to authenticate: OAuth session expired and could not be refreshed')).toBe(told)
    expect(plainError('No result from claude (exit 1). Invalid API key · Please run /login')).toBe(told)
    expect(plainError('API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired"}}')).toBe(told)
    expect(plainError('Not logged in · Please run /login')).toBe(told)
  })

  it('leaves every other failure as it was', () => {
    expect(plainError('error_max_budget_usd')).toBe('error_max_budget_usd')
    expect(plainError('Timed out.')).toBe('Timed out.')
    expect(plainError('The tests failed: 2 of 30')).toBe('The tests failed: 2 of 30')
  })
})
