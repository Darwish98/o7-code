// When Claude's usage limit is hit, every agent waits for the reset and then carries on where it
// stopped, so a person can leave a plan running overnight. One gate for the whole app: once one
// call learns the account is out, no other call is started into the same wall.
import crypto from 'node:crypto'
import { blockedUntil, usageLimitReset, type UsageWait } from '../../shared/models/usageLimit'
import type { AgentAdapter, StepRequest, StepResult } from './adapter'

/** Waits in steps this long, so a reset learned later (a later time, say) is noticed. */
const TICK_MS = 30_000
/** A call that keeps meeting the limit after each reset (a weekly limit, say) gives up after this many waits. */
const MAX_WAITS = 30

const continueAfter = (who: string): string =>
  `You were paused because the ${who} usage limit was reached. It has reset now. Carry on with your task exactly where you left off: look at what is already done, and finish the rest.`

export class UsageGate {
  private wait: UsageWait | null = null

  constructor(
    private readonly notify: (w: UsageWait | null) => void,
    private readonly now: () => number = Date.now
  ) {}

  /** The gate's clock, so a reset time is read against the same now it is waited against. */
  time(): number {
    return this.now()
  }

  /** The current wait, if the account is out. */
  current(): UsageWait | null {
    if (this.wait && this.now() >= this.wait.until) this.clear()
    return this.wait
  }

  /** A call met the limit: everything waits until `until`, or later if another call learned a later time. */
  hit(until: number, message: string): void {
    if (this.wait && this.wait.until >= until) return
    this.wait = { until, message, since: this.wait?.since ?? this.now() }
    this.notify(this.wait)
  }

  /** Waits out the limit. False if `signal` stopped it first. */
  async waitOut(signal: AbortSignal, sleep = abortableSleep): Promise<boolean> {
    for (let w = this.current(); w; w = this.current()) {
      if (signal.aborted) return false
      if (!(await sleep(Math.min(TICK_MS, Math.max(0, w.until - this.now())), signal))) return false
    }
    return !signal.aborted
  }

  private clear(): void {
    this.wait = null
    this.notify(null)
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false)
    const done = (ok: boolean): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve(ok)
    }
    const onAbort = (): void => done(false)
    const timer = setTimeout(() => done(true), ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** The reset time a failed call names, if it failed on the usage limit. */
export function limitOf(r: StepResult, now = Date.now()): number | null {
  if (r.ok || r.cancelled || r.budgetExhausted) return null
  const said = usageLimitReset(`${r.error ?? ''}\n${r.result ?? ''}`, now)
  if (said === null) return null
  // The CLI's own usage report says exactly when a used-up window resets; the message only to the minute.
  return blockedUntil(r.usage) ?? said
}

/**
 * Every agent call goes through the gate: none starts while the account is out, and one that
 * meets the limit waits for the reset and goes again. A session that got some work done is
 * resumed and told to carry on; one that never got going is simply started again.
 */
export function waitingAdapter(
  inner: AgentAdapter,
  gate: UsageGate,
  sleep?: (ms: number, signal: AbortSignal) => Promise<boolean>,
  /** Whose limit this is ("Claude", "Codex"), and how to tell a call met it: by default, the way Claude Code says so. */
  o: { who?: string; limit?: (r: StepResult, now: number) => number | null } = {}
): AgentAdapter {
  const who = o.who ?? 'Claude'
  const limit = o.limit ?? limitOf
  return {
    async run(req: StepRequest): Promise<StepResult> {
      let costUsd = 0
      let tokens = 0
      let next = req
      for (let waits = 0; ; waits++) {
        if (!(await gate.waitOut(req.signal, sleep))) return { ok: false, result: '', costUsd, tokens, sessionId: next.sessionId, error: `Cancelled while waiting for the ${who} usage limit to reset.`, budgetExhausted: false, timedOut: false, cancelled: true }
        const r = await inner.run(next)
        costUsd += r.costUsd
        tokens += r.tokens
        const until = limit(r, gate.time())
        if (until === null || waits >= MAX_WAITS) return { ...r, costUsd, tokens }
        gate.hit(until, (r.error || r.result || '').trim().slice(0, 300))
        const started = r.costUsd > 0 || r.tokens > 0
        next = started
          ? { ...req, resume: true, sessionId: r.sessionId, prompt: continueAfter(who) }
          : // Nothing ran: the same request again, in a session id not yet used, unless it was already resuming one.
            { ...next, sessionId: next.resume ? next.sessionId : crypto.randomUUID() }
        // What it may still spend is what it had, less what it spent before the limit stopped it.
        next = { ...next, maxUsd: Math.max(0.05, req.maxUsd - costUsd) }
      }
    }
  }
}
