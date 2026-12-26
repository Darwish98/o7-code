import { describe, expect, it } from 'vitest'
import { onSignedOut, plainError, SIGNED_OUT_SAID } from './adapter'

describe('a failed Claude call, said plainly', () => {
  it('turns an expired or missing sign-in into what to do about it', () => {
    const told = SIGNED_OUT_SAID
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

  it('tells the app, so it can offer to sign in again', () => {
    let heard = 0
    const off = onSignedOut(() => heard++)
    plainError('Not logged in · Please run /login')
    plainError('Timed out.')
    off()
    plainError('Not logged in · Please run /login')
    expect(heard).toBe(1)
  })
})
