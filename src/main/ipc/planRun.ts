import { ipcMain } from 'electron'
import { findPlan, untickPlan } from '../plan/planFile'
import { parseMode } from '../../shared/plan/mode'
import { parseQuality } from '../../shared/models/router'
import { parseAfterBuild } from '../../shared/plan/planRun'
import { BRANCH_NAME } from '../engine/gitops'
import type { AppContext } from '../appContext'

/** Building a plan: starting, stopping, resuming and steering the run. */
export function registerPlanRun(ctx: AppContext): void {
  const { projectById } = ctx
  ipcMain.handle('planRun:list', () => ctx.planRunner?.list() ?? [])
  ipcMain.handle('planRun:start', async (_evt, a: { projectId: string; base: string; test: string; landVia: 'local' | 'pr'; parallel: number; limitUsd: number; quality?: string; afterBuild?: string; checkGoals?: boolean; mode?: string }) => {
    const project = projectById(a.projectId)
    const file = project ? findPlan(project.path) : null
    if (!ctx.planRunner || !project || !file) return { ok: false as const, error: 'This project has no plan.' }
    if (!BRANCH_NAME.test(String(a.base)) || String(a.base).startsWith('-')) return { ok: false as const, error: 'That is not a branch name.' }
    return ctx.planRunner.start({ projectId: project.id, planFile: file, base: a.base, test: String(a.test ?? ''), landVia: a.landVia === 'pr' ? 'pr' : 'local', parallel: Number(a.parallel) || 2, limitUsd: Number(a.limitUsd) || 0, quality: parseQuality(a.quality), afterBuild: parseAfterBuild(a.afterBuild, parseQuality(a.quality)), checkGoals: a.checkGoals === true, mode: parseMode(a.mode) })
  })
  // The person picked which suggested fixes to build (none: the plan is done as it stands).
  ipcMain.handle('planRun:reviewFixes', (_evt, a: { projectId: string; picks: unknown }) =>
    ctx.planRunner ? ctx.planRunner.reviewFixes(String(a?.projectId), Array.isArray(a?.picks) ? a.picks.slice(0, 50) : []) : { ok: false, error: 'Not ready yet.' }
  )
  ipcMain.handle('planRun:stop', (_evt, projectId: string) => ctx.planRunner?.stop(String(projectId)))
  ipcMain.handle('planRun:resume', (_evt, projectId: string, limitUsd?: number) => ctx.planRunner?.resume(String(projectId), limitUsd === undefined ? undefined : Number(limitUsd)))
  ipcMain.handle('planRun:retry', (_evt, a: { projectId: string; key: string }) => ctx.planRunner?.retry(String(a.projectId), String(a.key)))
  // Hands-on: the person lands a task that was built and reviewed.
  ipcMain.handle('planRun:approveLanding', (_evt, a: { projectId: string; key: string }) => ctx.planRunner?.approveLanding(String(a.projectId), String(a.key)) ?? false)
  // The plan builds again from task 1: any run stops, its progress is dropped, and every task is unticked.
  ipcMain.handle('planRun:startOver', (_evt, projectId: string) => {
    const project = projectById(String(projectId))
    if (!project) return false
    ctx.planRunner?.forget(project.id)
    return untickPlan(project.path)
  })
}
