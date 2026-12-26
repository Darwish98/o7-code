// A task a person adds on the board, outside the plan, becomes part of the plan: a planner reads
// the plan and its documents, places the task after what it needs (or folds it into a task that
// already covers it), and the plan documents say so. What it writes is checked, and a plan it
// broke is put back as it was.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentAdapter } from '../engine/adapter'
import { analyzeGraph, parsePlan } from '../../shared/plan/planGraph'
import { PLAN_ITEM_FORMAT, PLANNING_DIR } from '../../shared/plan/planTemplate'
import { route, type Quality } from '../../shared/models/router'
import { brief } from '../../shared/crew'

const SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['added', 'extended'] },
    id: { type: 'string' },
    title: { type: 'string' },
    summary: { type: 'string' }
  },
  required: ['action', 'id', 'title', 'summary']
})

export const placePrompt = (task: string, plan: string): string =>
  brief('planner', 'add-task', { task, plan, itemFormat: PLAN_ITEM_FORMAT.split('\n').map((l) => `    ${l}`).join('\n') })

export type AddResult = { ok: true; action: 'added' | 'extended'; id: string; title: string; summary: string; costUsd: number } | { ok: false; error: string }

export async function addToPlan(o: {
  adapter: AgentAdapter
  projectPath: string
  planFile: string
  task: string
  quality?: Quality
  signal: AbortSignal
  onActivity?: (line: string) => void
}): Promise<AddResult> {
  const file = path.join(o.projectPath, o.planFile)
  const docs = path.join(o.projectPath, PLANNING_DIR)
  // Everything it may touch, as it was: a broken result is put back.
  const before = new Map<string, string>()
  for (const name of fs.existsSync(docs) ? fs.readdirSync(docs).filter((n) => n.endsWith('.md')) : []) before.set(path.join(docs, name), fs.readFileSync(path.join(docs, name), 'utf8'))
  if (!before.has(file) && fs.existsSync(file)) before.set(file, fs.readFileSync(file, 'utf8'))
  const restore = (): void => {
    for (const [f, text] of before) fs.writeFileSync(f, text)
  }
  const tasksBefore = parsePlan(before.get(file) ?? '')

  // Placing one task is a planner's judgement, but a small one.
  const pick = route({ role: 'planner', quality: o.quality === 'best' ? 'balanced' : 'fast' })
  const res = await o.adapter.run({
    role: 'planner',
    prompt: placePrompt(o.task, o.planFile),
    cwd: o.projectPath,
    sessionId: crypto.randomUUID(),
    resume: false,
    model: pick.model,
    effort: pick.effort,
    fallbackModels: pick.fallback,
    access: 'edit',
    tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
    leanTools: true,
    maxUsd: 1.5,
    jsonSchema: SCHEMA,
    env: {},
    timeoutMs: 10 * 60_000,
    signal: o.signal,
    onActivity: o.onActivity
  })
  if (!res.ok) {
    restore()
    return { ok: false, error: res.cancelled ? 'Stopped.' : `The planner could not place it: ${res.error ?? 'unknown error'}` }
  }
  const answer = res.structured as { action?: string; id?: unknown; title?: unknown; summary?: unknown } | undefined
  const after = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const tasks = parsePlan(after)
  const graph = analyzeGraph(tasks)
  const lost = tasksBefore.filter((t) => !tasks.some((x) => x.id === t.id))
  if (!tasks.length || graph.cycle || lost.length || tasks.length > tasksBefore.length + 1) {
    restore()
    return { ok: false, error: graph.cycle ? `Placing it made tasks ${graph.cycle.join(' → ')} wait for each other, so the plan was left as it was.` : 'The planner changed more of the plan than it should have, so the plan was left as it was.' }
  }
  const added = tasks.length > tasksBefore.length
  const id = String(answer?.id ?? (added ? tasks.at(-1)!.id : ''))
  const title = String(answer?.title ?? tasks.find((t) => t.id === id)?.title ?? o.task)
  return { ok: true, action: added ? 'added' : 'extended', id, title, summary: String(answer?.summary ?? ''), costUsd: res.costUsd }
}
