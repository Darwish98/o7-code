import { ipcMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { findPlan, untickPlan } from '../plan/planFile'
import { modeSettings, parseMode } from '../../shared/plan/mode'
import { parseQuality } from '../../shared/models/router'
import { parseAfterBuild, type StartPlanRun } from '../../shared/plan/planRun'
import { planTestCommand } from '../../shared/plan/testCommand'
import { PARALLEL } from '../../../config/limits'
import { BRANCH_NAME, detectTestCommand } from '../engine/gitops'
import { gitState } from '../projects/git'
import type { AppContext } from '../appContext'

/** How the project's work is tested: what it says itself, else its plan, else what is usual for its language. */
function testCommandOf(projectPath: string, planFile: string): string {
  try {
    return planTestCommand(detectTestCommand(projectPath).command, fs.readFileSync(path.join(projectPath, planFile), 'utf8'), fs.readdirSync(projectPath))
  } catch {
    return 'npm test'
  }
}

/** Building a plan: starting, stopping, resuming and steering the run. */
export function registerPlanRun(ctx: AppContext): void {
  const { projectById } = ctx
  ipcMain.handle('planRun:list', () => ctx.planRunner?.list() ?? [])
  // The window says how much the person hands over, at which quality and up to what limit. The rest is worked out here;
  // the end-to-end checks still say it themselves.
  ipcMain.handle('planRun:start', async (_evt, a: StartPlanRun) => {
    const project = projectById(a.projectId)
    const file = project ? findPlan(project.path) : null
    if (!ctx.planRunner || !project || !file) return { ok: false as const, error: 'This project has no plan.' }
    const base = String(a.base ?? ((await gitState(project.path)).baseBranch || 'main'))
    if (!BRANCH_NAME.test(base) || base.startsWith('-')) return { ok: false as const, error: 'That is not a branch name.' }
    const quality = parseQuality(a.quality)
    const mode = parseMode(a.mode)
    const preset = mode && modeSettings(mode)
    return ctx.planRunner.start({
      projectId: project.id,
      planFile: file,
      base,
      test: a.test ? String(a.test) : testCommandOf(project.path, file),
      parallel: Number(a.parallel) || PARALLEL.planTasks,
      limitUsd: Number(a.limitUsd) || 0,
      quality,
      afterBuild: a.afterBuild === undefined && preset ? preset.afterBuild : parseAfterBuild(a.afterBuild, quality),
      checkGoals: a.checkGoals ?? preset?.checkGoals ?? false,
      mode
    })
  })
  // The person picked which suggested fixes to build (none: the plan is done as it stands).
  ipcMain.handle('planRun:reviewFixes', (_evt, a: { projectId: string; picks: unknown }) =>
    ctx.planRunner ? ctx.planRunner.reviewFixes(String(a?.projectId), Array.isArray(a?.picks) ? a.picks.slice(0, 50) : []) : { ok: false, error: 'Not ready yet.' }
  )
  ipcMain.handle('planRun:stop', (_evt, projectId: string) => ctx.planRunner?.stop(String(projectId)))
  ipcMain.handle('planRun:resume', (_evt, projectId: string, limitUsd?: number) => ctx.planRunner?.resume(String(projectId), limitUsd === undefined ? undefined : Number(limitUsd)))
  ipcMain.handle('planRun:setLimit', (_evt, a: { projectId: string; limitUsd: number }) => ctx.planRunner?.setLimit(String(a?.projectId), Number(a?.limitUsd)) ?? { ok: false, error: 'Not ready yet.' })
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
