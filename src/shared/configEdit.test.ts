import { afterEach, describe, expect, it } from 'vitest'
import { FIXED_MODELS, OPENAI } from '../../config/models'
import { MONEY, PARALLEL } from '../../config/limits'
import { ROLES } from '../../config/router'
import { applyOverrides, checkOverrides, DEFAULTS, FIELDS, problemWith } from './configEdit'
import { route } from './models/router'

// applyOverrides changes config/ in place, as it does at start: put every value back after each test.
afterEach(() => {
  for (const f of FIELDS) f.set(DEFAULTS[f.path])
})

describe('changing config/ from Settings, Advanced', () => {
  it('lists every value once, each with a section and a label', () => {
    expect(new Set(FIELDS.map((f) => f.path)).size).toBe(FIELDS.length)
    for (const f of FIELDS) {
      expect(f.label).toBeTruthy()
      expect(problemWith(f.path, DEFAULTS[f.path])).toBeNull()
    }
    expect(DEFAULTS['limits.MONEY.interviewCapUsd']).toBe(8)
    expect(DEFAULTS['router.ROLES.planner.balanced']).toBe('opus|xhigh')
  })

  it('applies the changes that fit, in place, so the router and limits use them', () => {
    const { applied, rejected } = applyOverrides({
      'router.ROLES.planner.balanced': 'opus|high',
      'limits.MONEY.interviewCapUsd': 12,
      'models.FIXED_MODELS.judge': 'opus',
      'models.OPENAI.prices.Luna.output': 0.6
    })
    expect(rejected).toEqual([])
    expect(Object.keys(applied)).toHaveLength(4)
    expect(route({ role: 'planner' })).toMatchObject({ model: 'opus', effort: 'high' })
    expect(ROLES.planner.table.balanced).toEqual(['opus', 'high'])
    expect(MONEY.interviewCapUsd).toBe(12)
    expect(FIXED_MODELS.judge).toBe('opus')
    expect(OPENAI.prices.find((p) => p.name === 'Luna')!.price.output).toBe(0.6)
  })

  it('leaves out what does not fit, and says why, never half applying it', () => {
    const { applied, rejected } = applyOverrides({
      'router.ROLES.planner.balanced': 'gpt|high',
      'router.BUILD.slice.best': 'opus|turbo',
      'limits.MONEY.interviewCapUsd': -1,
      'limits.PARALLEL.liveRuns': 2.5,
      'limits.PARALLEL.copies': '4',
      'models.FIXED_MODELS.judge': 'fable',
      'limits.GONE.something': 3
    })
    expect(applied).toEqual({})
    expect(rejected.map((r) => r.path).sort()).toEqual(
      ['limits.GONE.something', 'limits.MONEY.interviewCapUsd', 'limits.PARALLEL.copies', 'limits.PARALLEL.liveRuns', 'models.FIXED_MODELS.judge', 'router.BUILD.slice.best', 'router.ROLES.planner.balanced'].sort()
    )
    expect(route({ role: 'planner' })).toMatchObject({ model: 'opus', effort: 'xhigh' })
    expect(MONEY.interviewCapUsd).toBe(8)
    expect(PARALLEL.liveRuns).toBe(4)
  })

  it('keeps rules that span two values, and drops a change equal to the built-in value', () => {
    const r = checkOverrides({ 'limits.MONEY.minRunLimitUsd': 20, 'router.BUDGET.veryTight': 0.5, 'limits.MONEY.defaultRunLimitUsd': 10 })
    expect(r.ok).toEqual({})
    expect(r.rejected.map((x) => x.path).sort()).toEqual(['limits.MONEY.minRunLimitUsd', 'router.BUDGET.veryTight'])
    // Raising the run limit too makes the higher floor fine.
    expect(checkOverrides({ 'limits.MONEY.minRunLimitUsd': 20, 'limits.MONEY.defaultRunLimitUsd': 50 }).ok).toEqual({ 'limits.MONEY.minRunLimitUsd': 20, 'limits.MONEY.defaultRunLimitUsd': 50 })
    expect(checkOverrides(null)).toEqual({ ok: {}, rejected: [] })
    expect(checkOverrides([1, 2])).toEqual({ ok: {}, rejected: [] })
  })
})
