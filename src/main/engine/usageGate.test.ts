import { describe, expect, it } from 'vitest'
import type { AgentAdapter, StepRequest, StepResult } from './adapter'
import { UsageGate, waitingAdapter } from './usageGate'
import type { UsageWait } from '../../shared/models/usageLimit'

const result = (over: Partial<StepResult> = {}): StepResult => ({ ok: true, result: 'done', costUsd: 0.2, tokens: 100, sessionId: 's1', budgetExhausted: false, timedOut: false, cancelled: false, ...over })
const LIMIT = "You've hit your session limit · resets 12:20pm (Europe/Stockholm)"
const req = (over: Partial<StepRequest> = {}): StepRequest => ({ prompt: 'build it', cwd: '.', sessionId: 's1', resume: false, model: 'opus', access: 'edit', tools: [], maxUsd: 4, jsonSchema: '', env: {}, timeoutMs: 1000, signal: new AbortController().signal, ...over })

/** A clock the fake sleep moves forward, so a wait of hours takes no time. */
function clock(start: number): { now: () => number; sleep: (ms: number, signal: AbortSignal) => Promise<boolean> } {
  let t = start
  return { now: () => t, sleep: async (ms, signal) => (signal.aborted ? false : ((t += ms), true)) }
}

describe('waiting out the usage limit', () => {
  it('waits for the reset and resumes a session that had started, telling it to carry on', async () => {
    const c = clock(Date.UTC(2026, 10, 6, 9, 0))
    const seen: (UsageWait | null)[] = []
    const gate = new UsageGate((w) => seen.push(w), c.now)
    const calls: StepRequest[] = []
    const inner: AgentAdapter = {
      run: async (r) => {
        calls.push(r)
        return calls.length === 1 ? result({ ok: false, error: LIMIT, costUsd: 0.5, sessionId: 's1' }) : result({ costUsd: 0.3 })
      }
    }
    const r = await waitingAdapter(inner, gate, c.sleep).run(req())
    expect(r.ok).toBe(true)
    expect(r.costUsd).toBeCloseTo(0.8)
    expect(calls).toHaveLength(2)
    expect(calls[1]).toMatchObject({ resume: true, sessionId: 's1' })
    expect(calls[1].prompt).toMatch(/usage limit/)
    expect(calls[1].maxUsd).toBeCloseTo(3.5)
    expect(seen[0]?.message).toContain('session limit')
    expect(seen[0]?.until).toBe(new Date('2026-11-06T11:21:00Z').getTime()) // 12:20 in Stockholm, plus a minute
    expect(seen.at(-1)).toBeNull()
  })

  it('starts a call that never got going again, in a fresh session', async () => {
    const c = clock(Date.UTC(2026, 10, 6, 9, 0))
    const gate = new UsageGate(() => undefined, c.now)
    const calls: StepRequest[] = []
    const inner: AgentAdapter = { run: async (r) => (calls.push(r), calls.length === 1 ? result({ ok: false, error: LIMIT, costUsd: 0, tokens: 0 }) : result()) }
    await waitingAdapter(inner, gate, c.sleep).run(req())
    expect(calls[1]).toMatchObject({ resume: false, prompt: 'build it' })
    expect(calls[1].sessionId).not.toBe('s1')
  })

  it('starts nothing while the account is out, and stops waiting when the run is stopped', async () => {
    const c = clock(Date.UTC(2026, 10, 6, 9, 0))
    const gate = new UsageGate(() => undefined, c.now)
    gate.hit(c.now() + 3_600_000, LIMIT)
    let ran = 0
    const stop = new AbortController()
    stop.abort()
    const r = await waitingAdapter({ run: async () => (ran++, result()) }, gate, c.sleep).run(req({ signal: stop.signal }))
    expect(r.cancelled).toBe(true)
    expect(ran).toBe(0)
  })

  it('passes every other failure straight through', async () => {
    const gate = new UsageGate(() => undefined)
    const r = await waitingAdapter({ run: async () => result({ ok: false, error: 'Tests failed' }) }, gate).run(req())
    expect(r).toMatchObject({ ok: false, error: 'Tests failed' })
    expect(gate.current()).toBeNull()
  })
})
