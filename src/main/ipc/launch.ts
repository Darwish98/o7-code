import { ipcMain } from 'electron'
import { lookForLaunch } from '../projects/launch'
import type { AppContext } from '../appContext'

/** The Launch screen: what the project's own files say about how ready it is to be shown. */
export function registerLaunch(ctx: AppContext): void {
  const { projectById } = ctx
  ipcMain.handle('launch:look', async (_evt, projectId: string) => {
    const project = projectById(projectId)
    return project ? lookForLaunch(project.path) : null
  })
}
