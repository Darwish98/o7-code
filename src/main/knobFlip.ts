// A person flips a knob: an assumption the plan rests on gets another of its options. The choice is
// written into OVERVIEW.md without any model, then a planner makes the plan match: items not built yet
// are rewritten for the new choice, and when something already built rests on it, one new item changes
// the built app to match. What it writes is checked, and a plan it broke is put back as it was.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentAdapter } from './engine/adapter'
import { blastRadius, parseKnobs, setKnob, type KnobChange } from '../shared/knobs'
import { analyzeGraph, parsePlan, type PlanTask } from '../shared/planGraph'
import { OVERVIEW_FILE, PLAN_ITEM_FORMAT, PLANNING_DIR } from '../shared/planTemplate'
import { route, type Quality } from '../shared/router'

const SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    added: { type: 'string', description: 'The number of the item you added, or an empty string.' },
    changed: { type: 'array', items: { type: 'string' }, description: 'The numbers of the items you rewrote.' },
    summary: { type: 'string' }
  },
  required: ['added', 'changed', 'summary']
})

const list = (tasks: readonly PlanTask[]): string => tasks.map((t) => `${t.id} (${t.title}${t.done ? ', built' : ''})`).join(', ')

export function flipPrompt(changes: readonly KnobChange[], plan: string, affected: readonly PlanTask[], downstream: readonly PlanTask[]): string {
  const said = changes.map((c) => `${c.id} ${c.name}: from "${c.from}" to "${c.to}"`).join('; ')
  const built = affected.filter((t) => t.done)
  return [
    `The person changed what the plan assumes. ${said}. ${OVERVIEW_FILE} already says so.`,
    '',
    `Make ${plan} match. First read it, and planning/OVERVIEW.md, planning/DIRECTION.md and planning/DESIGN.md where they exist,`,
    'and look at the code, so you know what exists and what is planned.',
    '',
    affected.length ? `Items that rest on it: ${list(affected)}.` : 'No item says it rests on it. Check whether any item really does, and treat it as resting on it if so.',
    downstream.length ? `Items that build on those, and may need a word changed: ${list(downstream)}.` : '',
    '',
    '- Rewrite each affected item that is not built yet (its box is not ticked) so it builds the new choice: its text,',
    '  "Done when" and "In the app" lines. Keep its number, title, Needs and tick box.',
    built.length
      ? `- Items ${built.map((t) => t.id).join(', ')} are already built on the old choice. Add ONE new item at the end, numbered after the last, that changes the built app to the new choice, in exactly the format the plan uses:`
      : '- Nothing built rests on it, so add no item.',
    ...(built.length ? PLAN_ITEM_FORMAT.split('\n').map((l) => `    ${l}`) : []),
    ...(built.length
      ? ['  Its Covers line names what the built items cover, its Rests on line names the changed knobs, and its Needs line', '  names only items not built yet that it must follow, or none.']
      : []),
    '- Never untick a built item, never renumber, and never make items wait for each other in a loop.',
    '- If the choice changes the design or the look, say so in a sentence in DESIGN.md or DIRECTION.md.',
    '',
    'Write no code: it is built later with the rest of the plan.',
    'Reply with JSON: the number of the item you added (or ""), the numbers of the items you rewrote, and one sentence on what changes.'
  ]
    .filter((l, i, all) => l !== '' || all[i - 1] !== '')
    .join('\n')
}

export type FlipResult =
  | { ok: true; changes: KnobChange[]; added: string; changed: string[]; summary: string; costUsd: number }
  | { ok: false; error: string }

export async function flipKnob(o: {
  adapter: AgentAdapter
  projectPath: string
  planFile: string
  knob: string
  value: string
  quality?: Quality
  signal: AbortSignal
  onActivity?: (line: string) => void
}): Promise<FlipResult> {
  const file = path.join(o.projectPath, o.planFile)
  const overviewFile = path.join(o.projectPath, OVERVIEW_FILE)
  const docs = path.join(o.projectPath, PLANNING_DIR)
  if (!fs.existsSync(overviewFile)) return { ok: false, error: `${OVERVIEW_FILE} is missing, so there is nothing to flip.` }
  // Everything it may touch, as it was: a broken result is put back.
  const before = new Map<string, string>()
  for (const name of fs.existsSync(docs) ? fs.readdirSync(docs).filter((n) => n.endsWith('.md')) : []) before.set(path.join(docs, name), fs.readFileSync(path.join(docs, name), 'utf8'))
  if (!before.has(file) && fs.existsSync(file)) before.set(file, fs.readFileSync(file, 'utf8'))
  const restore = (): void => {
    for (const [f, text] of before) fs.writeFileSync(f, text)
  }

  const { text, changes } = setKnob(before.get(overviewFile) ?? '', o.knob, o.value, { settle: true })
  if (!changes.length) return { ok: false, error: 'That is already the choice, or not one of its options.' }
  fs.writeFileSync(overviewFile, text)

  const tasksBefore = parsePlan(before.get(file) ?? '')
  const radius = blastRadius(tasksBefore, changes.map((c) => c.id))
  const byId = new Map(tasksBefore.map((t) => [t.id, t]))
  const affected = radius.direct.map((id) => byId.get(id)!)
  const downstream = radius.downstream.map((id) => byId.get(id)!)

  // Rewriting a few items for a new choice is a planner's judgement, but a small one.
  const pick = route({ role: 'planner', quality: o.quality === 'best' ? 'balanced' : 'fast' })
  const res = await o.adapter.run({
    role: 'planner',
    prompt: flipPrompt(changes, o.planFile, affected, downstream),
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
    return { ok: false, error: res.cancelled ? 'Stopped.' : `The planner could not change the plan: ${res.error ?? 'unknown error'}` }
  }
  const after = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const tasks = parsePlan(after)
  const graph = analyzeGraph(tasks)
  const lost = tasksBefore.filter((t) => !tasks.some((x) => x.id === t.id))
  const unticked = tasksBefore.filter((t) => t.done && tasks.some((x) => x.id === t.id && !x.done))
  if (!tasks.length || graph.cycle || lost.length || unticked.length || tasks.length > tasksBefore.length + 1) {
    restore()
    return { ok: false, error: graph.cycle ? `The change made items ${graph.cycle.join(' → ')} wait for each other, so the plan was left as it was.` : 'The planner changed more of the plan than it should have, so the plan was left as it was.' }
  }
  // The choice itself stays, whatever the planner did to the file.
  const now = fs.existsSync(overviewFile) ? fs.readFileSync(overviewFile, 'utf8') : text
  const kept = changes.every((c) => { const k = parseKnobs(now).find((x) => x.id === c.id); return k?.value === c.to && k.settled })
  if (!kept) fs.writeFileSync(overviewFile, changes.reduce((t, c) => setKnob(t, c.id, c.to, { settle: true }).text, now))
  const answer = res.structured as { added?: unknown; changed?: unknown; summary?: unknown } | undefined
  const added = tasks.length > tasksBefore.length ? tasks.at(-1)!.id : ''
  const changed = Array.isArray(answer?.changed) ? answer.changed.map(String).filter((id) => tasks.some((t) => t.id === id)) : []
  return { ok: true, changes, added, changed, summary: String(answer?.summary ?? ''), costUsd: res.costUsd }
}
