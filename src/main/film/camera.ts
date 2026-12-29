// Films a page: a hidden window draws the page at each moment it is asked for, and a second one encodes the pictures.
// Or photographs it once, for the picture to share.
// The page is written by an agent, so its window is a closed room: no network, no files outside its own folder, no
// bridge to Agent Ship, nothing it can open.
import { BrowserWindow, session, type NativeImage, type WebContents } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FILM_SIZE, isEmptyFrame, lengthProblem, PICTURE_SIZE } from '../../shared/film/film'

const { width: W, height: H, fps: FPS } = FILM_SIZE
/** A page that takes longer than this to draw one moment is stuck. */
const DRAW_MS = 15_000

function within<T>(ms: number, work: Promise<T>, said: string): Promise<T> {
  let timer: NodeJS.Timeout
  return Promise.race([work, new Promise<never>((_r, reject) => (timer = setTimeout(() => reject(new Error(said)), ms)))]).finally(() => clearTimeout(timer))
}

/**
 * Pictures arrive when the window gets round to them, so one can be of the moment before. Each is told apart by a
 * number in black and white squares, on a strip just below the film: a picture counts only with its own number on it.
 */
const STRIP = 12
const CELL = 24
const BITS = 10
const stamp = (n: number): string =>
  `(() => { let s = document.getElementById('agentship-stamp'); if (!s) { s = document.createElement('canvas'); s.id = 'agentship-stamp'; s.width = ${BITS * CELL}; s.height = ${STRIP}; s.style.cssText = 'all:initial;position:fixed;left:0;top:${H}px;z-index:2147483647'; document.documentElement.append(s) } const g = s.getContext('2d'); for (let b = 0; b < ${BITS}; b++) { g.fillStyle = ${n} >> b & 1 ? '#000' : '#fff'; g.fillRect(b * ${CELL}, 0, ${CELL}, ${STRIP}) } })()`
function stampOn(picture: NativeImage): number {
  const { width } = picture.getSize()
  const px = picture.crop({ x: 0, y: H + STRIP / 2, width: BITS * CELL, height: 1 }).toBitmap()
  if (!width || px.length < BITS * CELL * 4) return -1
  let n = 0
  for (let b = 0; b < BITS; b++) if (px[(b * CELL + CELL / 2) * 4 + 1] < 128) n |= 1 << b
  return n
}

/** Whether a page in `dir` may load this address: its own files, and what it carries inside itself. */
export function mayLoad(url: string, dir: string): boolean {
  if (/^(data|blob):/i.test(url)) return true
  if (!/^file:/i.test(url)) return false
  try {
    const rel = path.relative(dir, fileURLToPath(url))
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  } catch {
    return false
  }
}

/**
 * The next whole picture a hidden window draws, `w` by `h` from its corner. A window can be a pixel or two larger
 * than asked (the screen's scaling rounds), and now and then hands over an empty picture: that one is waited out.
 */
export function drawn(wc: WebContents, w: number, h: number, right: (picture: NativeImage) => boolean = () => true): Promise<NativeImage> {
  return new Promise((resolve) => {
    const stop = (): void => {
      clearInterval(again)
      wc.off('paint', onPaint)
    }
    const onPaint = (_e: unknown, _dirty: unknown, picture: NativeImage): void => {
      const size = picture.getSize()
      if (size.width < w || size.height < h || !right(picture)) return
      stop()
      resolve(size.width === w && size.height === h ? picture : picture.crop({ x: 0, y: 0, width: w, height: h }))
    }
    const again = setInterval(() => (wc.isDestroyed() ? clearInterval(again) : wc.invalidate()), 250)
    wc.on('paint', onPaint)
    wc.invalidate()
  })
}

/**
 * A hidden window for a page an agent wrote, its own session in memory, so nothing it does is shared or kept.
 * `refused` is told of everything it asked for and may not have; `wrong` of every error it reports.
 */
function closedRoom(dir: string, size: { width: number; height: number; scale: number }, refused: (url: string) => void, wrong: (problem: string) => void): BrowserWindow {
  const room = session.fromPartition(`film-${crypto.randomUUID()}`)
  room.webRequest.onBeforeRequest((d, go) => {
    const ok = mayLoad(d.url, dir)
    if (!ok) refused(d.url.slice(0, 120))
    go({ cancel: !ok })
  })
  room.setPermissionRequestHandler((_wc, _p, answer) => answer(false))
  const win = new BrowserWindow({
    width: size.width, height: size.height, useContentSize: true, show: false, frame: false,
    webPreferences: { offscreen: { deviceScaleFactor: size.scale }, session: room, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
  // Once more, after it exists: a window is made no larger than the screen, and a film is larger than many.
  win.setContentSize(size.width, size.height)
  const wc = win.webContents
  wc.setFrameRate(60)
  wc.setAudioMuted(true)
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.on('console-message', (e) => {
    if (e.level === 'error') wrong(e.lineNumber ? `${e.message} (line ${e.lineNumber})` : e.message)
  })
  return win
}
const notHere = (url: string): string => `It asked for ${url}, which it cannot have: everything must be in its own folder.`

/** The page, open and ready to be filmed. */
export class Stage {
  /** What the page itself reported going wrong. */
  readonly problems: string[] = []
  length = 0
  private count = 0

  private constructor(private readonly win: BrowserWindow) {}

  static async open(dir: string, page = 'index.html'): Promise<Stage> {
    const blocked = new Set<string>()
    const early: string[] = []
    let hear = (p: string): unknown => early.push(p)
    // A strip taller than the film, for the number each picture carries.
    const win = closedRoom(dir, { width: W, height: H + STRIP, scale: 1 }, (url) => blocked.add(url), (p) => hear(p))
    const stage = new Stage(win)
    hear = (p) => stage.say(p)
    early.forEach(hear)
    const wc = win.webContents
    try {
      await within(DRAW_MS, win.loadFile(path.join(dir, page)), 'The page did not finish loading.')
      const found = (await within(DRAW_MS, wc.executeJavaScript('document.fonts.ready.then(() => ({ length: window.DURATION, draws: typeof window.render === "function" }))'), 'The page did not finish loading.')) as { length: unknown; draws: boolean }
      if (!found.draws) stage.say('window.render is not a function: it must draw the page at the second it is given.')
      const wrong = lengthProblem(found.length)
      if (wrong) stage.say(wrong)
      else stage.length = found.length as number
      if (!found.draws) stage.length = 0
    } catch (e) {
      stage.say((e as Error).message)
    }
    for (const url of blocked) stage.say(notHere(url))
    return stage
  }

  private say(problem: string): void {
    const p = problem.replace(/\s+/g, ' ').slice(0, 300)
    if (this.problems.length < 12 && !this.problems.includes(p)) this.problems.push(p)
  }

  /** The page as it is at second `t`. */
  async at(t: number): Promise<NativeImage> {
    const wc = this.win.webContents
    const n = (this.count = (this.count % (2 ** BITS - 2)) + 1)
    try {
      // What went wrong comes back as words: an error thrown across to here loses them.
      const wrong = (await within(DRAW_MS, wc.executeJavaScript(`(() => { try { window.render(${t}) } catch (e) { return String((e && e.message) || e) } ${stamp(n)}; return '' })()`), 'it did not finish')) as string
      if (wrong) throw new Error(wrong)
    } catch (e) {
      const said = `render(${t}) failed: ${(e as Error).message}`
      this.say(said)
      throw new Error(said, { cause: e })
    }
    // The window's own picture, pixel for pixel. (capturePage stretches it by the screen's scaling, 125% on many.)
    return within(DRAW_MS, drawn(wc, W, H, (p) => stampOn(p) === n), 'The page could not be drawn.')
  }

  /**
   * Pictures of these moments, saved for the agent to look at. A moment of one flat colour is only pointed out, since
   * a film may pass through one; a film that is mostly that is broken.
   */
  async stills(times: readonly number[], dir: string): Promise<{ file: string; flat: boolean }[]> {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    const files: { file: string; flat: boolean }[] = []
    for (const t of times) {
      try {
        const img = await this.at(t)
        const file = path.join(dir, `at-${String(t).replace('.', '_')}s.jpg`)
        fs.writeFileSync(file, img.resize({ width: 1280 }).toJPEG(82))
        files.push({ file, flat: isEmptyFrame(img.resize({ width: 96, height: 54 }).toBitmap()) })
      } catch {
        // Said already; the other moments may still draw.
      }
      if (this.win.isDestroyed()) break
    }
    const flat = files.filter((f) => f.flat).length
    if (flat > files.length * 0.4) this.say(`${flat} of ${files.length} pictures are one flat colour: most of the film shows nothing.`)
    return files
  }

  close(): void {
    if (!this.win.isDestroyed()) this.win.destroy()
  }
}

/** Films a page from its first frame to its last into one MP4 file. */
export async function film(stage: Stage, file: string, o: { signal: AbortSignal; onFrame: (done: number, img: NativeImage) => void }): Promise<void> {
  const total = Math.round(stage.length * FPS)
  const blank = path.join(path.dirname(file), 'encoder.html')
  fs.writeFileSync(blank, '<!doctype html><title>encoder</title>')
  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, '../preload/film.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
  const wc = win.webContents
  let encoded = 0
  let wake: () => void = () => undefined
  let failed: Error | null = null
  let ready = false
  let result: Uint8Array | null = null
  const stir = (f: () => void): void => {
    f()
    wake()
  }
  wc.ipc.on('film:ready', () => stir(() => (ready = true)))
  wc.ipc.on('film:encoded', (_e, n: number) => stir(() => (encoded = n)))
  wc.ipc.on('film:failed', (_e, m: string) => stir(() => (failed = new Error(`The video could not be encoded: ${m}`))))
  wc.ipc.on('film:done', (_e, bytes: Uint8Array) => stir(() => (result = bytes)))
  wc.on('render-process-gone', () => stir(() => (failed = new Error('The encoder stopped by itself.'))))
  const stop = (): void => stir(() => (failed = new Error('Stopped.')))
  o.signal.addEventListener('abort', stop, { once: true })
  const until = async (ok: () => boolean): Promise<void> => {
    while (!ok()) {
      if (failed) throw failed
      await within(60_000, new Promise<void>((r) => (wake = r)), 'The encoder does not answer.')
    }
    if (failed) throw failed
  }
  try {
    if (o.signal.aborted) throw new Error('Stopped.')
    await win.loadFile(blank)
    wc.send('film:start', { width: W, height: H, fps: FPS, bitrate: 12_000_000 })
    await until(() => ready)
    for (let i = 0; i < total; i++) {
      if (failed) throw failed
      const img = await stage.at(i / FPS)
      // A few frames ahead of the encoder at most: each is 8 MB.
      if (i - encoded > 6) await until(() => i - encoded <= 6)
      wc.send('film:frame', i, img.toBitmap())
      o.onFrame((i + 1) / total, img)
    }
    wc.send('film:end')
    await until(() => result !== null)
    // Whole, or not there: a half-written video never replaces a good one.
    fs.writeFileSync(`${file}.part`, result!)
    fs.renameSync(`${file}.part`, file)
  } finally {
    o.signal.removeEventListener('abort', stop)
    if (!win.isDestroyed()) win.destroy()
    fs.rmSync(blank, { force: true })
  }
}

/**
 * One photograph of a page, at twice its size, and what is wrong with it. `shots` are the real pictures of the app it
 * was given: when there are any, one must be in it.
 */
export async function photograph(dir: string, shots: readonly string[]): Promise<{ picture: NativeImage | null; problems: string[] }> {
  const { width, height } = PICTURE_SIZE
  const problems = new Set<string>()
  const say = (p: string): void => void (problems.size < 12 && problems.add(p.replace(/\s+/g, ' ').slice(0, 300)))
  const win = closedRoom(dir, { width, height, scale: 2 }, (url) => say(notHere(url)), say)
  const wc = win.webContents
  try {
    await within(DRAW_MS, win.loadFile(path.join(dir, 'index.html')), 'The page did not finish loading.')
    const found = (await within(
      DRAW_MS,
      wc.executeJavaScript(`(async () => {
        await document.fonts.ready
        const images = [...document.images]
        await Promise.all(images.map((i) => i.decode().catch(() => undefined)))
        const root = document.documentElement, body = document.body
        return {
          wide: Math.max(root.scrollWidth, body.scrollWidth), tall: Math.max(root.scrollHeight, body.scrollHeight),
          broken: images.filter((i) => !i.naturalWidth).map((i) => i.getAttribute('src') || 'an image with no src'),
          uses: images.filter((i) => i.naturalWidth && i.getBoundingClientRect().width >= 200).map((i) => decodeURI(i.src))
        }
      })()`),
      'The page did not finish loading.'
    )) as { wide: number; tall: number; broken: string[]; uses: string[] }
    if (found.wide > width + 1 || found.tall > height + 1) say(`The page is ${found.wide} by ${found.tall}: it must be exactly ${width} by ${height}, with nothing spilling over.`)
    for (const b of found.broken) say(`The image ${b} is not there.`)
    if (shots.length && !found.uses.some((u) => shots.some((s) => u.endsWith(`/shots/${s}`)))) say(`It shows no real picture of the app: use one from shots/ as an <img>, at least 200 px wide (${shots.join(', ')}).`)
    // A moment for what the page sets in motion once everything has loaded.
    await new Promise((r) => setTimeout(r, 300))
    const picture = await within(DRAW_MS, drawn(wc, width * 2, height * 2), 'The page could not be drawn.')
    if (isEmptyFrame(picture.resize({ width: 96, height: 50 }).toBitmap())) say('The picture is one flat colour: nothing is drawn.')
    return { picture, problems: [...problems] }
  } catch (e) {
    say((e as Error).message)
    return { picture: null, problems: [...problems] }
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
}
