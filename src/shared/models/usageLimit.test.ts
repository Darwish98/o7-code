import { describe, expect, it } from 'vitest'
import { RESET_MARGIN_MS, UNKNOWN_RESET_MS, codexUsageFromServer, usageLimitReset } from './usageLimit'

// 6 Nov 2026, 10:00 in Stockholm (UTC+1 in November).
const NOW = Date.UTC(2026, 10, 6, 9, 0)
const at = (iso: string): number => new Date(iso).getTime() + RESET_MARGIN_MS

describe('reading when the usage limit resets', () => {
  it('reads the time and zone the CLI names, later today', () => {
    expect(usageLimitReset("You've hit your session limit · resets 12:20pm (Europe/Stockholm)", NOW)).toBe(at('2026-11-06T11:20:00Z'))
    expect(usageLimitReset("You've hit your session limit · resets 10pm (Europe/Stockholm)", NOW)).toBe(at('2026-11-06T21:00:00Z'))
  })

  it('takes a time already past as tomorrow', () => {
    expect(usageLimitReset("You've hit your session limit · resets 8am (Europe/Stockholm)", NOW)).toBe(at('2026-11-07T07:00:00Z'))
  })

  it('reads a date for a weekly limit, and a zone in summer time', () => {
    expect(usageLimitReset("You've hit your weekly limit · resets Nov 9, 3pm (Europe/Stockholm)", NOW)).toBe(at('2026-11-09T14:00:00Z'))
    const june = Date.UTC(2026, 5, 1, 8, 0)
    expect(usageLimitReset("You've hit your session limit · resets 12:20pm (Europe/Stockholm)", june)).toBe(at('2026-06-01T10:20:00Z'))
  })

  it('reads the older form with seconds since 1970', () => {
    expect(usageLimitReset('Claude AI usage limit reached|1793790000', NOW)).toBe(1793790000 * 1000 + RESET_MARGIN_MS)
  })

  it('still waits when no time can be read, then looks again', () => {
    expect(usageLimitReset("You've hit your session limit", NOW)).toBe(NOW + UNKNOWN_RESET_MS)
  })

  it('is not fooled by other failures, or by a dollar limit', () => {
    expect(usageLimitReset('Reached maximum budget ($0.06)', NOW)).toBeNull()
    expect(usageLimitReset('"Builder" hit its dollar limit.', NOW)).toBeNull()
    expect(usageLimitReset('Tests failed', NOW)).toBeNull()
    expect(usageLimitReset('', NOW)).toBeNull()
  })
})

describe("Codex's plan, as its app-server reports it", () => {
  it('reads a free plan’s month window, with the reset in ms', () => {
    const u = codexUsageFromServer(
      { rateLimits: { primary: { usedPercent: 50, windowDurationMins: 43200, resetsAt: 1798361008 }, secondary: null, planType: 'free', rateLimitReachedType: null } },
      1
    )
    expect(u).toEqual({ windows: [{ used: 0.5, resetsAt: 1798361008000, status: 'allowed', label: 'Month', minutes: 43200 }], at: 1, plan: 'free' })
  })

  it('says nothing when it reports no limits', () => {
    expect(codexUsageFromServer({ rateLimits: null }, 1)).toBeNull()
    expect(codexUsageFromServer(null, 1)).toBeNull()
  })
})
