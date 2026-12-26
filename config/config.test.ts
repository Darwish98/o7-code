// The config is edited by hand when models and prices change: these catch an edit that would quietly break routing,
// pricing or a limit, before anything runs.
import { describe, expect, it } from 'vitest'
import { QUALITIES, TASK_KINDS } from '../src/shared/models/router'
import { FIXED_MODELS, CLAUDE, EFFORTS, OPENAI } from './models'
import { BUDGET, BUILD, CEILING, FOUNDATION_DEPENDENTS, REVIEW, ROLES, SIZE } from './router'
import { EFFORT_FACTOR, MODEL_FACTOR, RANGE, SIZE_FACTOR, TASK_USD } from './estimate'
import { MCP_SERVERS, PROVIDERS } from './providers'
import { MONEY, PARALLEL, QA, ROUNDS, TIME } from './limits'

const tiers: readonly string[] = CLAUDE.tiers
const efforts: readonly string[] = EFFORTS

describe('config/models.ts', () => {
  it('names, falls back and prices every Claude tier', () => {
    for (const t of CLAUDE.tiers) {
      expect(CLAUDE.names[t]).toBeTruthy()
      for (const f of CLAUDE.fallback[t]) {
        expect(tiers).toContain(f)
        expect(f).not.toBe(t)
      }
      expect(OPENAI.tierRung[t]).toBeGreaterThanOrEqual(0)
    }
    for (const n of Object.values(CLAUDE.contextWindow)) expect(n).toBeGreaterThan(0)
    for (const m of Object.values(FIXED_MODELS)) expect(tiers).toContain(m)
  })

  it('prices every OpenAI family it knows, and an unknown model at least like the frontier', () => {
    for (const { name, price: p } of OPENAI.prices) {
      expect(name).toBeTruthy()
      expect(p.input).toBeGreaterThan(0)
      expect(p.cached).toBeLessThanOrEqual(p.input)
      expect(p.output).toBeGreaterThan(0)
    }
    for (const family of ['luna', 'terra', 'sol', 'astra']) {
      expect(OPENAI.prices.some((p) => p.match.test(`gpt-x-${family}`))).toBe(true)
      expect(OPENAI.rungs.some(([re]) => re.test(`gpt x ${family}`))).toBe(true)
    }
    const sol = OPENAI.prices.find((p) => p.match.test('gpt-6.2-sol'))!.price
    expect(OPENAI.unknownPrice.output).toBeGreaterThanOrEqual(sol.output)
    for (const e of OPENAI.safeEfforts) expect(OPENAI.efforts).toContain(e)
  })
})

describe('config/router.ts', () => {
  const valid = ([m, e]: readonly [string, string]): void => {
    expect(tiers).toContain(m)
    expect(efforts).toContain(e)
  }

  it('has a model and an effort for every role, kind and quality', () => {
    for (const q of QUALITIES) {
      for (const r of Object.values(ROLES)) valid(r.table[q])
      for (const k of TASK_KINDS) valid(BUILD[k].table[q])
      valid(REVIEW.heavy.table[q])
      valid(REVIEW.light.table[q])
      expect(tiers).toContain(CEILING[q].model)
      expect(efforts).toContain(CEILING[q].effort)
    }
    for (const r of [...Object.values(ROLES), ...Object.values(BUILD), REVIEW.heavy, REVIEW.light]) expect(r.why.length).toBeGreaterThan(5)
  })

  it('keeps its thresholds in range', () => {
    expect(BUDGET.veryTight).toBeLessThan(BUDGET.tight)
    expect(BUDGET.tight).toBeLessThan(1)
    expect(tiers).toContain(BUDGET.lowestModel)
    expect(efforts).toContain(BUDGET.veryTightEffort)
    expect(efforts).toContain(SIZE.tasteFloor)
    expect(FOUNDATION_DEPENDENTS).toBeGreaterThan(0)
  })
})

describe('config/estimate.ts', () => {
  it('has a positive figure for every kind, model, effort and size', () => {
    for (const k of TASK_KINDS) expect(TASK_USD[k]).toBeGreaterThan(0)
    for (const t of CLAUDE.tiers) expect(MODEL_FACTOR[t]).toBeGreaterThan(0)
    for (const e of EFFORTS) expect(EFFORT_FACTOR[e]).toBeGreaterThan(0)
    for (const s of ['S', 'M', 'L'] as const) expect(SIZE_FACTOR[s]).toBeGreaterThan(0)
    expect(RANGE.low).toBeLessThan(1)
    expect(RANGE.high).toBeGreaterThan(1)
  })
})

describe('config/providers.ts', () => {
  it('lists each company once, with Claude Code ready, and pins every MCP server', () => {
    expect(new Set(PROVIDERS.map((p) => p.id)).size).toBe(PROVIDERS.length)
    expect(PROVIDERS.find((p) => p.id === 'anthropic')?.ready).toBe(true)
    for (const s of Object.values(MCP_SERVERS)) expect(s.pkg).toMatch(/@\d+\.\d+\.\d+$/)
  })
})

describe('config/limits.ts', () => {
  it('has only positive limits, and the smallest run limit below the default', () => {
    for (const group of [MONEY, TIME, PARALLEL, ROUNDS]) for (const v of Object.values(group)) expect(v).toBeGreaterThan(0)
    expect(MONEY.minRunLimitUsd).toBeLessThan(MONEY.defaultRunLimitUsd)
    for (const q of QUALITIES) expect(QA.rounds[q]).toBeGreaterThanOrEqual(0)
    expect(QA.shipScore).toBeLessThanOrEqual(10)
  })
})
