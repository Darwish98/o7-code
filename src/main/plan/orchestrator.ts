// The orchestrator's turn: one short call with no tools that reads what just happened and says who should hear what.
// crewRadio.ts decides when it is asked, and carries its messages.
import crypto from 'node:crypto'
import { FIXED_MODELS } from '../../../config/models'
import { MONEY } from '../../../config/limits'
import { brief } from '../../shared/crew'
import type { AgentAdapter } from '../engine/adapter'

/** One agent at work, as the orchestrator is shown it. */
export interface AtWork {
  /** "3" or "3, 4": how it is addressed. */
  ids: string
  title: string
  brief: string
  files: readonly string[]
}

export interface Message {
  /** The `ids` of the agents it is for. */
  to: string[]
  text: string
}

export const MESSAGES_SCHEMA = {
  type: 'object',
  properties: {
    messages: {
      type: 'array',
      items: {
        type: 'object',
        properties: { to: { type: 'array', items: { type: 'string' } }, text: { type: 'string' } },
        required: ['to', 'text']
      }
    }
  },
  required: ['messages']
} as const

const line = (v: unknown, n: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '')

export function orchestratorPrompt(builders: readonly AtWork[], news: readonly string[]): string {
  return brief('orchestrator', 'main', {
    builders: builders.map((b) => brief('orchestrator', 'builder', { ids: b.ids, title: b.title, brief: line(b.brief, 700) || 'only its title', files: b.files.slice(-30).join(', ') || 'none yet' })).join('\n'),
    news: news.map((n) => `- ${n}`).join('\n')
  })
}

/** The messages worth carrying: to agents that are really at work, at most one each. */
export function parseMessages(raw: unknown, builders: readonly AtWork[]): Message[] {
  const list = (raw as { messages?: unknown } | null)?.messages
  if (!Array.isArray(list)) return []
  const told = new Set<string>()
  const out: Message[] = []
  for (const m of list as { to?: unknown; text?: unknown }[]) {
    const text = line(m?.text, 600)
    if (!text || !Array.isArray(m.to)) continue
    // "task 4", "4" and "4, 5" all mean the agent building 4.
    const asked = new Set(m.to.flatMap((x) => String(x).match(/\d+/g) ?? []))
    const to = builders.map((b) => b.ids).filter((ids) => !told.has(ids) && ids.split(', ').some((id) => asked.has(id)))
    if (!to.length) continue
    to.forEach((ids) => told.add(ids))
    out.push({ to, text })
  }
  return out
}

/** Null when it could not answer: the messages are then sent by rule. */
export async function askOrchestrator(o: { adapter: AgentAdapter; projectPath: string; builders: readonly AtWork[]; news: readonly string[]; signal: AbortSignal }): Promise<{ messages: Message[] | null; costUsd: number; tokens: number }> {
  const res = await o.adapter.run({
    role: 'review',
    prompt: orchestratorPrompt(o.builders, o.news),
    cwd: o.projectPath,
    sessionId: crypto.randomUUID(),
    resume: false,
    model: FIXED_MODELS.orchestrator,
    effort: 'low',
    access: 'read',
    tools: [],
    leanTools: true,
    maxUsd: MONEY.orchestratorUsd,
    jsonSchema: JSON.stringify(MESSAGES_SCHEMA),
    env: {},
    timeoutMs: 60_000,
    signal: o.signal
  })
  return { messages: res.ok && res.structured ? parseMessages(res.structured, o.builders) : null, costUsd: res.costUsd ?? 0, tokens: res.tokens ?? 0 }
}
