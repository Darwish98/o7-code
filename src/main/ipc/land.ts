import { ipcMain } from 'electron'
import * as gitops from '../engine/gitops'
import { BRANCH_NAME, detectTestCommand, isClean, refExists, worktreeHolding } from '../engine/gitops'
import { buildLandBlueprint, LAND_FLOW } from '../../shared/flows/patterns'
import { gitState } from '../projects/git'
import { createPrivateRepo, githubAccess, loadPrs, openPullRequest, prReadiness, recordPr } from '../plan/pr'
import type { AppContext } from '../appContext'

/** Shipping work: what it would do, then doing it, locally or through a pull request. The plan is computed from the repo itself, and the run is a normal engine run of a pipeline built here in the main process, so nothing the renderer sends can change what steps exist. */
export function registerLand(ctx: AppContext): void {
  const { userDataDir, projectById } = ctx
  // Landing through a pull request: gh pushes and opens it; nothing local moves.
  ipcMain.handle('land:prReady', async (_evt, projectId: string) => {
    const project = projectById(projectId)
    return project ? prReadiness(project.path) : { ok: false as const, reason: 'Unknown project.' }
  })
  ipcMain.handle('land:openPr', async (_evt, a: { projectId: string; branch: string; base: string; title: string; body: string }) => {
    const project = projectById(a?.projectId)
    if (!project) return { ok: false as const, error: 'Unknown project.' }
    if (!BRANCH_NAME.test(String(a.branch)) || !BRANCH_NAME.test(String(a.base))) return { ok: false as const, error: 'That is not a branch name.' }
    if (!(await refExists(project.path, `refs/heads/${a.branch}`))) return { ok: false as const, error: `The branch "${a.branch}" no longer exists.` }
    const title = String(a.title ?? '').trim().slice(0, 200)
    if (!title) return { ok: false as const, error: 'A pull request needs a title.' }
    const r = await openPullRequest({ cwd: project.path, branch: a.branch, base: a.base, title, body: String(a.body ?? '').slice(0, 30_000) })
    if (r.ok) recordPr(userDataDir(), { projectId: project.id, branch: a.branch, url: r.url, number: r.number, at: Date.now() })
    return r
  })
  ipcMain.handle('prs:list', () => loadPrs(userDataDir()))

  ipcMain.handle('land:plan', async (_evt, a: { projectId: string; branch: string }) => {
    const project = projectById(a.projectId)
    if (!project) return { ok: false as const, error: 'Unknown project.' }
    if (!BRANCH_NAME.test(a.branch) || !(await refExists(project.path, `refs/heads/${a.branch}`))) {
      return { ok: false as const, error: `The branch "${a.branch}" no longer exists.` }
    }
    const git = await gitState(project.path)
    const baseBranch = git.baseBranch || 'main'
    const test = detectTestCommand(project.path)
    const holder = await worktreeHolding(project.path, baseBranch)
    return {
      ok: true as const,
      baseBranch,
      testCommand: test.command,
      testSource: test.source,
      baseCheckedOutAt: holder,
      baseHasUncommittedChanges: holder ? !(await isClean(holder)) : false
    }
  })
  // A session's uncommitted work. What "landing" it means depends on where it is:
  //  - on a feature branch: commit it there (as `git add -A && git commit`), then land the branch;
  //  - on the base branch itself: never commit untested work to it. Snapshot the files
  //    onto a NEW branch, test and merge that, and only at the end advance the base,
  //    absorbing the files only if they are exactly what was tested.
  const belongsToProject = async (projectPath: string, cwd: string): Promise<boolean> => {
    try {
      return (await gitops.commonDir(cwd)) === (await gitops.commonDir(projectPath))
    } catch {
      return false
    }
  }

  ipcMain.handle('land:workPlan', async (_evt, a: { projectId: string; cwd: string }) => {
    const project = projectById(a.projectId)
    if (!project) return { ok: false as const, error: 'Unknown project.' }
    if (!(await belongsToProject(project.path, a.cwd))) return { ok: false as const, error: 'That folder is not part of this project.' }
    const top = await gitops.topLevel(a.cwd)
    const state = await gitState(top)
    const current = await gitops.currentBranch(top)
    const baseBranch = state.baseBranch || 'main'
    const test = detectTestCommand(project.path)
    if (!current) return { ok: false as const, error: 'That checkout is on a detached HEAD, so there is no branch to work from. Check out a branch first.' }
    if (state.dirtyFiles === 0) return { ok: false as const, error: 'There is nothing uncommitted to land.' }
    return {
      ok: true as const,
      checkout: top,
      currentBranch: current,
      baseBranch,
      files: state.dirtyFiles,
      mode: (current === baseBranch ? 'on-base' : 'on-branch') as 'on-base' | 'on-branch',
      testCommand: test.command,
      testSource: test.source
    }
  })

  ipcMain.handle(
    'runs:landWork',
    async (
      _evt,
      a: {
        projectId: string
        cwd: string
        sessionId: string
        baseBranch: string
        testCommand: string
        resolveConflicts: boolean
        message: string
      }
    ) => {
      if (!ctx.engine) return { ok: false, error: 'The run engine is not ready.' }
      const project = projectById(a.projectId)
      if (!project) return { ok: false, error: 'Unknown project.' }
      if (!BRANCH_NAME.test(a.baseBranch)) return { ok: false, error: 'Invalid branch name.' }
      if (!(await belongsToProject(project.path, a.cwd))) return { ok: false, error: 'That folder is not part of this project.' }
      const test = String(a.testCommand ?? '').trim()
      if (test.length > 1000 || /[\r\n]/.test(test)) return { ok: false, error: 'The test command must be a single line.' }
      const message = String(a.message ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || 'Work from a Claude Code session'

      const top = await gitops.topLevel(a.cwd)
      const current = await gitops.currentBranch(top)
      if (!current) return { ok: false, error: 'That checkout is on a detached HEAD, so there is no branch to work from.' }

      let branch = current
      let createdBranch = ''
      try {
        if (current === a.baseBranch) {
          const snap = await gitops.snapshotCommit(top, message)
          if (!snap.changed) return { ok: false, error: 'There is nothing uncommitted to land.' }
          branch = await gitops.createBranchAt(project.path, `agentship/work-${Date.now().toString(36)}`, snap.sha)
          createdBranch = branch
        } else {
          branch = (await gitops.commitToCurrentBranch(top, message)).branch
        }
      } catch (err) {
        return { ok: false, error: (err as Error).message }
      }

      const result = await ctx.engine.start({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        flowSlug: LAND_FLOW,
        blueprint: buildLandBlueprint({ branch, base: a.baseBranch, testCommand: test, resolveConflicts: Boolean(a.resolveConflicts) }),
        // `checkout` ties this landing to the session that made the work, so the Board can show its pipeline on that card.
        inputs: { branch, checkout: top, session: /^[A-Za-z0-9_-]{1,64}$/.test(String(a.sessionId)) ? String(a.sessionId) : '' }
      })
      if (!result.ok) {
        // Do not leave a stray branch we made for a run that never started.
        if (createdBranch) await gitops.deleteBranch(project.path, createdBranch)
        else return { ok: false, error: `${result.error} (Your work was committed to ${branch}.)` }
      }
      return result
    }
  )

  ipcMain.handle(
    'runs:land',
    async (_evt, a: { projectId: string; branch: string; baseBranch: string; testCommand: string; resolveConflicts: boolean }) => {
      if (!ctx.engine) return { ok: false, error: 'The run engine is not ready.' }
      const project = projectById(a.projectId)
      if (!project) return { ok: false, error: 'Unknown project.' }
      if (!BRANCH_NAME.test(a.branch) || !BRANCH_NAME.test(a.baseBranch)) return { ok: false, error: 'Invalid branch name.' }
      if (a.branch === a.baseBranch) return { ok: false, error: 'A branch cannot be landed on itself.' }
      const test = String(a.testCommand ?? '').trim()
      if (test.length > 1000 || /[\r\n]/.test(test)) return { ok: false, error: 'The test command must be a single line.' }
      const blueprint = buildLandBlueprint({
        branch: a.branch,
        base: a.baseBranch,
        testCommand: test,
        resolveConflicts: Boolean(a.resolveConflicts)
      })
      return ctx.engine.start({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        flowSlug: LAND_FLOW,
        blueprint,
        inputs: { branch: a.branch }
      })
    }
  )
  ipcMain.handle('github:access', async (_evt, projectId: string) => {
    const project = projectById(projectId)
    return project ? githubAccess(project.path) : { ok: false as const, code: 'no-remote' as const, reason: 'Unknown project.' }
  })
  // Only on the person's click, in the map's Land-through-GitHub panel.
  ipcMain.handle('github:createRepo', async (_evt, a: { projectId: string; name: string }) => {
    const project = projectById(a.projectId)
    return project ? createPrivateRepo(project.path, String(a.name ?? '')) : { ok: false as const, error: 'Unknown project.' }
  })
}
