import { ipcMain } from 'electron'
import { deleteFlow, listFlows, loadFlow, peekFlow, saveFlow } from '../projects/flows'
import { commandExists } from '../engine/tools'
import type { AppContext } from '../appContext'

/** Playbooks (flows): the files in a project, read and written, and whether a command a flow runs exists here. */
export function registerFlows(ctx: AppContext): void {
  const { userDataDir } = ctx
  ipcMain.handle('flows:list', (_evt, projectId: string) => listFlows(userDataDir(), projectId))
  ipcMain.handle('flows:load', (_evt, a: { projectId: string; slug: string }) =>
    loadFlow(userDataDir(), a.projectId, a.slug)
  )
  ipcMain.handle(
    'flows:save',
    (_evt, a: { projectId: string; slug: string; blueprint: unknown; expected?: string | null }) =>
      saveFlow(userDataDir(), a.projectId, a.slug, a.blueprint, a.expected)
  )
  ipcMain.handle('flows:peek', (_evt, a: { projectId: string; slug: string }) =>
    peekFlow(userDataDir(), a.projectId, a.slug)
  )
  ipcMain.handle('flows:delete', (_evt, a: { projectId: string; slug: string }) =>
    deleteFlow(userDataDir(), a.projectId, a.slug)
  )
  // Whether a command a flow is about to run exists on this machine (the first word of it).
  ipcMain.handle('tools:exists', (_evt, command: string) => commandExists(String(command ?? '')))
}
