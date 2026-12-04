// Working out which plan tasks depend on which: one small, cheap, read-only call
// with only the tasks' own text. What it answers is checked and never trusted as
// given, and failing it costs nothing: the plan simply runs in file order.
import crypto from 'node:crypto'
import type { AgentAdapter } from './engine/adapter'
import { analyzeGraph, sequentialNeeds, type PlanTask } from '../shared/planGraph'
import { FIXED_MODELS } from '../../config/models'

const SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, needs: { type: 'array', items: { type: 'string' } } },
        required: ['id', 'needs']
      }
    }
  },
  required: ['tasks']
})

const PROMPT = [
  'These are the tasks of a software plan. For each one, list which others must be FINISHED before it can start,',
  'because it uses what they build. Tasks that touch unrelated things need nothing from each other and can be',
  'built at the same time: only list a real dependency, not an order that merely looks tidy. List direct',
  'dependencies only. Do not read any files.',
  '',
  'Reply as JSON: {"tasks": [{"id": "2", "needs": ["1"]}]}.',
  '',
  'Tasks:'
].join('\n')

export interface InferredNeeds {
  needs: Record<string, string[]>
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

export async function inferNeeds(adapter: AgentAdapter, cwd: string, tasks: readonly PlanTask[]): Promise<InferredNeeds> {
  const fallback = (costUsd: number): InferredNeeds => ({ needs: sequentialNeeds(tasks), inferred: false, costUsd })
  const unsaid = tasks.filter((t) => t.needs === null)
  if (!unsaid.length) return fallback(0)
  const lines = tasks.map((t) => `${t.id}. ${t.title}${t.detail ? `: ${t.detail.slice(0, 200)}` : ''}${t.doneWhen ? ` (done when: ${t.doneWhen.slice(0, 160)})` : ''}`)
  const res = await adapter.run({
    role: 'classify',
    prompt: `${PROMPT}\n${lines.join('\n')}`,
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
  return { needs: Object.fromEntries(tasks.map((t) => [t.id, needs[t.id] ?? order[t.id]])), inferred: true, costUsd: res.costUsd }
}
