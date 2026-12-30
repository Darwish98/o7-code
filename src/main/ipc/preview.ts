import { ipcMain, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { howToRun, onPreviewExit, onPreviewProgress, onPreviewSound, startPreview, stopPreview } from '../preview/preview'
import { workOutRecipe } from '../preview/runAgent'
import { recipeFile } from '../../shared/preview/runRecipe'
import { tasksForLines } from '../preview/xray'
import { cleanProbe, findSource, findSources } from '../preview/xrayFind'
import type { AppContext } from '../appContext'

/** The live preview: the project's own app, running here, with X-ray. Only the project id crosses IPC. */
export function registerPreview(ctx: AppContext): void {
  const { projectById, workAdapter, send } = ctx
  // The live preview: the project's own app, running here, with X-ray. Only the project id crosses IPC.
  ipcMain.handle('preview:start', async (_evt, projectId: string) => {
    const project = projectById(String(projectId))
    if (!project) return { ok: false, error: 'Unknown project.' }
    return startPreview(project.id, project.path, { loud: true })
  })
  ipcMain.handle('preview:stop', (_evt, projectId: string) => stopPreview(String(projectId)))
  // An app o7 Code cannot start by itself: an agent reads the project and writes .o7/run.json. The
  // window asks the person first, since it uses some of their Claude usage.
  ipcMain.handle('preview:workOut', async (_evt, a: { projectId: string; failure?: string }) => {
    const project = projectById(String(a.projectId))
    if (!project) return { ok: false, error: 'Unknown project.' }
    stopPreview(project.id, 0)
    const plan = howToRun(project.path)
    const adapter = workAdapter()
    return workOutRecipe({ adapter, projectPath: project.path, failure: String(a.failure ?? ''), tried: plan.kind === 'recipe' || plan.kind === 'electron' ? plan.recipe : undefined, signal: new AbortController().signal })
  })
  // The recipe as a file the person can change: written from what o7 Code worked out, when there is none yet.
  ipcMain.handle('preview:editRecipe', async (_evt, projectId: string) => {
    const project = projectById(String(projectId))
    if (!project) return { ok: false, error: 'Unknown project.' }
    const rel = recipeFile((r) => fs.existsSync(path.join(project.path, r)))
    const file = path.join(project.path, rel)
    if (!fs.existsSync(file)) {
      const plan = howToRun(project.path)
      const recipe = plan.kind === 'recipe' || plan.kind === 'electron' ? plan.recipe : { name: 'Custom', command: 'npm run dev', env: { PORT: '{port}' } }
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `${JSON.stringify(recipe, null, 2)}\n`)
    }
    const failed = await shell.openPath(file)
    return failed ? { ok: false, error: failed } : { ok: true, path: rel }
  })
  // A picture of the part the person picked, cut from the window: the agent that changes it gets to see it.
  ipcMain.handle('preview:shot', async (_evt, r: { x: number; y: number; width: number; height: number }) => {
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return null
    const [w, h] = ctx.mainWindow.getContentSize()
    const x = Math.max(0, Math.floor(Number(r?.x) || 0))
    const y = Math.max(0, Math.floor(Number(r?.y) || 0))
    const width = Math.min(w - x, Math.ceil(Number(r?.width) || 0))
    const height = Math.min(h - y, Math.ceil(Number(r?.height) || 0))
    if (width < 4 || height < 4) return null
    let img = await ctx.mainWindow.webContents.capturePage({ x, y, width, height })
    if (img.getSize().width > 900) img = img.resize({ width: 900 })
    return img.toDataURL()
  })
  // A running preview that stops by itself (the app crashed) says so, instead of leaving a dead frame.
  onPreviewExit((projectId, reason) => {
    send('preview-exit', { projectId, reason })
  })
  onPreviewSound((on) => send('app-audible', on))
  onPreviewProgress((projectId, line) => {
    send('preview-progress', { projectId, line })
  })
  // Which plan tasks wrote these lines of a file, as git's history says.
  ipcMain.handle('xray:lines', async (_evt, a: { projectId: string; file: string; lines: number[] }) => {
    const project = projectById(String(a.projectId))
    if (!project) return {}
    const lines = (Array.isArray(a.lines) ? a.lines : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 2000)
    // Landings from before task numbers were written are found by their branch, from this plan's run.
    const branches: Record<string, string[]> = {}
    const run = ctx.planRunner?.get(project.id)
    for (const t of run?.tasks ?? []) if (t.branch) branches[t.branch] = [t.id, ...run!.tasks.filter((x) => x.groupOf === t.key).map((x) => x.id)]
    return tasksForLines(project.path, String(a.file ?? ''), lines, branches)
  })
  // Where a part X-ray could not tag is written, from what the page knows about it.
  ipcMain.handle('xray:find', async (_evt, a: { projectId: string; probe: unknown }) => {
    const project = projectById(String(a.projectId))
    const probe = cleanProbe(a.probe)
    if (!project || !probe) return null
    return findSource(project.path, probe)
  })
  // The same for many parts at once: every part of a page, when X-ray turns on in an app it could not tag.
  ipcMain.handle('xray:findMany', async (_evt, a: { projectId: string; probes: unknown[] }) => {
    const project = projectById(String(a.projectId))
    const probes = (Array.isArray(a.probes) ? a.probes : []).slice(0, 500).map(cleanProbe)
    if (!project) return probes.map(() => null)
    const ok = probes.filter((p): p is NonNullable<typeof p> => p !== null)
    const found = await findSources(project.path, ok)
    let k = 0
    return probes.map((p) => (p ? found[k++] : null))
  })
}
