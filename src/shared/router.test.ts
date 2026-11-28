import { describe, expect, it } from 'vitest'
import { describeRoute, fallbackFor, guessKind, guessSize, learnFloor, parseKind, parseQuality, parseSize, route } from './router'

describe('the model router', () => {
  it('gives the decisions that shape everything the strongest models', () => {
    expect(route({ role: 'planner' })).toMatchObject({ model: 'opus', effort: 'xhigh' })
    expect(route({ role: 'director' })).toMatchObject({ model: 'opus', effort: 'high' })
    expect(route({ role: 'build', kind: 'slice' })).toMatchObject({ model: 'opus', effort: 'xhigh' })
    expect(route({ role: 'qa' })).toMatchObject({ model: 'opus', effort: 'high' })
  })

  it('at Best, uses the latest Opus at its most thorough where it matters, and never Fable', () => {
    expect(route({ role: 'planner', quality: 'best' })).toMatchObject({ model: 'opus', effort: 'max' })
    expect(route({ role: 'build', kind: 'slice', quality: 'best' })).toMatchObject({ model: 'opus', effort: 'max' })
    expect(route({ role: 'director', quality: 'best' })).toMatchObject({ model: 'opus', effort: 'xhigh' })
    expect(route({ role: 'qa', quality: 'best' })).toMatchObject({ model: 'opus', effort: 'xhigh' })
    const roles = ['classify', 'interview', 'director', 'planner', 'qa', 'merge'] as const
    const kinds = ['slice', 'core', 'integration', 'ui', 'polish', 'feature', 'mechanical'] as const
    for (const quality of ['fast', 'balanced', 'best'] as const) {
      for (const attempt of [1, 2, 3, 6]) {
        for (const role of roles) expect(route({ role, quality, attempt }).model).not.toBe('fable')
        for (const kind of kinds) for (const role of ['build', 'review'] as const) expect(route({ role, kind, quality, attempt, size: 'L' }).model).not.toBe('fable')
      }
    }
    // Not even when a project learned it needed more than Opus before.
    expect(route({ role: 'build', kind: 'core', quality: 'best', floor: { model: 'fable', effort: 'high' } }).model).toBe('opus')
  })

  it('builds well-specified work on a cheaper model, and rote work cheaper still', () => {
    expect(route({ role: 'build', kind: 'feature' })).toMatchObject({ model: 'sonnet', effort: 'high' })
    expect(route({ role: 'build', kind: 'mechanical' })).toMatchObject({ model: 'sonnet', effort: 'medium' })
    expect(route({ role: 'build', kind: 'mechanical', quality: 'fast' }).model).toBe('haiku')
    expect(route({ role: 'classify' }).model).toBe('haiku')
  })

  it('gives what people see and touch a model with taste', () => {
    expect(route({ role: 'build', kind: 'ui' }).model).toBe('opus')
    expect(route({ role: 'build', kind: 'polish' }).model).toBe('opus')
  })

  it('treats a task many others wait on as a foundation', () => {
    expect(route({ role: 'build', kind: 'feature', dependents: 1 }).model).toBe('sonnet')
    expect(route({ role: 'build', kind: 'feature', dependents: 3 }).model).toBe('opus')
  })

  it('reviews work that shapes what comes after with a stronger reviewer', () => {
    expect(route({ role: 'review', kind: 'slice' }).model).toBe('opus')
    expect(route({ role: 'review', kind: 'feature' }).model).toBe('sonnet')
  })

  it('thinks harder on a large task and less on a small one', () => {
    expect(route({ role: 'build', kind: 'feature', size: 'L' }).effort).toBe('xhigh')
    expect(route({ role: 'build', kind: 'feature', size: 'S' }).effort).toBe('medium')
    // A small first version (a whole calculator) steps down to high, never below: taste still needs thought.
    expect(route({ role: 'build', kind: 'slice', size: 'S' }).effort).toBe('high')
    expect(route({ role: 'build', kind: 'slice', size: 'S' }).why).toContain('a small task')
    expect(route({ role: 'build', kind: 'slice', size: 'M' }).effort).toBe('xhigh')
    expect(route({ role: 'build', kind: 'slice', size: 'S', quality: 'fast' }).effort).toBe('high')
    expect(route({ role: 'build', kind: 'slice', size: 'S', quality: 'best' }).effort).toBe('xhigh')
    expect(route({ role: 'build', kind: 'polish', size: 'S' }).effort).toBe('high')
    expect(route({ role: 'build', kind: 'ui', size: 'S' }).effort).toBe('high')
  })

  it('climbs on retries: harder thinking first, then a stronger model', () => {
    const first = route({ role: 'build', kind: 'feature' })
    const second = route({ role: 'build', kind: 'feature', attempt: 2 })
    const third = route({ role: 'build', kind: 'feature', attempt: 3 })
    expect(first).toMatchObject({ model: 'sonnet', effort: 'high' })
    expect(second).toMatchObject({ model: 'sonnet', effort: 'xhigh' })
    expect(third).toMatchObject({ model: 'opus', effort: 'high' })
    expect(third.why).toContain('try 3')
  })

  it('never climbs past what the chosen quality allows', () => {
    expect(route({ role: 'build', kind: 'core', attempt: 5 }).model).toBe('opus')
    expect(route({ role: 'build', kind: 'core', attempt: 5, quality: 'best' })).toMatchObject({ model: 'opus', effort: 'max' })
    expect(route({ role: 'planner', attempt: 4 }).effort).not.toBe('max')
  })

  it('steps routine work down when the limit is close, never the judgement', () => {
    expect(route({ role: 'build', kind: 'feature', budgetLeft: 0.2 }).effort).toBe('medium')
    expect(route({ role: 'build', kind: 'core', budgetLeft: 0.05 })).toMatchObject({ model: 'sonnet', effort: 'medium' })
    expect(route({ role: 'planner', budgetLeft: 0.05 })).toMatchObject({ model: 'opus', effort: 'xhigh' })
    expect(route({ role: 'qa', budgetLeft: 0.05 }).model).toBe('opus')
    expect(route({ role: 'build', kind: 'slice', budgetLeft: 0.05 }).model).toBe('opus')
    // Never below a model that can build.
    expect(route({ role: 'build', kind: 'mechanical', budgetLeft: 0.01 }).model).toBe('sonnet')
  })

  it('starts where this project learned it needs to', () => {
    const floor = { model: 'opus' as const, effort: 'high' as const }
    expect(route({ role: 'build', kind: 'feature', floor })).toMatchObject({ model: 'opus', effort: 'high' })
    // A floor below the usual choice changes nothing.
    expect(route({ role: 'build', kind: 'slice', floor: { model: 'sonnet', effort: 'low' } })).toMatchObject({ model: 'opus', effort: 'xhigh' })
  })

  it('learns floors that only ever rise', () => {
    const a = learnFloor(undefined, { model: 'sonnet', effort: 'xhigh' })
    const b = learnFloor(a, { model: 'opus', effort: 'high' })
    expect(b).toEqual({ model: 'opus', effort: 'high' })
    expect(learnFloor(b, { model: 'sonnet', effort: 'high' })).toEqual(b)
  })

  it('falls back to the model below, so a busy or missing model never stops a run', () => {
    expect(fallbackFor('fable')).toEqual(['opus', 'sonnet'])
    expect(fallbackFor('opus')).toEqual(['sonnet'])
    expect(route({ role: 'planner', quality: 'best' }).fallback).toEqual(['sonnet'])
  })

  it('explains itself in a line a person can read', () => {
    expect(describeRoute(route({ role: 'planner' }))).toBe('Opus · xhigh')
    expect(route({ role: 'planner' }).why).toMatch(/plan/)
    expect(route({ role: 'build', kind: 'feature', attempt: 2 }).why).toContain('second try')
  })
})

describe('reading a task the plan did not label', () => {
  it('guesses its kind from its words, integration before UI', () => {
    expect(guessKind('Wire the menu to the game, including retry')).toBe('integration')
    expect(guessKind('Rename the package and rewrite the README')).toBe('mechanical')
    expect(guessKind('Physics world with fixed-timestep stepping')).toBe('core')
    expect(guessKind('Glass UI components: HUD, main menu, level select')).toBe('ui')
    expect(guessKind('Procedural audio for throws and swishes')).toBe('polish')
    expect(guessKind('First playable version: one hoop, one ball, shoot and score')).toBe('slice')
    expect(guessKind('Export a CSV of the orders')).toBe('feature')
  })

  it('guesses its size from how much it asks for', () => {
    expect(guessSize('Add a button.')).toBe('S')
    expect(guessSize('x'.repeat(400))).toBe('M')
    expect(guessSize('x'.repeat(900))).toBe('L')
  })

  it('reads what the plan wrote, and ignores what it does not know', () => {
    expect(parseKind(' UI ')).toBe('ui')
    expect(parseKind('epic')).toBeUndefined()
    expect(parseSize('large')).toBe('L')
    expect(parseSize('?')).toBeUndefined()
    expect(parseQuality('best')).toBe('best')
    expect(parseQuality('turbo')).toBe('balanced')
  })
})
