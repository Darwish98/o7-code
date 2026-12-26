// Codex's usage limit, waited out the way Claude's is: a step that meets it waits for the reset and carries
// on, and no step is started while Codex's own report says a window is used up. Codex writes its limits into
// its session logs (see latestCodexUsage), not into its live stream.
import { codexBlockedUntil, UNKNOWN_RESET_MS, type CodexUsage } from '../../shared/models/usageLimit'
import type { StepResult } from '../engine/adapter'
import type { Owned } from '../engine/dispatch'
import { waitingAdapter, type UsageGate } from '../engine/usageGate'

/** Codex saying it is out: its own words for a used-up plan. */
const OUT_OF_CODEX = /usage limit|rate limit|quota|too many requests|\b429\b|limit (has been )?reached|upgrade to (plus|pro)/i

/** When Codex can work again, if this failed step met its limit; null when it failed for another reason. */
export function codexLimit(r: StepResult, now: number, usage: CodexUsage | null): number | null {
  if (r.ok || r.cancelled || r.budgetExhausted) return null
  const reported = codexBlockedUntil(usage, now)
  if (reported !== null) return reported
  return OUT_OF_CODEX.test(`${r.error ?? ''}\n${r.result ?? ''}`) ? now + UNKNOWN_RESET_MS : null
}

/**
 * Codex behind its own gate: before a step, a used-up window in Codex's last report closes the gate until it
 * resets; a step that meets the limit waits and goes again. Still the adapter that owns its sessions.
 */
export function codexGated(inner: Owned, gate: UsageGate, read: () => CodexUsage | null, sleep?: (ms: number, signal: AbortSignal) => Promise<boolean>): Owned {
  const waiting = waitingAdapter(inner, gate, sleep, { who: 'Codex', limit: (r, now) => codexLimit(r, now, read()) })
  return {
    owns: (session) => inner.owns(session),
    run: (req) => {
      const until = codexBlockedUntil(read(), gate.time())
      if (until !== null) gate.hit(until, 'The Codex usage limit is reached.')
      return waiting.run(req)
    }
  }
}
