// Working out which plan tasks depend on which: one small, cheap, read-only call
// with only the tasks' own text. What it answers is checked and never trusted as
// given, and failing it costs nothing: the plan simply runs in file order.
import crypto from 'node:crypto'
import type { AgentAdapter } from '../engine/adapter'
import { analyzeGraph, sequentialNeeds, type PlanTask } from '../../shared/plan/planGraph'
import { FIXED_MODELS } from '../../../config/models'
import { brief } from '../../shared/crew'

const SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, needs: { type: 'array', items: { type: 'string' } }, area: { type: 'array', items: { type: 'string' } } },
        required: ['id', 'needs']
      }
    }
  },
  required: ['tasks']
})

export const DEPS_PROMPT = brief('sorter')

export interface InferredNeeds {
  needs: Record<string, string[]>
  /** The part of the app each task changes, where the answer says. */
  areas: Record<string, string[]>
  /** False when the plan fell back to running in order. */
  inferred: boolean
  costUsd: number
}

/** Exported for tests: keeps only real ids, and rejects an answer that makes a loop. */
export function checkInferred(raw: unknown, tasks: readonly PlanTask[]): Record<string, string[]> | null {
  const list = (raw as { tasks?: unknown } | null)?.tasks
  if (!Array.isArray(list)) return null
  const ids = new Set(tasks.map((t) => t.id))
  const out: Record<string, string[]> = {}
  for (const x of list as { id?: unknown; needs?: unknown }[]) {
    const id = String(x?.id ?? '')
    if (!ids.has(id) || !Array.isArray(x.needs)) continue
    out[id] = [...new Set(x.needs.map(String))].filter((n) => ids.has(n) && n !== id)
  }
  if (!Object.keys(out).length) return null
  const proposed = tasks.map((t) => ({ ...t, needs: t.needs ?? out[t.id] ?? [] }))
  return analyzeGraph(proposed).cycle ? null : out
}

/** Exported for tests: the area each task was given, as words. */
export function areasIn(raw: unknown, tasks: readonly PlanTask[]): Record<string, string[]> {
  const list = (raw as { tasks?: unknown } | null)?.tasks
  const out: Record<string, string[]> = {}
  for (const x of Array.isArray(list) ? (list as { id?: unknown; area?: unknown }[]) : []) {
    const words = Array.isArray(x?.area) ? x.area.map((a) => String(a).replace(/[^\p{L}\p{N} -]/gu, '').trim().slice(0, 30)).filter(Boolean) : []
    if (words.length && tasks.some((t) => t.id === String(x.id))) out[String(x.id)] = words.slice(0, 3)
  }
  return out
}

/**
 * `again`: the order every task still to build has is asked about anew, whatever the plan says now. Everything keeps
 * waiting for the first usable version, which is what the rest is added to.
 */
export async function inferNeeds(adapter: AgentAdapter, cwd: string, plan: readonly PlanTask[], again = false): Promise<InferredNeeds> {
  const tasks = again ? plan.map((t) => (t.done ? t : { ...t, needs: null })) : plan
  const fallback = (costUsd: number): InferredNeeds => ({ needs: sequentialNeeds(tasks), areas: {}, inferred: false, costUsd })
  const unsaid = tasks.filter((t) => t.needs === null)
  if (!unsaid.length) return fallback(0)
  const lines = tasks.map((t) => `${t.id}. ${t.title}${t.detail ? `: ${t.detail.slice(0, 400)}` : ''}${t.doneWhen ? ` (done when: ${t.doneWhen.slice(0, 160)})` : ''}`)
  const res = await adapter.run({
    role: 'classify',
    prompt: `${DEPS_PROMPT}\n${lines.join('\n')}`,
    cwd,
    sessionId: crypto.randomUUID(),
    resume: false,
    // A one-shot question: nothing to resume, and not an agent anyone should see at work.
    ephemeral: true,
    model: FIXED_MODELS.dependencies,
    access: 'read',
    tools: [],
    maxUsd: 0.05,
    jsonSchema: SCHEMA,
    env: {},
    timeoutMs: 60_000,
    signal: new AbortController().signal
  })
  if (!res.ok) return fallback(res.costUsd)
  const needs = checkInferred(res.structured, tasks)
  if (!needs) return fallback(res.costUsd)
  // A task the model skipped is read in file order, the safe reading.
  const order = sequentialNeeds(tasks)
  const first = again && tasks[0]?.kind === 'slice' ? tasks[0] : null
  const said = (t: PlanTask): string[] => {
    const own = needs[t.id] ?? order[t.id]
    return !first ? own : t.id === first.id ? [] : own.length ? own : [first.id]
  }
  return { needs: Object.fromEntries(tasks.map((t) => [t.id, said(t)])), areas: areasIn(res.structured, tasks), inferred: true, costUsd: res.costUsd }
}
