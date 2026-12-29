// Gives every scratch copy the dependencies its OWN package.json declares.
//
// Each stage of a run (the builder's worktree, the merge's scratch copy) is a
// fresh checkout, and a checkout has no node_modules. The engine used to link
// the project's own node_modules in, which only works if the person already ran
// `npm install` there, and which cannot follow a branch that adds a dependency:
// a package the builder added was never installed anywhere a later stage could
// see, so "Cannot find package 'three'" appeared at Land, far from its cause.
//
// Now the manifest decides. If the copy's node_modules already covers what
// package.json declares, nothing happens. Otherwise the dependencies are
// installed once per distinct manifest (+ lockfile) into a cache, and the copy's
// own node_modules links to the packages there (nodeModules.ts). Every stage sees
// what its own manifest asks for, and nothing an agent does to its node_modules
// reaches another copy. An install is never repaired or deleted in place: a new one
// is made beside it, so a folder still in use cannot fail anybody's test.
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { killTree } from './adapter'
import { projectEnv } from './env'
import { linkPackages } from './nodeModules'
import { TIME } from '../../../config/limits'

export type InstallResult = { ok: true } | { ok: false; output: string }
/** Installs the manifest in `dir` (which holds a copy of package.json and the lockfile). A test seam. */
export type Installer = (dir: string, signal: AbortSignal) => Promise<InstallResult>

export type SyncResult =
  | { ok: true; action: 'none' | 'linked-project' | 'cached' | 'installed' }
  /** `environment`: this computer's or the network's doing (a locked file, no connection), not the project's: no agent can fix it. */
  | { ok: false; reason: string; environment?: boolean }

interface Manifest {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  overrides?: unknown
  workspaces?: unknown
}

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock']
const INSTALL_TIMEOUT_MS = TIME.installMs

function readManifest(cwd: string): Manifest | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')) as Manifest
    return m && typeof m === 'object' ? m : null
  } catch {
    return null
  }
}

/** What the manifest says must be importable: dependencies and devDependencies. */
export function declaredPackages(m: Manifest | null): string[] {
  if (!m) return []
  return [...Object.keys(m.dependencies ?? {}), ...Object.keys(m.devDependencies ?? {})]
}

/** Every declared package is present in `nm`. */
function covers(nm: string, packages: string[]): boolean {
  try {
    return packages.every((p) => fs.existsSync(path.join(nm, p, 'package.json')))
  } catch {
    return false
  }
}

/** One key per distinct set of dependencies: the same manifest installs once, however many copies need it. */
export function manifestKey(cwd: string, m: Manifest): string {
  const h = crypto.createHash('sha1')
  h.update(JSON.stringify([m.dependencies ?? {}, m.devDependencies ?? {}, m.optionalDependencies ?? {}, m.overrides ?? null]))
  for (const f of LOCKFILES) {
    try {
      h.update(fs.readFileSync(path.join(cwd, f)))
    } catch {
      /* no lockfile of this name */
    }
  }
  return h.digest('hex').slice(0, 16)
}

/** The declared packages in `nm` are the versions `cwd`'s lockfile says. True where there is no lockfile to say. */
export function matchesLock(nm: string, cwd: string, packages: readonly string[]): boolean {
  let lock: { packages?: Record<string, { version?: string; link?: boolean }> }
  try {
    lock = JSON.parse(fs.readFileSync(path.join(cwd, 'package-lock.json'), 'utf8')) as typeof lock
  } catch {
    return true
  }
  return packages.every((p) => {
    const want = lock.packages?.[`node_modules/${p}`]
    if (!want?.version || want.link) return true
    try {
      return (JSON.parse(fs.readFileSync(path.join(nm, p, 'package.json'), 'utf8')) as { version?: string }).version === want.version
    } catch {
      return false
    }
  })
}

/** The install command for the package manager whose lockfile is there: pnpm and yarn projects are installed with pnpm and yarn, as their lockfile expects. */
export function installCommand(dir: string): string {
  const has = (f: string): boolean => fs.existsSync(path.join(dir, f))
  // devDependencies are asked for explicitly: a user's npmrc or a stray NODE_ENV=production would
  // otherwise leave them out, and the project's own build and tests need them.
  if (has('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile --prod=false'
  if (has('yarn.lock')) return 'yarn install --frozen-lockfile --production=false'
  if (has('package-lock.json') || has('npm-shrinkwrap.json')) return 'npm ci --include=dev --no-audit --no-fund --loglevel=error'
  return 'npm install --include=dev --no-audit --no-fund --loglevel=error'
}

/**
 * npm itself crashed, not the project: an internal error from its dependency resolver. Seen with an old global npm
 * (9.8) on a Vite 8 and Vitest 5 tree ("Cannot read properties of null (reading 'edgesOut')"), where npm 11 installs
 * the same manifest cleanly.
 */
export function npmCrashed(output: string): boolean {
  return /Cannot read propert(?:y|ies) of (?:null|undefined)|edgesOut|npm ERR! Exit handler never called/.test(output)
}

/** The lockfile does not match package.json (two branches changed it, say): `npm ci` refuses, and a plain install settles it. */
const outOfSync = (output: string): boolean => /can only install packages when your package\.json|npm ci.*in sync|Missing: .* from lock file/i.test(output)

/** This computer or the network, not the project: trying again may help, and changing the code will not. */
export function environmentFailure(output: string): boolean {
  if (/\bE404\b|\bETARGET\b|\bERESOLVE\b|\bEJSONPARSE\b|not in this registry/.test(output)) return false
  return npmCrashed(output) || /\b(ENOTEMPTY|EPERM|EBUSY|EACCES|ENOSPC|EMFILE|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ERR_SOCKET_TIMEOUT)\b|network (?:request|timeout)|socket hang up/i.test(output)
}

/**
 * The real installer. When npm crashes in its peer resolver it is tried once more without peer resolution
 * (`--legacy-peer-deps`), which gets past those crashes; a builder should never spend its turns on npm's bugs.
 */
export const npmInstall: Installer = async (dir, signal) => {
  const cmd = installCommand(dir)
  let first = await runInstall(cmd, dir, signal)
  if (!first.ok && cmd.startsWith('npm ci') && outOfSync(first.output) && !signal.aborted) first = await runInstall('npm install --include=dev --no-audit --no-fund --loglevel=error', dir, signal)
  if (first.ok || !cmd.startsWith('npm ') || !npmCrashed(first.output) || signal.aborted) return first
  const again = await runInstall(`${cmd} --legacy-peer-deps`, dir, signal)
  if (again.ok) return again
  return {
    ok: false,
    output: `${again.output}

npm itself crashed while installing, twice (also with --legacy-peer-deps): a bug in this computer's npm, not in the project's code. Updating npm (npm install -g npm@latest) usually fixes it.`
  }
}

function runInstall(command: string, dir: string, signal: AbortSignal): Promise<InstallResult> {
  return new Promise((resolve) => {
    let buf = ''
    const child = spawn(command, {
      cwd: dir,
      shell: true,
      windowsHide: true,
      env: projectEnv(process.env, dir),
      detached: process.platform !== 'win32'
    })
    const keep = (d: Buffer): void => {
      buf = (buf + d.toString()).slice(-4_000)
    }
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    const timer = setTimeout(() => killTree(child.pid), INSTALL_TIMEOUT_MS)
    const onAbort = (): void => killTree(child.pid)
    signal.addEventListener('abort', onAbort, { once: true })
    const end = (ok: boolean): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve(ok ? { ok: true } : { ok: false, output: buf.trim() })
    }
    child.on('error', (e) => {
      buf += `\n${e.message}`
      end(false)
    })
    child.on('close', (code) => end(code === 0))
  })
}

const installing = new Map<string, Promise<SyncResult & { dir?: string }>>()
const MARK = '.installed'
/** An install nothing has used for this long is removed to give the disk its space back. */
const UNUSED_MS = 30 * 24 * 60 * 60 * 1000
/** An install that failed on this computer's or the network's account is tried again after these waits. */
const AGAIN_MS = [2_000, 8_000]

/** A finished, whole install of this manifest, if there is one. */
function installed(root: string, key: string, needed: string[]): string | null {
  let names: string[] = []
  try {
    names = fs.readdirSync(root).filter((n) => n.startsWith(`${key}-`))
  } catch {
    return null
  }
  for (const n of names) {
    const dir = path.join(root, n)
    if (fs.existsSync(path.join(dir, MARK)) && covers(path.join(dir, 'node_modules'), needed)) return dir
  }
  return null
}

/** Best effort: a folder still in use stays, and is tried again another day. */
function drop(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* in use */
  }
}

/** Removes installs nobody has used for a month. */
function pruneInstalls(root: string, now = Date.now()): void {
  for (const n of fs.readdirSync(root)) {
    const dir = path.join(root, n)
    try {
      if (now - fs.statSync(fs.existsSync(path.join(dir, MARK)) ? path.join(dir, MARK) : dir).mtimeMs > UNUSED_MS) drop(dir)
    } catch {
      /* gone already */
    }
  }
}

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
  })

/**
 * Makes `cwd/node_modules` cover what `cwd/package.json` declares. `cwd` must be
 * a scratch copy, never the project itself. Projects this does not understand (no
 * package.json, no dependencies, a workspace) are left exactly as they were.
 */
export async function syncDependencies(o: {
  cwd: string
  /** The project's own checkout: its node_modules is used if it already covers the manifest. */
  project: string
  cacheRoot: string
  signal: AbortSignal
  install?: Installer
  /** Test seam: the waits before an install that failed on the environment is tried again. */
  againMs?: readonly number[]
}): Promise<SyncResult> {
  if (path.resolve(o.cwd) === path.resolve(o.project)) return { ok: true, action: 'none' }
  const manifest = readManifest(o.cwd)
  const needed = declaredPackages(manifest)
  if (!manifest || needed.length === 0 || manifest.workspaces) return { ok: true, action: 'none' }

  const fits = (nm: string): boolean => covers(nm, needed) && matchesLock(nm, o.cwd, needed)
  const nm = path.join(o.cwd, 'node_modules')
  if (fits(nm)) return { ok: true, action: 'none' }

  const projectNm = path.join(o.project, 'node_modules')
  if (fits(projectNm)) {
    linkPackages(nm, projectNm, o.project)
    return { ok: true, action: 'linked-project' }
  }

  const key = manifestKey(o.cwd, manifest)
  const have = installed(o.cacheRoot, key, needed)
  if (have) {
    try {
      fs.utimesSync(path.join(have, MARK), new Date(), new Date()) // used today: not pruned
    } catch {
      /* only the pruning would miss it */
    }
    linkPackages(nm, path.join(have, 'node_modules'))
    return { ok: true, action: 'cached' }
  }

  // Two copies wanting the same manifest at once install it once.
  let pending = installing.get(key)
  if (!pending) {
    pending = installFresh(o, key, needed).finally(() => installing.delete(key))
    installing.set(key, pending)
  }
  const r = await pending
  if (!r.ok) return r
  linkPackages(nm, path.join(r.dir!, 'node_modules'))
  return { ok: true, action: r.action }
}

/** One new install, in a folder nothing else has ever used. */
async function installFresh(o: Parameters<typeof syncDependencies>[0], key: string, needed: string[]): Promise<SyncResult & { dir?: string }> {
  fs.mkdirSync(o.cacheRoot, { recursive: true })
  pruneInstalls(o.cacheRoot)
  const waits = o.againMs ?? AGAIN_MS
  for (let attempt = 0; ; attempt++) {
    const dir = path.join(o.cacheRoot, `${key}-${crypto.randomBytes(4).toString('hex')}`)
    fs.mkdirSync(dir)
    for (const f of ['package.json', ...LOCKFILES, '.npmrc']) {
      try {
        fs.copyFileSync(path.join(o.cwd, f), path.join(dir, f))
      } catch {
        /* optional */
      }
    }
    const r = await (o.install ?? npmInstall)(dir, o.signal)
    if (!r.ok) {
      drop(dir)
      const environment = environmentFailure(r.output)
      if (environment && attempt < waits.length && !o.signal.aborted) {
        await wait(waits[attempt], o.signal)
        continue
      }
      return { ok: false, reason: `Installing the project's dependencies failed:\n${r.output}`, ...(environment ? { environment } : {}) }
    }
    const entryNm = path.join(dir, 'node_modules')
    if (!covers(entryNm, needed)) {
      const missing = needed.filter((p) => !covers(entryNm, [p]))
      drop(dir)
      return {
        ok: false,
        reason: `The install ran without error but these declared packages are still not installed: ${missing.join(', ')}. Check each name and version in package.json (npm view <package> versions lists what exists).`
      }
    }
    fs.writeFileSync(path.join(dir, MARK), new Date().toISOString())
    return { ok: true, action: 'installed', dir }
  }
}

/** `three/examples/jsm/x.js` -> `three`; `@scope/pkg/sub` -> `@scope/pkg`. Relative and node: imports are not packages. */
function packageOf(spec: string): string | null {
  if (/^(\.|\/|node:)/.test(spec)) return null
  const parts = spec.split('/')
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/**
 * A failure that says a package could not be found is not a code failure, and
 * should not be left to guess. Says what is actually wrong: the package is
 * imported but undeclared (add it to package.json; the engine installs from
 * that), or declared but not installed (the install is the problem).
 */
export function missingPackageHint(output: string, cwd: string): string {
  const names = new Set<string>()
  for (const m of output.matchAll(/Cannot find (?:package|module) ['"]([^'"]+)['"]/g)) {
    const p = packageOf(m[1])
    if (p) names.add(p)
  }
  for (const m of output.matchAll(/Failed to resolve import ['"]([^'"]+)['"]/g)) {
    const p = packageOf(m[1])
    if (p) names.add(p)
  }
  if (names.size === 0) return ''
  const declared = new Set(declaredPackages(readManifest(cwd)))
  const undeclared = [...names].filter((n) => !declared.has(n))
  if (undeclared.length) {
    return `Hint: ${undeclared.map((n) => `"${n}"`).join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} imported but not declared in package.json. Add ${undeclared.length === 1 ? 'it' : 'them'} to "dependencies" (or "devDependencies" for tooling); dependencies are installed from package.json, so nothing else is needed. Do not work around it.`
  }
  return `Hint: ${[...names].map((n) => `"${n}"`).join(', ')} ${names.size === 1 ? 'is' : 'are'} declared in package.json but not installed, so the install itself is the problem, not the code.`
}
