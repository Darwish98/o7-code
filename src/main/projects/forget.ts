// Forgetting a project: everything Agent Ship itself keeps about it goes, so adding the
// folder again starts clean. Its own folder, files and branches are never touched.
import { removeRunCopies } from '../engine/gitops'
import type { RunStore } from '../engine/store'

export interface ForgetDeps {
  store: Pick<RunStore, 'runsOf' | 'remove'>
  engine: { cancel(runId: string): boolean; whenDone(runId: string): Promise<void> }
  plans: { forget(projectId: string): void }
  worktreeRoot: string
}

/** How long a run that is stopped may take to wind down before its record is deleted anyway. */
const WIND_DOWN_MS = 30_000

export async function forgetProject(projectId: string, d: ForgetDeps): Promise<{ runs: number; copies: number }> {
  // The plan first, so nothing starts a new run while the old ones are stopped.
  d.plans.forget(projectId)
  const runs = d.store.runsOf(projectId)
  const live = runs.filter((r) => r.active && d.engine.cancel(r.runId))
  await Promise.race([Promise.all(live.map((r) => d.engine.whenDone(r.runId))), new Promise((r) => setTimeout(r, WIND_DOWN_MS))])
  const copies = await removeRunCopies(d.worktreeRoot, runs.map((r) => r.runId)).catch(() => 0)
  for (const r of runs) d.store.remove(r.runId)
  return { runs: runs.length, copies }
}
