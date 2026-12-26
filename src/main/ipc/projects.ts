import { dialog, ipcMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { worktreeRootFor } from '../engine/runner'
import { log } from '../log'
import { findPlan, untickPlan } from '../plan/planFile'
import * as shipyard from '../projects/projects'
import { forgetProject } from '../projects/forget'
import { stopPreview } from '../preview/preview'
import { initRepo, inspectProject, projectRoot } from '../projects/projectSetup'
import type { AppContext } from '../appContext'

/** Projects: adding, removing and forgetting them, and the app-wide settings kept with them. */
export function registerProjects(ctx: AppContext): void {
  const { userDataDir, projectById } = ctx
  ipcMain.handle('shipyard:list', () => shipyard.loadProjects(userDataDir()))

  ipcMain.handle('shipyard:addProject', async () => {
    if (!ctx.mainWindow) return shipyard.loadProjects(userDataDir())
    // Test seam: end-to-end scripts cannot click a native folder picker.
    const picked = process.env.AGENT_SHIP_TEST_PICK_FOLDER
    const result = picked
      ? { canceled: false, filePaths: [picked] }
      : await dialog.showOpenDialog(ctx.mainWindow, {
          title: 'Add a project',
          properties: ['openDirectory', 'createDirectory']
        })
    if (result.canceled || !result.filePaths[0]) return shipyard.loadProjects(userDataDir())
    // A folder inside a repository means the repository: runs work on all of it, and its plan is at the top.
    const picked0 = path.resolve(result.filePaths[0])
    const folder = await projectRoot(picked0)
    const real = (d: string): string => {
      try {
        return fs.realpathSync.native(d).toLowerCase()
      } catch {
        return d.toLowerCase()
      }
    }
    if (real(folder) !== real(picked0) && !picked) {
      void dialog.showMessageBox(ctx.mainWindow, { type: 'info', message: `Added ${path.basename(folder)}`, detail: `${path.basename(picked0)} is a folder inside the ${path.basename(folder)} repository, so the whole repository was added: ${folder}` })
    }
    // A folder with no git becomes a repository, so a new idea can start from an empty directory.
    const made = await initRepo(folder)
    if (!made.ok) {
      void dialog.showMessageBox(ctx.mainWindow, { type: 'warning', message: 'Could not set this folder up', detail: made.error })
      return shipyard.loadProjects(userDataDir())
    }
    return shipyard.addProject(userDataDir(), folder)
  })
  ipcMain.handle('project:state', async (_evt, projectId: string) => {
    const project = projectById(projectId)
    if (!project) return null
    return { ...(await inspectProject(project.path)), plan: findPlan(project.path) }
  })

  ipcMain.handle('shipyard:addPath', (_evt, projectPath: string) =>
    shipyard.addProjectIfRepo(userDataDir(), String(projectPath))
  )

  ipcMain.handle('shipyard:removeProject', (_evt, id: string) => {
    stopPreview(String(id), 0)
    return shipyard.removeProject(userDataDir(), id)
  })

  // Removes the project and everything Agent Ship kept about it: runs, plan progress, scratch copies.
  ipcMain.handle('shipyard:forgetProject', async (_evt, a: { id: string; path: string }) => {
    const id = String(a.id)
    stopPreview(id, 0)
    const done = ctx.runStore && ctx.engine && ctx.planRunner ? await forgetProject(id, { store: ctx.runStore, engine: ctx.engine, plans: ctx.planRunner, worktreeRoot: worktreeRootFor(userDataDir()) }) : { runs: 0, copies: 0 }
    // The ticks in its plan are progress Agent Ship recorded: adding it again builds the plan from the start.
    const project = projectById(id)
    if (project) untickPlan(project.path)
    shipyard.removeProject(userDataDir(), id)
    shipyard.hideProjectPath(userDataDir(), String(a.path))
    log.info('forget', `forgot ${id}: ${done.runs} run(s), ${done.copies} scratch copy(ies)`)
    return done
  })

  ipcMain.handle('shipyard:hiddenProjects', () => shipyard.loadHiddenProjects(userDataDir()))
  ipcMain.handle('shipyard:hideProjectPath', (_evt, projectPath: string) => shipyard.hideProjectPath(userDataDir(), String(projectPath)))

  ipcMain.handle('settings:get', () => shipyard.loadSettings(userDataDir()))
  ipcMain.handle('settings:set', (_evt, patch: Partial<shipyard.Settings>) =>
    shipyard.saveSettings(userDataDir(), patch)
  )
}
