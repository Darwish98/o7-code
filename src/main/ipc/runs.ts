import { ipcMain } from 'electron'
import { detectTestCommand, diffSummary } from '../engine/gitops'
import { MONEY } from '../../../config/limits'
import { foldRun } from '../../shared/flows/runs'
import { buildPlanBlueprint, PLAN_FLOW } from '../../shared/flows/patterns'
import { loadFlow } from '../projects/flows'
import { gitState } from '../projects/git'
import type { AppContext } from '../appContext'

/** Runs: the renderer names a project and a flow; the engine reads the blueprint from disk itself, so it only ever executes what is in the repo. */
export function registerRuns(ctx: AppContext): void {
  const { userDataDir, projectById } = ctx
  // Every run the board can show: Done keeps finished work however old, so it is not cut to the newest few.
  ipcMain.handle('runs:list', () => ctx.runStore?.list(1000) ?? [])
  /** What `{{base}}` and `{{test}}` should be for a project: its own base branch and the test command found in it. */
  const projectDefaults = async (projectPath: string): Promise<{ base: string; test: string; testSource: string }> => {
    const git = await gitState(projectPath)
    const test = detectTestCommand(projectPath)
    return { base: git.baseBranch || 'main', test: test.command || 'npm test', testSource: test.source }
  }
  ipcMain.handle(
    'runs:start',
    async (_evt, a: { projectId: string; slug: string; inputs: Record<string, string>; limitUsd?: number }) => {
      if (!ctx.engine) return { ok: false, error: 'The run engine is not ready.' }
      const project = projectById(a.projectId)
      if (!project) return { ok: false, error: 'Unknown project.' }
      const flow = loadFlow(userDataDir(), a.projectId, a.slug)
      if (!flow.ok) return { ok: false, error: flow.error }
      const inputs: Record<string, string> = Object.fromEntries(
        Object.entries(a.inputs ?? {}).map(([k, v]) => [k, String(v).slice(0, 20_000)])
      )
      // A flow that asks for the base branch or the test command gets them from the
      // project when the caller left them blank, so every way of starting it works.
      const declares = (name: string): boolean => flow.blueprint.inputs.some((i) => i.name === name)
      if ((declares('base') && !inputs.base?.trim()) || (declares('test') && !inputs.test?.trim())) {
        const d = await projectDefaults(project.path)
        if (declares('base') && !inputs.base?.trim()) inputs.base = d.base
        if (declares('test') && !inputs.test?.trim()) inputs.test = d.test
      }
      return ctx.engine.start({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        flowSlug: a.slug,
        blueprint: flow.blueprint,
        inputs,
        limitUsd: typeof a.limitUsd === 'number' ? a.limitUsd : undefined
      })
    }
  )
  ipcMain.handle('runs:plan', async (_evt, a: { projectId: string; idea: string }) => {
    if (!ctx.engine) return { ok: false, error: 'The run engine is not ready.' }
    const project = projectById(a.projectId)
    if (!project) return { ok: false, error: 'Unknown project.' }
    const idea = String(a.idea ?? '').slice(0, 20_000)
    if (!idea.trim()) return { ok: false, error: 'Describe the idea first.' }
    return ctx.engine.start({
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      flowSlug: PLAN_FLOW,
      blueprint: buildPlanBlueprint(),
      inputs: { idea }
    })
  })

  ipcMain.handle('runs:cancel', (_evt, runId: string) => ctx.engine?.cancel(runId) ?? false)
  // Only the run id crosses IPC; what resumes is the engine's own recorded log.
  ipcMain.handle('runs:resume', async (_evt, runId: string) => {
    if (!ctx.engine || !ctx.runStore) return { ok: false, error: 'The run engine is not ready.' }
    return ctx.engine.resume(ctx.runStore.read(String(runId)))
  })
  // More (or less) for one run: while it works, or to carry on one that stopped at its limit. A plan's runs share the plan's.
  ipcMain.handle('runs:setLimit', async (_evt, a: { runId: string; limitUsd: number }) => {
    if (!ctx.engine || !ctx.runStore) return { ok: false, error: 'The run engine is not ready.' }
    const runId = String(a?.runId)
    const usd = Number(a?.limitUsd)
    if (!Number.isFinite(usd) || usd < MONEY.minRunLimitUsd) return { ok: false, error: 'Give a limit in dollars.' }
    const events = ctx.runStore.read(runId)
    const view = foldRun(events)
    if (!view) return { ok: false, error: 'That run is gone.' }
    if (usd <= view.spentUsd) return { ok: false, error: `$${view.spentUsd.toFixed(2)} is already spent, so the limit has to be higher.` }
    if (view.status === 'budget') return ctx.engine.resume(events, usd)
    return ctx.engine.setLimit(runId, usd) ? { ok: true, runId } : { ok: false, error: 'That run is not working any more.' }
  })
  ipcMain.handle('runs:decide', (_evt, a: { runId: string; approve: boolean; note: string }) =>
    ctx.engine?.decide(a.runId, a.approve, String(a.note ?? '').slice(0, 2_000)) ?? false
  )
  ipcMain.handle('git:branchSummary', (_evt, a: { cwd: string; base: string; branch: string }) =>
    diffSummary(a.cwd, a.base, a.branch)
  )
}
