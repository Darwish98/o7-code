// What the agent gets in its folder before it starts: what the product is, its fonts and pictures, pictures of the real
// app running, and for a film the kit it is animated with. The project itself is only read.
import { BrowserWindow, session } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import FILM_KIT from '../../../agents/film-kit/film.js?raw'
import type { StudioAsk } from '../../shared/film/film'
import { realExec, type Exec } from '../plan/pr'
import { drawn } from './camera'
import { startPreview, stopPreview } from '../preview/preview'

const ASSET = /\.(woff2?|ttf|otf|svg|png|jpe?g|webp|gif)$/i
const NOT_OURS = /(^|\/)(node_modules|dist|build|out|vendor|coverage|tests?|__tests__|fixtures|screenshots)\//
const LIMIT = { files: 60, each: 2_000_000, all: 24_000_000 }

/** Copies the project's fonts and pictures, fonts first, each under a name that says where it came from. */
export async function copyAssets(project: string, to: string, exec: Exec = realExec): Promise<string[]> {
  const ls = await exec('git', ['ls-files', '-z'], project)
  if (ls.code !== 0) return []
  const font = (f: string): boolean => /\.(woff2?|ttf|otf)$/i.test(f)
  const files = ls.stdout
    .split('\0')
    .filter((f) => ASSET.test(f) && !NOT_OURS.test(f))
    .sort((a, b) => Number(font(b)) - Number(font(a)) || a.length - b.length)
  const names: string[] = []
  let all = 0
  for (const f of files) {
    if (names.length >= LIMIT.files) break
    try {
      const from = path.join(project, f)
      // A link could point anywhere on the computer.
      const st = fs.lstatSync(from)
      if (!st.isFile() || st.size > LIMIT.each || all + st.size > LIMIT.all) continue
      const name = f.replace(/^(src|public|app|assets|static)\//, '').replace(/[^\w.-]+/g, '_')
      if (names.includes(name)) continue
      fs.mkdirSync(to, { recursive: true })
      fs.copyFileSync(from, path.join(to, name))
      names.push(name)
      all += st.size
    } catch {
      // Gone since git listed it.
    }
  }
  return names
}

/** Exported for tests: what the product is, for the agent to read. */
export function briefFile(ask: StudioAsk, assets: readonly string[], shots: readonly string[]): string {
  const list = (items: readonly string[], none: string): string => (items.length ? items.map((i) => `- ${i}`).join('\n') : none)
  return [
    `# ${ask.name || 'The product'}`,
    ask.line || 'Its plan has no one-line description: work it out from the code.',
    `## What was shown to work\n${list(ask.goals, 'Nothing was checked goal by goal: show only what the code clearly does.')}`,
    `## Its link\n${ask.link || 'None yet: end on the name alone.'}`,
    `## Pictures of the real app (shots/)\n${list(shots, 'None: rebuild its look from the code.')}`,
    `## Its fonts and pictures (assets/)\n${list(assets, 'None in the project.')}`,
    ...(ask.note ? [`## What the person asked for\n${ask.note}`] : [])
  ].join('\n\n') + '\n'
}

/** Pictures of the app as it opens, wide and as on a phone. Empty when it cannot be started here: the work goes on without. */
async function picture(url: string, dir: string, signal: AbortSignal, desktop = false): Promise<string[]> {
  const names: string[] = []
  const win = new BrowserWindow({
    width: 1600, height: 1000, useContentSize: true, show: false, frame: false,
    webPreferences: { offscreen: { deviceScaleFactor: 1 }, session: session.fromPartition(`shot-${crypto.randomUUID()}`), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
  const wc = win.webContents
  wc.setFrameRate(30)
  wc.setAudioMuted(true)
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.session.setPermissionRequestHandler((_wc, _p, answer) => answer(false))
  const stop = (): void => void (!win.isDestroyed() && win.destroy())
  signal.addEventListener('abort', stop, { once: true })
  const late = setTimeout(stop, 45_000)
  try {
    await win.loadURL(url)
    for (const [name, w, h] of [['app-wide.jpg', 1600, 1000], ['app-phone.jpg', 430, 860]] as const) {
      // A desktop app has no phone size.
      if (desktop && w < 1000) continue
      win.setContentSize(w, h)
      // Time for its data and its opening animations.
      await new Promise((r) => setTimeout(r, names.length ? 1200 : 3000))
      const img = await Promise.race([drawn(wc, w, h), new Promise<null>((r) => setTimeout(() => r(null), 8000))])
      if (!img) continue
      fs.writeFileSync(path.join(dir, name), img.toJPEG(88))
      names.push(name)
    }
  } catch {
    // It did not open, or was stopped: what was taken so far is kept.
  } finally {
    clearTimeout(late)
    signal.removeEventListener('abort', stop)
    stop()
  }
  return names
}

/** The person's own picture of the app, put with the others. Its name, or '' when there is none. */
export function putShot(shot: string, shotsDir: string): string {
  const mine = /^data:image\/(\w+);base64,(.+)$/.exec(shot)
  if (!mine) return ''
  const name = `yours.${mine[1] === 'jpeg' ? 'jpg' : mine[1]}`
  fs.mkdirSync(shotsDir, { recursive: true })
  for (const old of fs.readdirSync(shotsDir)) if (old.startsWith('yours.')) fs.rmSync(path.join(shotsDir, old))
  fs.writeFileSync(path.join(shotsDir, name), Buffer.from(mine[2], 'base64'))
  return name
}

export async function gather(o: { ask: StudioAsk; project: { id: string; path: string }; dir: string; signal: AbortSignal; say: (line: string) => void }): Promise<void> {
  const { ask, project, dir } = o
  for (const old of ['index.html', 'assets', 'shots', 'stills']) fs.rmSync(path.join(dir, old), { recursive: true, force: true })
  const shotsDir = path.join(dir, 'shots')
  fs.mkdirSync(shotsDir, { recursive: true })
  if (ask.kind === 'film') fs.writeFileSync(path.join(dir, 'film.js'), FILM_KIT)
  o.say('Collecting its fonts and pictures')
  const assets = await copyAssets(project.path, path.join(dir, 'assets'))
  const shots: string[] = []
  const mine = putShot(ask.shot, shotsDir)
  if (mine) shots.push(mine)
  if (!o.signal.aborted) {
    o.say('Opening your app for a picture')
    // An id of its own, so a preview the person has open is never touched.
    const id = `${ask.kind}-${project.id}`
    const stop = (): void => stopPreview(id, 0)
    o.signal.addEventListener('abort', stop, { once: true })
    try {
      const app = await startPreview(id, project.path)
      if (app.ok && !o.signal.aborted) shots.push(...(await picture(app.url, shotsDir, o.signal, app.desktop)))
    } finally {
      o.signal.removeEventListener('abort', stop)
      stop()
    }
  }
  fs.writeFileSync(path.join(dir, 'brief.md'), briefFile(ask, assets, shots))
}
