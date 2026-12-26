// Hands-off: one short, read-only turn that answers a builder's guesses from the person's own picks.
import crypto from 'node:crypto'
import type { AgentAdapter } from '../engine/adapter'
import type { Guess } from '../../shared/plan/guesses'
import { PLANNING_DIR } from '../../shared/flows/patterns'
import { parseProxyAnswers, PROXY_SCHEMA, proxyPrompt, type ProxyAnswer } from '../../shared/plan/proxy'
import { route } from '../../shared/models/router'

/** The most one answering turn may cost: it reads a few files and answers in a few lines. */
export const PROXY_MAX_USD = 0.4

export async function answerFromPicks(o: {
  adapter: AgentAdapter
  projectPath: string
  guesses: readonly Guess[]
  signal: AbortSignal
}): Promise<{ ok: true; answers: ProxyAnswer[]; costUsd: number; tokens: number } | { ok: false; error: string; costUsd: number; tokens: number }> {
  // Matching a question to what the person already said is a light reader's job.
  const pick = route({ role: 'review', quality: 'fast', kind: 'mechanical' })
  const res = await o.adapter.run({
    role: 'review',
    prompt: proxyPrompt(o.guesses, PLANNING_DIR),
    cwd: o.projectPath,
    sessionId: crypto.randomUUID(),
    resume: false,
    model: pick.model,
    effort: pick.effort,
    fallbackModels: pick.fallback,
    access: 'read',
    tools: ['Read', 'Glob', 'Grep'],
    leanTools: true,
    maxUsd: PROXY_MAX_USD,
    jsonSchema: JSON.stringify(PROXY_SCHEMA),
    env: {},
    timeoutMs: 4 * 60_000,
    signal: o.signal
  })
  if (!res.ok) return { ok: false, error: res.error ?? 'unknown error', costUsd: res.costUsd ?? 0, tokens: res.tokens ?? 0 }
  return { ok: true, answers: parseProxyAnswers(res.structured, o.guesses), costUsd: res.costUsd, tokens: res.tokens }
}
