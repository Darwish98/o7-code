import fs from 'node:fs'
import path from 'node:path'
import { findPlan } from '../plan/planFile'
import { answerFromPicks } from '../plan/proxy'
import { goalOf } from '../../shared/plan/goals'
import { settleGuess } from '../../shared/plan/guesses'
import { commitPaths } from '../projects/projectSetup'
import { OVERVIEW_FILE, PLANNING_DIR } from '../../shared/plan/planTemplate'
import { addTask, parsePlan } from '../../shared/plan/planGraph'
import type { AppContext } from '../appContext'

type Guesses = Pick<AppContext, 'projectById' | 'planRunner' | 'workAdapter'>

/**
 * Settles one of a builder's guesses: the choice is written to OVERVIEW.md as a settled ✓ assumption, and a choice
 * other than what was built adds one small fix task for that goal. `from`: answered from the person's picks by the
 * proxy, quoting the pick, rather than by the person.
 */
export async function settleOneGuess(ctx: Guesses, projectId: string, key: string, index: number, given: string, from?: { cite: string }): Promise<{ ok: true; knob: string; added?: string } | { ok: false; error: string }> {
  const project = ctx.projectById(projectId)
  const planFile = project ? findPlan(project.path) : null
  const run = project ? ctx.planRunner?.get(project.id) : null
  if (!project || !planFile || !run) return { ok: false, error: 'This project has no plan run.' }
  const task = run.tasks.find((t) => t.key === key)
  const guess = task?.guesses?.[index]
  if (!task || !guess) return { ok: false, error: 'That guess is gone.' }
  if (guess.answer) return { ok: false, error: 'That guess is already settled.' }
  const choice = given.replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!choice) return { ok: false, error: 'Pick what it should be.' }
  const keep = choice.toLowerCase() === guess.chosen.toLowerCase()
  const who = from ? `the person's own pick (${from.cite})` : 'the person'
  try {
    const overviewPath = path.join(project.path, OVERVIEW_FILE)
    const settled = settleGuess(fs.existsSync(overviewPath) ? fs.readFileSync(overviewPath, 'utf8') : '', guess, choice)
    fs.writeFileSync(overviewPath, settled.text)
    let added: string | undefined
    if (!keep) {
      const file = path.join(project.path, planFile)
      const text = fs.readFileSync(file, 'utf8')
      const own = parsePlan(text).find((t) => t.key === task.key) ?? parsePlan(text).find((t) => t.id === task.id)
      const slot = own ? goalOf(own) : 'other'
      const covers = slot === 'foundation' || slot === 'other' ? [] : [slot]
      const r = addTask(text, `${guess.decision}: ${choice}`, `${guess.decision}: ${choice}, as ${from ? 'the person picked' : 'the person chose'}, and a test shows it.`, own && task.status !== 'landed' ? [own.id] : [], {
        detail: `Task ${task.id} built "${guess.chosen}"; ${who} says "${choice}" (${settled.id}). Change that, and nothing else.`,
        kind: 'polish',
        size: 'S',
        covers,
        restsOn: [settled.id]
      })
      fs.writeFileSync(file, r.text)
      added = r.id
    }
    const how = from ? `from your picks: ${from.cite}` : keep ? 'kept' : ''
    await commitPaths(project.path, keep ? [PLANNING_DIR] : [PLANNING_DIR, planFile], `Plan: ${guess.decision}: ${choice}${how ? ` (${how})` : ''}`.slice(0, 300))
    ctx.planRunner!.answerGuess(project.id, task.key, index, { answer: keep ? 'kept' : 'changed', knob: settled.id, ...(keep ? {} : { choice }), ...(from ? { by: 'picks' as const, cite: from.cite } : {}) })
    if (added) await ctx.planRunner!.planEdited(project.id)
    return { ok: true, knob: settled.id, ...(added ? { added } : {}) }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}


/** Hands-off: a builder's open guesses go to the proxy, which answers those the person's picks decide. The rest stay open. */
export async function answerGuessesFromPicks(ctx: Guesses, projectId: string, key: string): Promise<void> {
  const project = ctx.projectById(projectId)
  const task = ctx.planRunner?.get(projectId)?.tasks.find((t) => t.key === key)
  const open = (task?.guesses ?? []).map((g, i) => ({ g, i })).filter((x) => !x.g.answer)
  if (!project || !task || !open.length) return
  const r = await answerFromPicks({ adapter: ctx.workAdapter(), projectPath: project.path, guesses: task.guesses!, signal: new AbortController().signal })
  ctx.planRunner?.addAnswerSpend(projectId, r.costUsd, r.tokens)
  if (!r.ok) return
  // One at a time: each writes OVERVIEW.md and commits.
  for (const a of r.answers) await settleOneGuess(ctx, projectId, key, a.index, a.choice, { cite: a.cite })
}
