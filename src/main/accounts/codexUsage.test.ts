import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { codexBlockedUntil, codexUsageFrom, RESET_MARGIN_MS, windowLabel, type CodexUsage } from '../../shared/models/usageLimit'
import type { StepRequest, StepResult } from '../engine/adapter'
import { UsageGate } from '../engine/usageGate'
import { latestCodexUsage } from '../live/codexLogs'
import { codexGated, codexLimit } from './codexUsage'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-codexusage-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

// The report a real free-plan Codex wrote: one 30-day window.
const FREE = { limit_id: 'codex', primary: { used_percent: 5.0, window_minutes: 43200, resets_at: 1798361007 }, secondary: null, plan_type: 'free', rate_limit_reached_type: null }

describe("reading Codex's limits", () => {
  it('reads each window, named by its length, shortest first, and whether it is used up', () => {
    expect(codexUsageFrom(FREE, 1000)).toEqual({ windows: [{ used: 0.05, resetsAt: 1798361007000, status: 'allowed', label: 'Month', minutes: 43200 }], plan: 'free', at: 1000 })
    const paid = codexUsageFrom({ primary: { used_percent: 100, window_minutes: 10080, resets_at: 2000 }, secondary: { used_percent: 40, window_minutes: 300, resets_at: 1500 }, plan_type: 'plus' }, 0)!
    expect(paid.windows.map((w) => [w.label, w.status])).toEqual([
      ['5h', 'allowed'],
      ['Week', 'rejected']
    ])
    expect(codexUsageFrom(null, 0)).toBeNull()
    expect(codexUsageFrom({ primary: null }, 0)).toBeNull()
    expect([windowLabel(300), windowLabel(1440), windowLabel(10080), windowLabel(43200), windowLabel(4320)]).toEqual(['5h', 'Day', 'Week', 'Month', '3d'])
  })

  it('says when Codex can work again, only while a window is used up', () => {
    const out: CodexUsage = { windows: [{ used: 1, resetsAt: 5_000_000, status: 'rejected', label: 'Week', minutes: 10080 }], at: 0 }
    expect(codexBlockedUntil(out, 1000)).toBe(5_000_000 + RESET_MARGIN_MS)
    expect(codexBlockedUntil(out, 6_000_000)).toBeNull()
    expect(codexBlockedUntil(codexUsageFrom(FREE, 0), 0)).toBeNull()
  })

  it('finds the newest report among the newest logs', () => {
    const day = path.join(root, '2026', '11', '27')
    fs.mkdirSync(day, { recursive: true })
    const entry = (at: string, used: number): string => JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', rate_limits: { ...FREE, primary: { ...FREE.primary, used_percent: used } } } })
    fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), [entry('2026-11-27T09:00:00Z', 2), '{"type":"event_msg","payload":{"type":"agent_message"}}'].join('\n'))
    fs.writeFileSync(path.join(day, 'rollout-b.jsonl'), [entry('2026-11-27T10:00:00Z', 4), entry('2026-11-27T11:00:00Z', 7)].join('\n'))
    expect(latestCodexUsage(root)!.windows[0].used).toBeCloseTo(0.07)
    expect(latestCodexUsage(path.join(root, 'nowhere'))).toBeNull()
  })
})

describe("waiting out Codex's limit", () => {
  const ok = (over: Partial<StepResult> = {}): StepResult => ({ ok: true, result: 'done', costUsd: 0.01, tokens: 10, sessionId: 's', budgetExhausted: false, timedOut: false, cancelled: false, ...over })
  const req = (): StepRequest => ({ prompt: 'p', cwd: root, sessionId: 's', resume: false, model: 'opus', access: 'edit', tools: [], maxUsd: 1, jsonSchema: '', env: {}, timeoutMs: 1000, signal: new AbortController().signal })

  it('knows a failed step met the limit, by Codex\'s report or its words', () => {
    const out: CodexUsage = { windows: [{ used: 1, resetsAt: 9_000_000, status: 'rejected', label: 'Month', minutes: 43200 }], at: 0 }
    expect(codexLimit(ok({ ok: false, error: 'something' }), 1000, out)).toBe(9_000_000 + RESET_MARGIN_MS)
    expect(codexLimit(ok({ ok: false, error: "You've hit your usage limit. Upgrade to Plus" }), 1000, null)).toBeGreaterThan(1000)
    expect(codexLimit(ok({ ok: false, error: 'tests failed' }), 1000, null)).toBeNull()
    expect(codexLimit(ok(), 1000, out)).toBeNull()
  })

  it('starts nothing while Codex says it is out, then carries on after the reset', async () => {
    let now = 1000
    const gate = new UsageGate(() => undefined, () => now)
    let usage: CodexUsage | null = { windows: [{ used: 1, resetsAt: 50_000, status: 'rejected', label: 'Month', minutes: 43200 }], at: 0 }
    const ran: number[] = []
    const inner = { owns: (s: string) => s === 'mine', run: async () => (ran.push(now), ok()) }
    const slept: number[] = []
    const gated = codexGated(inner, gate, () => usage, async (ms) => {
      slept.push(ms)
      now += ms
      // The window resets while it waits.
      if (now >= 50_000) usage = null
      return true
    })
    const r = await gated.run(req())
    expect(r.ok).toBe(true)
    expect(ran).toHaveLength(1)
    expect(ran[0]).toBeGreaterThanOrEqual(50_000 + RESET_MARGIN_MS)
    expect(slept.length).toBeGreaterThan(0)
    // Still the adapter that owns its sessions.
    expect(gated.owns('mine')).toBe(true)
  })
})
