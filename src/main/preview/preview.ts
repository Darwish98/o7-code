// The live preview: the project's own app, running on this machine, shown next to its plan.
//
// A Vite app runs on its own dev server with one extra plugin, X-ray, that tags each element with where it
// is written and adds a small overlay script. Nothing is written to the project's files: the config that
// adds the plugin lives in node_modules/.agentship-xray, which git ignores, and it loads the project's own
// config first, so the app runs exactly as `npm run dev` would run it.
//
// Any other app runs the way its recipe says (worked out from its files, or written in .o7/run.json),
// behind a small proxy that adds the same overlay to its pages. Any part of it can be picked and changed;
// only Vite apps say which line, and so which task, made each part.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { killTree } from '../engine/adapter'
import { stopDescendants, stopStrays, treeEnv } from '../engine/strays'
import { hookFile } from './electronHook'
import { openStage, type Stage } from './stage'
import { serveStatic, startProxy, type Running } from './xrayProxy'
import { addressIn, detectRecipe, electronRecipe, pageServer, parseRecipe, picksPort, recipeFile, withPort, type ProjectFiles, type RunRecipe } from '../../shared/preview/runRecipe'
import { babylonAdapter, engineHook, phaserAdapter, pixiAdapter, playcanvasAdapter, tagJsx, tagThree, threeAdapter, xrayEngines, xrayOverlay, xraySystems } from '../../shared/preview/xrayTag'
import { TIME } from '../../../config/limits'

const START_TIMEOUT_MS = TIME.appStartMs
/** Servers that compile a lot before they answer (Next, Rails, .NET) get longer. */
const RECIPE_TIMEOUT_MS = TIME.appStartSlowMs

/** The config that runs the project's own Vite config with X-ray added. Exported for its test. */
export function xrayConfig(): string {
  const src = (f: { toString(): string }): string => JSON.stringify(`(${f.toString()})`)
  return [
    "import fs from 'node:fs'",
    "import path from 'node:path'",
    "import { loadConfigFromFile, mergeConfig } from 'vite'",
    'const root = process.cwd()',
    // What the app is made with decides which parts of X-ray it gets: each engine needs its own classes.
    "const pkg = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) } catch { return {} } })()",
    'const deps = { ...pkg.dependencies, ...pkg.devDependencies }',
    "const three = 'three' in deps",
    // three.js ships two builds; X-ray takes its classes from the one the app uses, so only one copy loads.
    "const sources = (() => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name.startsWith('.') || out.length >= 400) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\\.[cm]?[jt]sx?$/.test(e.name)) out.push(p) } }; try { walk(path.join(root, 'src')) } catch {} return out })()",
    "const threeBuild = three && sources.some((f) => { try { return /['\"]three\\/webgpu['\"]/.test(fs.readFileSync(f, 'utf8')) } catch { return false } }) ? 'three/webgpu' : 'three'",
    "const fiber = '@react-three/fiber' in deps",
    "const babylon = '@babylonjs/core' in deps ? '@babylonjs/core' : 'babylonjs' in deps ? 'babylonjs' : ''",
    "const pixi = 'pixi.js' in deps",
    "const phaser = 'phaser' in deps",
    "const playcanvas = 'playcanvas' in deps",
    'const scenes = three || babylon || pixi || phaser || playcanvas',
    `const tagJsx = ${tagJsx.toString()}`,
    `const tagThree = ${tagThree.toString()}`,
    `const overlay = '(' + ${src(xrayOverlay)} + ')();\\n(' + ${src(xraySystems)} + ')()'`,
    `const hook = '(' + ${src(engineHook)} + ')()'`,
    // One module for the engines the app uses, with each engine's own classes imported from the app's copy.
    'const engines = [',
    "  three ? `import { Raycaster, Vector2, Vector3, Box3, WebGLRenderTarget, MeshBasicMaterial, ShaderMaterial, Color } from '${threeBuild}'` : '',",
    "  babylon ? `import { EngineStore, Vector3 as BVector3, Matrix as BMatrix } from '${babylon}'` : '',",
    "  playcanvas ? \"import { AppBase as PCApp, Ray as PCRay, Vec3 as PCVec3 } from 'playcanvas'\" : '',",
    `  '(' + ${src(xrayEngines)} + ')([' + [`,
    `    three ? '(' + ${src(threeAdapter)} + ')({ Raycaster, Vector2, Vector3, Box3, WebGLRenderTarget, MeshBasicMaterial, ShaderMaterial, Color })' : '',`,
    `    babylon ? '(' + ${src(babylonAdapter)} + ')({ EngineStore, Vector3: BVector3, Matrix: BMatrix })' : '',`,
    `    pixi ? '(' + ${src(pixiAdapter)} + ')()' : '',`,
    `    phaser ? '(' + ${src(phaserAdapter)} + ')()' : '',`,
    `    playcanvas ? '(' + ${src(playcanvasAdapter)} + ')({ AppBase: PCApp, Ray: PCRay, Vec3: PCVec3 })' : ''`,
    "  ].filter(Boolean).join(', ') + '])'",
    "].filter(Boolean).join('\\n')",
    'const xray = {',
    "  name: 'agentship-xray',",
    "  enforce: 'pre',",
    "  apply: 'serve',",
    // Lets the overlay sample which of the app's functions run, to find what runs every frame.
    "  configureServer(server) { server.middlewares.use((req, res, next) => { res.setHeader('Document-Policy', 'js-profiling'); next() }) },",
    '  transform(code, id) {',
    "    const file = id.split('?')[0]",
    "    if (!/\\.[cm]?[jt]sx?$/.test(file) || file.includes('/node_modules/') || file.startsWith('\\0')) return null",
    "    const rel = path.relative(root, file).split(path.sep).join('/')",
    "    if (rel.startsWith('..')) return null",
    "    let out = scenes ? tagThree(code, rel) : code",
    "    if (/\\.[jt]sx$/.test(file)) out = tagJsx(out, rel, fiber)",
    '    return out === code ? null : { code: out, map: null }',
    '  },',
    "  resolveId: (id) => (id === '/@agentship-xray' ? '\\0agentship-xray' : id === '/@agentship-xray-engines' ? '\\0agentship-xray-engines' : null),",
    "  load: (id) => (id === '\\0agentship-xray' ? overlay : id === '\\0agentship-xray-engines' ? engines : null),",
    '  transformIndexHtml: () => [',
    // The hook runs before the app, so it hears about every scene and app the engine makes.
    "    ...(scenes ? [{ tag: 'script', children: hook, injectTo: 'head-prepend' }] : []),",
    "    { tag: 'script', attrs: { type: 'module', src: '/@agentship-xray' }, injectTo: 'body' },",
    "    ...(scenes ? [{ tag: 'script', attrs: { type: 'module', src: '/@agentship-xray-engines' }, injectTo: 'body' }] : [])",
    '  ]',
    '}',
    "const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, undefined, root)",
    'export default mergeConfig(loaded?.config ?? {}, { plugins: [xray] })',
    ''
  ].join('\n')
}

/** The project's files, as the recipe detector reads them. */
export function projectFiles(root: string): ProjectFiles {
  const at = (rel: string): string => path.join(root, rel)
  return {
    has: (rel) => fs.existsSync(at(rel)),
    read: (rel) => {
      try {
        const file = at(rel)
        return fs.statSync(file).size < 512_000 ? fs.readFileSync(file, 'utf8') : null
      } catch {
        return null
      }
    },
    list: (rel) => {
      try {
        return fs.readdirSync(at(rel))
      } catch {
        return []
      }
    }
  }
}

type Pkg = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }

/** How a project's app is started: Vite's own server, a recipe, or why neither can be used yet. */
export type RunPlan =
  | { kind: 'vite' }
  | { kind: 'recipe'; recipe: RunRecipe; own: boolean }
  /** An app with windows of its own: run for real, its window shown (stage.ts). */
  | { kind: 'electron'; recipe: RunRecipe }
  | { kind: 'blocked'; error: string; fix?: 'recipe' }

export function howToRun(projectPath: string): RunPlan {
  const files = projectFiles(projectPath)
  let pkg: Pkg | null = null
  try {
    pkg = JSON.parse(files.read('package.json') ?? 'null') as Pkg | null
  } catch {
    pkg = null
  }
  const ownText = files.read(recipeFile(files.has))
  const own = ownText === null ? null : parseRecipe(ownText)
  if (own && 'error' in own) return { kind: 'blocked', error: own.error, fix: 'recipe' }
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies }
  const installed = files.has('node_modules')
  const notInstalled = "Its packages are not installed yet: run npm install in the project, or let the plan's first task land."
  const desktop = electronRecipe(files, own)
  if (desktop) return installed ? { kind: 'electron', recipe: desktop } : { kind: 'blocked', error: notInstalled }
  // Vite in a Laravel, Rails or Django project only builds its assets: the framework's own server is the app.
  if (!own && 'vite' in deps && !pageServer(files, process.platform === 'win32')) return files.has('node_modules/vite/bin/vite.js') ? { kind: 'vite' } : { kind: 'blocked', error: notInstalled }
  const recipe = own ?? detectRecipe(files, process.platform === 'win32')
  if (!recipe) return { kind: 'blocked', error: "o7 Code doesn't know how to start this app yet.", fix: 'recipe' }
  if (!own && Object.keys(deps).length && !installed && /^(npx|npm|pnpm|yarn|bun)\b/.test(recipe.command)) return { kind: 'blocked', error: notInstalled }
  return { kind: 'recipe', recipe, own: Boolean(own) }
}

/** Why a project cannot be previewed yet, or null when it can. */
export function previewBlocker(projectPath: string): string | null {
  const p = howToRun(projectPath)
  return p.kind === 'blocked' ? p.error : null
}

/** What X-ray adds to a page that is not served by Vite: the overlay, and the every-frame sampler. */
export const overlayScript = (): string => `(${xrayOverlay.toString()})();\n(${xraySystems.toString()})()`

/** `via`: what the app is made with, as a person says it. `fix`: the start-up recipe is what needs fixing. */
export type Started = { ok: true; url: string; via: string; /** A desktop app: what is shown is its window. */ desktop?: boolean; /** Where an agent's browser tools reach the desktop app itself. */ drive?: string } | { ok: false; error: string; fix?: 'recipe' }

/**
 * One entry per project from the moment its server is asked for, so a second ask while it starts gets the
 * same server, and a stop while it starts stops it too. A stop waits a moment before it kills: closing and
 * reopening the pane (or React mounting it twice in development) keeps the same running app.
 */
interface Preview {
  child: ChildProcess | null
  /** The proxy in front of an app that is not Vite's, and the file server of a site with no server. */
  proxy?: Running
  files?: Running
  /** Where an Electron app's window is shown. */
  stage?: Stage
  /** A person is there to hear it. */
  loud?: boolean
  /** An agent uses it and nobody is at the screen: a desktop app is given to its tools, and asks nothing there. */
  alone?: boolean
  url: string
  ready: Promise<Started>
  stopTimer?: NodeJS.Timeout
  stopped: boolean
  /** Resolves `ready` early, when the preview is stopped before it is up. */
  cancel?: (r: Started) => void
}
const previews = new Map<string, Preview>()
/** Ports handed to a server that may not be listening yet: never handed out twice. */
const reserved = new Set<number>()
const STOP_GRACE_MS = 1500
const ANSI = /\x1b\[[0-9;]*m/g

// Every app server Try it starts is noted in a small file until it stops. If o7 Code is killed or crashes,
// nothing stops them, so the next launch stops whatever is still noted (only the processes started then: an
// id the system has since given to something else is left alone).
let ledger = ''
type Kept = { pid: number; since: number }
const readKept = (): Kept[] => {
  try {
    const v = JSON.parse(fs.readFileSync(ledger, 'utf8')) as Kept[]
    return Array.isArray(v) ? v.filter((k) => Number.isInteger(k.pid) && Number.isFinite(k.since)) : []
  } catch {
    return []
  }
}
const writeKept = (list: Kept[]): void => {
  if (!ledger) return
  try {
    fs.mkdirSync(path.dirname(ledger), { recursive: true })
    fs.writeFileSync(ledger, JSON.stringify(list))
  } catch {
    // Only a safety net.
  }
}
const note = (pid: number | undefined, since: number): void => {
  if (pid) writeKept([...readKept().filter((k) => k.pid !== pid), { pid, since }])
}
const unnote = (pid: number | undefined): void => {
  if (pid) writeKept(readKept().filter((k) => k.pid !== pid))
}

/** Stops the app servers an earlier run of o7 Code started and never stopped. Call once at launch. */
export async function stopLeftoverPreviews(file: string): Promise<number> {
  ledger = file
  const left = readKept()
  writeKept([])
  let stopped = 0
  for (const k of left) stopped += await stopDescendants(k.pid, k.since, true)
  return stopped
}

let exited: ((projectId: string, reason: string) => void) | null = null
/** Told when a running preview stops by itself (the app crashed, its server died). */
export function onPreviewExit(cb: (projectId: string, reason: string) => void): void {
  exited = cb
}

let progressed: ((projectId: string, line: string) => void) | null = null
/** Told what an app that is still starting says it is doing ("Compiling leptos v0.7.2"), so a long first build is seen as one. */
export function onPreviewProgress(cb: (projectId: string, line: string) => void): void {
  progressed = cb
}

/** The last line worth showing of what a server printed: colour codes, timestamps and log levels left out. Exported for its test. */
export function progressLine(said: string): string {
  const lines = said
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .split(/\r?\n|\r/)
    .map((l) => l.replace(/^\s*\d{4}-\d{2}-\d{2}T[\d:.]+Z?\s+/, '').replace(/^(INFO|WARN|DEBUG|TRACE)\s+/, '').trim())
    .filter((l) => l && !/^[-=─━\s]+$/.test(l))
  const last = lines.at(-1) ?? ''
  return last.length > 90 ? `${last.slice(0, 89)}…` : last
}

/** The line of a server's output that says what went wrong, not the stack trace under it. */
export function failureOf(output: string): string {
  const lines = output
    .replace(ANSI, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^at /.test(l))
  // The error itself first ("Error: listen EADDRINUSE ..."), then any line that sounds like trouble.
  // Whole words only: a package called serde_path_to_error is not an error.
  const reason = lines.find((l) => /^\w*Error\b|^error(\[\w+\])?:|EADDRINUSE|already in use/.test(l)) ?? lines.find((l) => /\b(error|cannot|failed|not found|denied|unexpected)\b/i.test(l))
  return (reason ?? lines.slice(-2).join(' ')).slice(0, 300)
}

/** Whether a program answers on this port. Windows lets a second one listen where the first holds every address. */
const taken = async (port: number): Promise<boolean> => {
  const at = (host: string): Promise<boolean> =>
    new Promise((resolve) => {
      const s = net.connect({ port, host })
      const done = (yes: boolean): void => {
        s.destroy()
        resolve(yes)
      }
      s.once('connect', () => done(true))
      s.once('error', () => done(false))
      s.setTimeout(500, () => done(false))
    })
  return (await Promise.all(['127.0.0.1', '::1'].map(at))).includes(true)
}

const freePort = async (first: number): Promise<number> => {
  for (let p = first; p < first + 200; p++) {
    if (reserved.has(p) || (await taken(p))) continue
    const free = await new Promise<boolean>((resolve) => {
      const s = net.createServer()
      s.once('error', () => resolve(false))
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)))
    })
    if (free) {
      reserved.add(p)
      return p
    }
  }
  throw new Error('No free port for the preview.')
}

/** Runs one server and waits until it says where it is, or fails. */
function launch(projectPath: string, config: string, port: number, entry: Preview): Promise<Started & { inUse?: boolean }> {
  const since = Date.now()
  const child = spawn('node', [path.join(projectPath, 'node_modules', 'vite', 'bin', 'vite.js'), '--config', config, '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--clearScreen', 'false'], {
    cwd: projectPath,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', BROWSER: 'none', ...treeEnv(since) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32'
  })
  entry.child = child
  note(child.pid, since)
  return new Promise((resolve) => {
    let said = ''
    let settled = false
    const done = (r: Started & { inUse?: boolean }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!r.ok) killTree(child.pid)
      resolve(r)
    }
    entry.cancel = done
    const timer = setTimeout(() => done({ ok: false, error: `The app did not start within a minute. ${failureOf(said)}`.trim() }), START_TIMEOUT_MS)
    const read = (b: Buffer): void => {
      said = (said + b.toString()).slice(-20_000)
      const url = /Local:\s+(http:\/\/[^\s]+)/.exec(said.replace(ANSI, ''))?.[1]
      if (url) done({ ok: true, url, via: 'Vite' })
    }
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    child.on('error', (err) => done({ ok: false, error: `Could not start the app: ${err.message}` }))
    child.on('exit', (code) => {
      reserved.delete(port)
      unnote(child.pid)
      const reason = failureOf(said)
      if (!settled) done({ ok: false, error: `The app stopped (exit ${code}). ${reason}`.trim(), inUse: /EADDRINUSE|already in use/i.test(said) })
      // It was running, and nobody asked it to stop: the app crashed or its server died.
      else if (!entry.stopped && entry.url) {
        entry.stopped = true
        for (const [id, e] of previews) if (e === entry) previews.delete(id), exited?.(id, `The app stopped (exit ${code}). ${reason}`.trim())
      }
    })
  })
}

/** The address on this machine where something answers on `port`, or null. Tries IPv4, then IPv6. */
function answering(port: number): Promise<string | null> {
  const one = (host: string): Promise<boolean> =>
    new Promise((resolve) => {
      const req = http.get({ host, port, path: '/', timeout: 1500 }, (res) => {
        res.resume()
        resolve(true)
      })
      req.on('timeout', () => req.destroy())
      req.on('error', () => resolve(false))
    })
  return one('127.0.0.1').then(async (v4) => (v4 ? `http://127.0.0.1:${port}` : (await one('::1')) ? `http://[::1]:${port}` : null))
}

// Windows gives a program the PATH as it was when the program started. A language installed after o7 Code
// opened (often because Try it just said it was missing) would not be found until a restart, so the PATH is read
// fresh from the system before an app is started, and anything the current one has that it lacks is kept.
let freshPath: { at: number; value: string } | null = null
export async function currentPath(): Promise<string | undefined> {
  if (process.platform !== 'win32') return undefined
  if (freshPath && Date.now() - freshPath.at < 15_000) return freshPath.value
  const read = await new Promise<string>((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"], { windowsHide: true, timeout: 8000 }, (err, out) => resolve(err ? '' : String(out).trim()))
  })
  if (!read) return undefined
  const now = Object.entries(process.env).find(([k]) => k.toLowerCase() === 'path')?.[1] ?? ''
  const seen = new Set<string>()
  const parts = [...now.split(';'), ...read.split(';')].filter((p) => {
    const key = p.trim().toLowerCase().replace(/\\+$/, '')
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
  freshPath = { at: Date.now(), value: parts.join(';') }
  return freshPath.value
}

/** The environment an app starts with: o7 Code's own, with today's PATH. */
async function appEnv(extra: Record<string, string>): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', BROWSER: 'none', ...extra }
  const p = await currentPath()
  if (p) {
    for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k]
    env.Path = p
  }
  return env
}

/** The output a server printed, followed for the address it says it is at. */
interface Watch {
  said: string
}

/**
 * Why an app could not start, said plainly, when its output shows one of the usual reasons: the program that
 * runs it is missing, or the project's own packages are not installed yet. Null when it is something else.
 * Exported for its test.
 */
export function startHint(command: string, said: string): string | null {
  const first = command.trim().split(/\s+/)[0] ?? ''
  const name = first.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat)$/i, '')
  const esc = first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (new RegExp(`'${esc}' is not recognized as an internal or external command|(^|\\s)${esc}: (command )?not found|spawn ${esc} ENOENT`, 'mi').test(said)) return `"${name}" is not installed, or not on the path. Install it, then Try again.`
  if (/bundler: command not found|Could not find gem|Run `bundle install`/i.test(said)) return 'Its gems are not installed yet: run bundle install in the project.'
  const py = /No module named '?([\w.]+)/.exec(said)
  if (py) return `Its Python packages are not installed (no ${py[1]}): install them, for example with pip install -r requirements.txt.`
  if (/vendor[\\/]autoload\.php|composer install/i.test(said)) return 'Its PHP packages are not installed yet: run composer install in the project.'
  const js = /Cannot find module '([^'.][^']*)'/.exec(said)
  if (js) return `Its packages are not installed yet (no ${js[1]}): run npm install in the project.`
  return null
}

let sounded: ((on: boolean) => void) | null = null
/** Told when a desktop app starts or stops making sound: it plays by itself, not through o7 Code's window. */
export function onPreviewSound(cb: (on: boolean) => void): void {
  sounded = cb
}

/** Mutes the desktop apps App shows, now and later. */
let mute = false
export function mutePreviews(on: boolean): void {
  mute = on
  for (const e of previews.values()) e.stage?.send({ t: 'mute', on: on || !e.loud })
}

/** What the person closed themselves: nothing went wrong. */
export const CLOSED = 'You closed the app.'

/**
 * Where tools reach the app: it takes a free port itself and writes it down with its data. (A port chosen for it
 * could be taken by another app in between, and the agent would then use that one.)
 */
async function driveOf(data: string): Promise<string | undefined> {
  for (let i = 0; i < 40; i++) {
    try {
      const port = Number(fs.readFileSync(path.join(data, 'DevToolsActivePort'), 'utf8').split('\n')[0])
      if (port) return `http://127.0.0.1:${port}`
    } catch {
      // Not written yet.
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  return undefined
}

/** How many times an agent's desktop app is opened in one look. */
const MOST_OPENS = 10

/** Runs an Electron app for real, its windows kept off the screen and shown on a page of o7 Code's. */
async function runElectron(projectPath: string, recipe: RunRecipe, entry: Preview): Promise<Started> {
  const stage = await openStage((on) => sounded?.(on))
  entry.stage = stage
  stage.send({ t: 'mute', on: mute || !entry.loud })
  const dir = path.join(projectPath, 'node_modules', '.agentship-xray')
  fs.mkdirSync(dir, { recursive: true })
  const hook = path.join(dir, 'agentship-electron.cjs')
  fs.writeFileSync(hook, hookFile(overlayScript()))
  const env = await appEnv(recipe.env ?? {})
  // o7 Code may itself have been started by electron-vite: its own page is not this app's.
  for (const k of Object.keys(env)) if (/^(ELECTRON_|NODE_ENV)/i.test(k)) delete env[k]
  env.AGENT_SHIP_STAGE = stage.key
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --require "${hook.replace(/\\/g, '/')}"`.trim()
  const data = entry.alone ? path.join(dir, 'data') : ''
  if (data) {
    fs.rmSync(data, { recursive: true, force: true })
    fs.mkdirSync(data, { recursive: true })
  }
  return new Promise((resolve) => {
    let said = ''
    let settled = false
    /** Where the agent's tools hold on to the app: the same after it is opened again. */
    let drive: string | undefined
    let opened = 0
    const done = (r: Started): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    entry.cancel = done
    const timer = setTimeout(() => done({ ok: false, error: `It opened no window within ${Math.round(RECIPE_TIMEOUT_MS / 60_000)} minutes. ${failureOf(said)}`.trim(), fix: 'recipe' }), RECIPE_TIMEOUT_MS)
    const read = (b: Buffer): void => {
      said = (said + b.toString()).slice(-20_000)
      const line = settled ? '' : progressLine(said)
      if (line) for (const [id, e] of previews) if (e === entry) progressed?.(id, line)
    }
    const open = (why = ''): void => {
      opened++
      const since = Date.now()
      const child = spawn(recipe.command, {
        cwd: recipe.cwd ? path.join(projectPath, recipe.cwd) : projectPath,
        shell: true,
        env: { ...env, ...(data ? { AGENT_SHIP_ALONE: JSON.stringify({ data, port: drive ? Number(new URL(drive).port) : 0, why }) } : {}), ...treeEnv(since) },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32'
      })
      entry.child = child
      note(child.pid, since)
      child.stdout?.on('data', read)
      child.stderr?.on('data', read)
      child.on('error', (err) => done({ ok: false, error: `Could not run "${recipe.command}": ${err.message}`, fix: 'recipe' }))
      child.on('exit', (code) => {
        unnote(child.pid)
        if (!settled) return done({ ok: false, error: code ? `${startHint(recipe.command, said) ?? `The app stopped (exit ${code}).`} ${failureOf(said)}`.trim() : 'It closed at once, without a window. If it is already open on this computer, close it there first.', fix: 'recipe' })
        if (entry.stopped) return
        // An agent closes it to see what is still there the next time: it opens again, on the same data. One that
        // stops as soon as it opens, or again and again, is left closed.
        if (drive && opened < MOST_OPENS && Date.now() - since > 2000) return open(code ? `The app stopped by itself (exit ${code}). ${failureOf(said)}`.trim() : 'The app was closed.')
        entry.stopped = true
        stage.close()
        for (const [id, e] of previews) if (e === entry) previews.delete(id), exited?.(id, code ? `The app stopped (exit ${code}). ${failureOf(said)}`.trim() : CLOSED)
      })
    }
    open()
    void stage.shown.then(async () => {
      if (settled) return
      entry.url = stage.url
      drive = data ? await driveOf(data) : undefined
      done({ ok: true, url: stage.url, via: 'Electron', desktop: true, ...(drive ? { drive } : {}) })
    })
  })
}

/** Starts an app by its recipe and waits until it answers. Gives the address of the app itself. */
async function runRecipe(projectPath: string, recipe: RunRecipe, entry: Preview): Promise<{ ok: true; target: string } | { ok: false; error: string; fix?: 'recipe' }> {
  if (recipe.static !== undefined) {
    const dir = path.join(projectPath, recipe.static)
    if (!fs.existsSync(dir)) return { ok: false, error: `The folder ${recipe.static} is not there.`, fix: 'recipe' }
    entry.files = await serveStatic(dir)
    return { ok: true, target: entry.files.url }
  }
  const own = picksPort(recipe)
  const port = own ? await freePort(5300) : recipe.port
  // An app already running where its recipe says (the person started it themselves) is shown as it is, and left running.
  if (!own && port) {
    const there = await answering(port)
    if (there) return { ok: true, target: there }
  }
  const run = withPort(recipe, port ?? 0)
  const cwd = recipe.cwd ? path.join(projectPath, recipe.cwd) : projectPath
  const env = await appEnv(run.env)
  const since = Date.now()
  const child = spawn(run.command, {
    cwd,
    shell: true,
    env: { ...env, ...treeEnv(since) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32'
  })
  entry.child = child
  note(child.pid, since)
  const watch: Watch = { said: '' }
  let exit: { code: number | null } | null = null
  let told = 0
  let toldLine = ''
  const read = (b: Buffer): void => {
    watch.said = (watch.said + b.toString()).slice(-20_000)
    // While it starts, what it is doing, at most twice a second.
    if (entry.url || Date.now() - told < 500) return
    const line = progressLine(watch.said)
    if (!line || line === toldLine) return
    told = Date.now()
    toldLine = line
    for (const [id, e] of previews) if (e === entry) progressed?.(id, line)
  }
  child.stdout?.on('data', read)
  child.stderr?.on('data', read)
  let spawnError = ''
  child.on('error', (err) => (spawnError = err.message))
  child.on('exit', (code) => {
    if (port) reserved.delete(port)
    unnote(child.pid)
    exit = { code }
    // It was running, and nobody asked it to stop: the app crashed or its server died.
    if (!entry.stopped && entry.url) {
      entry.stopped = true
      entry.proxy?.close()
      for (const [id, e] of previews) if (e === entry) previews.delete(id), exited?.(id, `The app stopped (exit ${code}). ${failureOf(watch.said)}`.trim())
    }
  })
  let cancelled = false
  entry.cancel = () => (cancelled = true)
  // A Rust app answers only once it has compiled, and the first build compiles every crate it uses.
  const limit = /^(trunk|cargo)/.test(run.command) ? TIME.appFirstBuildMs : RECIPE_TIMEOUT_MS
  for (const end = Date.now() + limit; Date.now() < end; ) {
    if (cancelled || entry.stopped) return { ok: false, error: 'Stopped.' }
    if (spawnError) return { ok: false, error: `Could not run "${run.command}": ${spawnError}`, fix: 'recipe' }
    // Where it listens: the port o7 Code gave it, or the one it says.
    const at = port ?? addressIn(watch.said)?.port
    const there = at ? await answering(at) : null
    if (there) return { ok: true, target: there }
    if (exit) {
      const code = (exit as { code: number | null }).code
      const reason = failureOf(watch.said)
      const hint = startHint(run.command, watch.said)
      return { ok: false, error: `${hint ?? `The app stopped (exit ${code}).`} ${reason}`.trim(), fix: 'recipe' }
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  killTree(child.pid)
  return { ok: false, error: `The app did not answer within ${Math.round(limit / 60_000)} minutes. ${failureOf(watch.said)}`.trim(), fix: 'recipe' }
}

/**
 * A folder by its long name. Windows can hand out a short one (C:UsersRUNNER~1...), and Vite refuses to serve a
 * file whose real path is not under the root it was given, so every file of such a project would be refused.
 */
const longPath = (p: string): string => {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return p
  }
}

/** `loud`: a person is there to hear it. A desktop app plays its sound itself, so one opened for a picture is muted. */
export function startPreview(projectId: string, given: string, { loud = false, alone = false } = {}): Promise<Started> {
  const projectPath = longPath(given)
  const known = previews.get(projectId)
  if (known && !known.stopped) {
    // Reopened before the stop went through: keep it.
    if (known.stopTimer) clearTimeout(known.stopTimer)
    known.stopTimer = undefined
    return known.ready
  }
  const entry: Preview = { loud, alone, child: null, url: '', stopped: false, ready: Promise.resolve({ ok: false, error: '' }) }
  previews.set(projectId, entry)
  entry.ready = (async (): Promise<Started> => {
    const plan = howToRun(projectPath)
    if (plan.kind === 'blocked') return { ok: false, error: plan.error, ...(plan.fix ? { fix: plan.fix } : {}) }
    if (plan.kind === 'electron') {
      const r = await runElectron(projectPath, plan.recipe, entry)
      if (!r.ok) stopEntry(entry)
      return r
    }
    if (plan.kind === 'recipe') {
      const r = await runRecipe(projectPath, plan.recipe, entry)
      if (!r.ok) {
        stopEntry(entry)
        return r
      }
      if (entry.stopped) return { ok: false, error: 'Stopped.' }
      entry.proxy = await startProxy({ target: r.target, script: overlayScript() })
      entry.url = entry.proxy.url
      return { ok: true, url: entry.proxy.url, via: plan.recipe.name }
    }
    const dir = path.join(projectPath, 'node_modules', '.agentship-xray')
    fs.mkdirSync(dir, { recursive: true })
    // A server left by an earlier run of o7 Code (a crash, a forced quit) would hold the port and the files.
    await stopStrays(dir)
    const config = path.join(dir, 'vite.config.mjs')
    fs.writeFileSync(config, xrayConfig())
    for (let attempt = 0; attempt < 3; attempt++) {
      if (entry.stopped) return { ok: false, error: 'Stopped.' }
      const port = await freePort(5280)
      const r = await launch(projectPath, config, port, entry)
      if (r.ok) {
        entry.url = r.url
        return { ok: true, url: r.url, via: 'Vite' }
      }
      reserved.delete(port)
      // Something else took the port between the check and the start: try the next one.
      if (!r.inUse) return { ok: false, error: r.error }
    }
    return { ok: false, error: 'No free port for the preview after three tries.' }
  })().then((r) => {
    if (!r.ok && previews.get(projectId) === entry) previews.delete(projectId)
    return r
  })
  return entry.ready
}

/** Stops a project's preview, after a moment in which reopening it keeps the same running app. */
export function stopPreview(projectId: string, graceMs = STOP_GRACE_MS): void {
  const entry = previews.get(projectId)
  if (!entry || entry.stopTimer) return
  const stop = (): void => {
    if (previews.get(projectId) === entry) previews.delete(projectId)
    stopEntry(entry)
  }
  if (graceMs <= 0) stop()
  else entry.stopTimer = setTimeout(stop, graceMs)
}

/** Stops everything one preview started: its server, its proxy, its file server. An app it found running is left alone. */
function stopEntry(entry: Preview): void {
  entry.stopped = true
  entry.cancel?.({ ok: false, error: 'Stopped.' })
  killTree(entry.child?.pid)
  entry.proxy?.close()
  entry.files?.close()
  entry.stage?.close()
}

export function stopAllPreviews(): void {
  for (const id of [...previews.keys()]) {
    const entry = previews.get(id)
    if (entry?.stopTimer) clearTimeout(entry.stopTimer)
    if (entry) entry.stopTimer = undefined
    stopPreview(id, 0)
  }
}
