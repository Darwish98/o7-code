import { ipcMain } from 'electron'
import { InterviewManager } from '../plan/interview'
import { parseChanges } from '../../shared/plan/interview'
import type { AppContext } from '../appContext'

let interviews: InterviewManager | null = null

/** The planning interview: one resumed agent session per interview. Only the project id crosses IPC; the path is looked up here. */
export function registerInterview(ctx: AppContext): void {
  const { projectById, workAdapter, send } = ctx
  // The planning interview: one resumed Claude session per interview. Only
  // the project id crosses IPC; the path is looked up here.
  ipcMain.handle('interview:start', async (_evt, a: { projectId: string; idea: string }) => {
    const project = projectById(a.projectId)
    if (!project) return null
    interviews ??= new InterviewManager(workAdapter(), {
      onActivity: (id, line) => {
        send('interview-activity', { id, line })
      }
    })
    return interviews.start({ projectId: project.id, projectPath: project.path, projectName: project.name, idea: String(a.idea ?? '').slice(0, 20_000) })
  })
  ipcMain.handle('interview:answer', (_evt, a: { id: string; text: string }) => interviews?.answer(String(a.id), String(a.text ?? '')) ?? null)
  ipcMain.handle('interview:finish', (_evt, id: string) => interviews?.finish(String(id)) ?? null)
  ipcMain.handle('interview:settle', (_evt, a: { id: string; changes: unknown }) => interviews?.settleAssumptions(String(a?.id), parseChanges(a?.changes)) ?? null)
  ipcMain.handle('interview:edit', (_evt, a: { id: string; key: string; text: string }) => interviews?.edit(String(a.id), String(a.key), String(a.text ?? '')) ?? null)
  ipcMain.handle('interview:cancel', (_evt, id: string) => interviews?.cancel(String(id)) ?? null)
  ipcMain.handle('interview:preview', (_evt, id: string) => interviews?.preview(String(id)) ?? null)
  ipcMain.handle('interview:write', (_evt, a: { id: string; overwrite: boolean }) => interviews?.write(String(a.id), a.overwrite === true) ?? { ok: false, error: 'That interview is gone.' })
}
