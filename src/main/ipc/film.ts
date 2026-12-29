import { app, dialog, ipcMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { isKind, readAsk, type Kind } from '../../shared/film/film'
import { CRAFTS } from '../film/crafts'
import { Studio } from '../film/studio'
import type { AppContext } from '../appContext'

/** The demo video and the picture in Launch. The window asks the person before `studio:make`, since it uses some of their usage. */
export function registerFilm(ctx: AppContext): void {
  const open = (kind: Kind): Studio => new Studio(CRAFTS[kind], { root: path.join(ctx.userDataDir(), CRAFTS[kind].folder), adapter: () => ctx.workAdapter(), send: (s) => ctx.send('studio-state', s) })
  const studios: Record<Kind, Studio> = { film: open('film'), picture: open('picture') }
  app.on('before-quit', () => Object.values(studios).forEach((s) => s.stopAll()))
  /** The studio asked for, for a project Agent Ship knows. */
  const of = (kind: unknown, projectId: unknown): Studio | null => (isKind(kind) && typeof projectId === 'string' && ctx.projectById(projectId) ? studios[kind] : null)

  ipcMain.handle('studio:state', (_evt, kind: unknown, projectId: string) => of(kind, projectId)?.state(projectId) ?? null)
  ipcMain.handle('studio:make', (_evt, raw: unknown) => {
    const ask = readAsk(raw)
    const project = ctx.projectById(ask.projectId)
    if (!project) return false
    void studios[ask.kind].make(ask, { id: project.id, path: project.path })
    return true
  })
  ipcMain.handle('studio:stop', (_evt, kind: unknown, projectId: string) => of(kind, projectId)?.stop(projectId))
  ipcMain.handle('studio:undo', (_evt, kind: unknown, projectId: string) => of(kind, projectId)?.undo(projectId) ?? false)
  /** The file itself, for the window to show. */
  ipcMain.handle('studio:bytes', async (_evt, kind: unknown, projectId: string) => {
    const file = of(kind, projectId)?.file(projectId)
    return file ? fs.promises.readFile(file).catch(() => null) : null
  })
  ipcMain.handle('studio:save', async (_evt, kind: unknown, a: { projectId: string; name: string }) => {
    const studio = of(kind, a?.projectId)
    if (!ctx.mainWindow || !studio || !isKind(kind)) return ''
    const { save } = CRAFTS[kind]
    const name = String(a.name ?? '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'my-app'
    const r = await dialog.showSaveDialog(ctx.mainWindow, { defaultPath: path.join(app.getPath(save.folder), `${name}${save.ending}`), filters: [save.type] })
    if (r.canceled || !r.filePath) return ''
    await fs.promises.copyFile(studio.file(a.projectId), r.filePath)
    return r.filePath
  })
}
