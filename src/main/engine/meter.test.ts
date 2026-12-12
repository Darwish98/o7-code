import { describe, expect, it } from 'vitest'
import { meterLine } from './meter'

describe('what a step is told it may use', () => {
  it('names its dollars, minutes and start time', () => {
    const at = new Date(2026, 11, 11, 9, 5).getTime()
    const line = meterLine({ usd: 1.2, minutes: 40, startedAt: at })
    expect(line).toContain('up to $1.20 and 40 minutes')
    expect(line).toContain('started at 09:05')
    expect(meterLine({ usd: 24.4, minutes: 90, startedAt: at })).toContain('$24 and 90 minutes')
  })
})
