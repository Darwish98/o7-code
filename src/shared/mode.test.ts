import { describe, expect, it } from 'vitest'
import { answersFromPicks, DEFAULT_MODE, fixesUntilPass, fixStats, holdsLanding, modeSettings, parseMode } from './mode'

describe('run modes', () => {
  it('hands the most over by default', () => {
    expect(DEFAULT_MODE).toBe('hands-off')
    expect(modeSettings('hands-off')).toEqual({ afterBuild: 'auto', checkGoals: true, answerFromPicks: true, fixUntilPass: true, holdLanding: false })
  })

  it('Guided suggests and leaves every answer to the person; Hands-on also waits before landing', () => {
    expect(modeSettings('guided')).toMatchObject({ afterBuild: 'suggest', answerFromPicks: false, fixUntilPass: false, holdLanding: false })
    expect(modeSettings('hands-on')).toMatchObject({ afterBuild: 'suggest', answerFromPicks: false, fixUntilPass: false, holdLanding: true })
  })

  it('treats a run from before modes as none of them', () => {
    const old = {}
    expect([answersFromPicks(old), fixesUntilPass(old), holdsLanding(old)]).toEqual([false, false, false])
    expect(answersFromPicks({ mode: 'hands-off' })).toBe(true)
    expect(holdsLanding({ mode: 'hands-on' })).toBe(true)
  })

  it('reads only modes it knows', () => {
    expect(parseMode('guided')).toBe('guided')
    expect(parseMode('yolo')).toBeUndefined()
    expect(parseMode(undefined)).toBeUndefined()
  })

  it('counts the goals the fix loop fixed, and how many passed after one fix', () => {
    expect(fixStats(undefined, undefined)).toEqual({ goals: 0, fixes: 0, passedFirst: 0, passed: 0 })
    expect(fixStats({ M1: 1, M2: 3, M3: 2, M4: 0 }, { M1: { verdict: 'pass' }, M2: { verdict: 'fail' }, M3: { verdict: 'pass' } })).toEqual({ goals: 3, fixes: 6, passedFirst: 1, passed: 2 })
  })
})
