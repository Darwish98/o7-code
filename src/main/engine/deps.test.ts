import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { environmentFailure, syncDependencies, type Installer } from './deps'
import { removePackages } from './nodeModules'

let root: string
let project: string
let cache: string
let copy: string
const signal = new AbortController().signal

const manifest = (dir: string, deps: Record<string, string>, dev: Record<string, string> = {}): void => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', dependencies: deps, devDependencies: dev }))
}
/** A stand-in for npm: "installs" every declared package as an empty folder. */
const fakeInstall = (calls: string[]): Installer => async (dir) => {
  calls.push(dir)
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { dependencies?: object; devDependencies?: object }
  for (const name of [...Object.keys(m.dependencies ?? {}), ...Object.keys(m.devDependencies ?? {})]) {
    fs.mkdirSync(path.join(dir, 'node_modules', name), { recursive: true })
    fs.writeFileSync(path.join(dir, 'node_modules', name, 'package.json'), '{}')
  }
  return { ok: true }
}
const sync = (install: Installer) => syncDependencies({ cwd: copy, project, cacheRoot: cache, signal, install, againMs: [1, 1] })
/** Its packages are links into a shared install, in a folder of its own. */
const linked = (): boolean => {
  const nm = path.join(copy, 'node_modules')
  return !fs.lstatSync(nm).isSymbolicLink() && fs.readdirSync(nm).some((n) => fs.lstatSync(path.join(nm, n)).isSymbolicLink())
}
const has = (name: string): boolean => fs.existsSync(path.join(copy, 'node_modules', name, 'package.json'))

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'deps-test-'))
  project = path.join(root, 'project')
  copy = path.join(root, 'copy')
  cache = path.join(root, 'cache')
  fs.mkdirSync(project)
  fs.mkdirSync(copy)
})
afterEach(() => {
  // Unlink first so removing the folder never recurses through a link into the cache.
  removePackages(path.join(copy, 'node_modules'))
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('syncDependencies', () => {
  it('does nothing without a package.json, without dependencies, or for a workspace', async () => {
    const calls: string[] = []
    expect(await sync(fakeInstall(calls))).toEqual({ ok: true, action: 'none' })
    manifest(copy, {})
    expect(await sync(fakeInstall(calls))).toEqual({ ok: true, action: 'none' })
    fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ workspaces: ['a'], dependencies: { a: '1' } }))
    expect(await sync(fakeInstall(calls))).toEqual({ ok: true, action: 'none' })
    expect(calls).toEqual([])
  })

  it('never touches the project itself', async () => {
    manifest(project, { three: '1' })
    const r = await syncDependencies({ cwd: project, project, cacheRoot: cache, signal, install: fakeInstall([]) })
    expect(r).toEqual({ ok: true, action: 'none' })
    expect(fs.existsSync(path.join(project, 'node_modules'))).toBe(false)
  })

  it("installs what the copy's own manifest declares, once, and links it", async () => {
    // The reported case: nothing installed anywhere, and the branch adds `three`.
    manifest(copy, { three: '^0.160.0' }, { vitest: '^3' })
    const calls: string[] = []
    const r = await sync(fakeInstall(calls))
    expect(r).toEqual({ ok: true, action: 'installed' })
    expect(calls).toHaveLength(1)
    expect(linked()).toBe(true)
    expect(has('three')).toBe(true)
    expect(has('vitest')).toBe(true)
  })

  it('reuses the cache for the same manifest, and installs again when the manifest changes', async () => {
    const calls: string[] = []
    manifest(copy, { three: '1' })
    await sync(fakeInstall(calls))
    removePackages(path.join(copy, 'node_modules'))
    expect(await sync(fakeInstall(calls))).toEqual({ ok: true, action: 'cached' })
    expect(calls).toHaveLength(1)

    removePackages(path.join(copy, 'node_modules'))
    manifest(copy, { three: '1', 'cannon-es': '1' })
    expect(await sync(fakeInstall(calls))).toEqual({ ok: true, action: 'installed' })
    expect(calls).toHaveLength(2)
    expect(has('cannon-es')).toBe(true)
  })

  it('a changed lockfile is a different manifest', async () => {
    const calls: string[] = []
    manifest(copy, { three: '1' })
    fs.writeFileSync(path.join(copy, 'package-lock.json'), '{"a":1}')
    await sync(fakeInstall(calls))
    removePackages(path.join(copy, 'node_modules'))
    fs.writeFileSync(path.join(copy, 'package-lock.json'), '{"a":2}')
    await sync(fakeInstall(calls))
    expect(calls).toHaveLength(2)
  })

  it("links the project's own node_modules when it already covers the manifest (no install)", async () => {
    manifest(copy, { three: '1' })
    fs.mkdirSync(path.join(project, 'node_modules', 'three'), { recursive: true })
    fs.writeFileSync(path.join(project, 'node_modules', 'three', 'package.json'), '{}')
    const calls: string[] = []
    expect(await sync(fakeInstall(calls))).toEqual({ ok: true, action: 'linked-project' })
    expect(calls).toEqual([])
    expect(has('three')).toBe(true)
  })

  it("but not when the project's node_modules lacks a package the branch added", async () => {
    manifest(copy, { three: '1', 'cannon-es': '1' })
    fs.mkdirSync(path.join(project, 'node_modules', 'three'), { recursive: true })
    fs.writeFileSync(path.join(project, 'node_modules', 'three', 'package.json'), '{}')
    const calls: string[] = []
    expect(await sync(fakeInstall(calls))).toEqual({ ok: true, action: 'installed' })
    expect(has('cannon-es')).toBe(true)
  })

  it('leaves a copy that already has everything alone', async () => {
    manifest(copy, { three: '1' })
    fs.mkdirSync(path.join(copy, 'node_modules', 'three'), { recursive: true })
    fs.writeFileSync(path.join(copy, 'node_modules', 'three', 'package.json'), '{}')
    const calls: string[] = []
    expect(await sync(fakeInstall(calls))).toEqual({ ok: true, action: 'none' })
    expect(linked()).toBe(false)
    expect(calls).toEqual([])
  })

  it('reports an install failure with its output, and does not cache the failure', async () => {
    manifest(copy, { 'no-such-package-xyz': '1' })
    const bad: Installer = async () => ({ ok: false, output: 'npm error 404 Not Found - no-such-package-xyz' })
    const r = await sync(bad)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('404 Not Found')
    expect(fs.existsSync(path.join(copy, 'node_modules'))).toBe(false)
    // Fixing the manifest later installs normally; the failure left nothing behind.
    manifest(copy, { three: '1' })
    expect((await sync(fakeInstall([]))).ok).toBe(true)
  })

  it('an install that does not provide every package is a failure, not a pass', async () => {
    manifest(copy, { three: '1' })
    const r = await sync(async () => ({ ok: true }))
    expect(r.ok).toBe(false)
  })

  it('two copies wanting the same manifest at once install it once', async () => {
    const other = path.join(root, 'other')
    manifest(copy, { three: '1' })
    manifest(other, { three: '1' })
    const calls: string[] = []
    const slow: Installer = async (dir, s) => {
      await new Promise((r) => setTimeout(r, 50))
      return fakeInstall(calls)(dir, s)
    }
    const [a, b] = await Promise.all([
      syncDependencies({ cwd: copy, project, cacheRoot: cache, signal, install: slow }),
      syncDependencies({ cwd: other, project, cacheRoot: cache, signal, install: slow })
    ])
    expect(a.ok && b.ok).toBe(true)
    expect(calls).toHaveLength(1)
    removePackages(path.join(other, 'node_modules'))
  })
})

describe('a shared install that other tasks are using', () => {
  // Reported: a builder ran `npm ci` in its copy, which emptied the folder every copy (or the person's own project)
  // was linked to. The next test run said "'vitest' is not recognized", and cleaning up failed with ENOTEMPTY.
  const shared = (): string => path.join(cache, fs.readdirSync(cache)[0], 'node_modules')

  it('is not touched by an agent that reinstalls or deletes packages in its own copy', async () => {
    const { execSync } = await import('node:child_process')
    const local = path.join(root, 'local-pkg')
    fs.mkdirSync(local)
    fs.writeFileSync(path.join(local, 'package.json'), '{"name":"local-pkg","version":"1.0.0"}')
    fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { 'local-pkg': 'file:../local-pkg' } }))
    execSync('npm install --package-lock-only --offline --no-audit --no-fund', { cwd: copy, stdio: 'pipe' })
    const install: Installer = async (dir) => {
      for (const p of ['local-pkg', '@scope/tool']) {
        fs.mkdirSync(path.join(dir, 'node_modules', p), { recursive: true })
        fs.writeFileSync(path.join(dir, 'node_modules', p, 'package.json'), '{"version":"1.0.0"}')
      }
      return { ok: true }
    }
    expect(await sync(install)).toEqual({ ok: true, action: 'installed' })
    const kept = path.join(shared(), 'local-pkg', 'package.json')
    expect(fs.existsSync(path.join(copy, 'node_modules', '@scope', 'tool', 'package.json'))).toBe(true)
    execSync('npm ci --offline --no-audit --no-fund', { cwd: copy, stdio: 'pipe' })
    expect(fs.existsSync(kept)).toBe(true)
    expect(fs.existsSync(path.join(shared(), '@scope', 'tool', 'package.json'))).toBe(true)
    // And what the app itself removes stops at the links too.
    removePackages(path.join(copy, 'node_modules'))
    await sync(install)
    removePackages(path.join(copy, 'node_modules'))
    expect(fs.existsSync(kept)).toBe(true)
  }, 60_000)

  it('is replaced beside itself when it is damaged, never repaired in place', async () => {
    const calls: string[] = []
    manifest(copy, { three: '1' })
    await sync(fakeInstall(calls))
    const old = shared()
    fs.rmSync(path.join(old, 'three'), { recursive: true })
    removePackages(path.join(copy, 'node_modules'))
    expect(await sync(fakeInstall(calls))).toEqual({ ok: true, action: 'installed' })
    expect(calls).toHaveLength(2)
    expect(calls[0]).not.toBe(calls[1])
    expect(fs.existsSync(old)).toBe(true) // whoever still uses it is not disturbed
    expect(has('three')).toBe(true)
  })

  it('a copy gets the versions its own lockfile names, not whatever the project has installed', async () => {
    manifest(copy, { three: '^1' })
    fs.writeFileSync(path.join(copy, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/three': { version: '1.2.0' } } }))
    fs.mkdirSync(path.join(project, 'node_modules', 'three'), { recursive: true })
    fs.writeFileSync(path.join(project, 'node_modules', 'three', 'package.json'), '{"version":"1.1.0"}')
    expect(await sync(fakeInstall([]))).toEqual({ ok: true, action: 'installed' })
  })

  it("links a workspace's own package to this copy's version of it, not the project's", async () => {
    const { linkPackages } = await import('./nodeModules')
    for (const at of [project, copy]) {
      fs.mkdirSync(path.join(at, 'packages', 'ui'), { recursive: true })
      fs.writeFileSync(path.join(at, 'packages', 'ui', 'who.txt'), at === copy ? 'copy' : 'project')
    }
    fs.mkdirSync(path.join(project, 'node_modules', '.vite'), { recursive: true })
    fs.symlinkSync(path.join(project, 'packages', 'ui'), path.join(project, 'node_modules', 'ui'), process.platform === 'win32' ? 'junction' : 'dir')
    linkPackages(path.join(copy, 'node_modules'), path.join(project, 'node_modules'), project)
    expect(fs.readFileSync(path.join(copy, 'node_modules', 'ui', 'who.txt'), 'utf8')).toBe('copy')
    expect(fs.existsSync(path.join(copy, 'node_modules', '.vite'))).toBe(false)
    removePackages(path.join(project, 'node_modules'))
  })
})

describe("an install that fails for this computer's reasons", () => {
  it('is tried again, and only then reported, as something no change to the code can fix', async () => {
    manifest(copy, { three: '1' })
    const calls: string[] = []
    let left = 1
    const flaky: Installer = async (dir, s) => (left-- > 0 ? { ok: false, output: 'npm error code ECONNRESET' } : fakeInstall(calls)(dir, s))
    expect(await sync(flaky)).toEqual({ ok: true, action: 'installed' })
    removePackages(path.join(copy, 'node_modules'))
    manifest(copy, { four: '1' })
    let tries = 0
    const down: Installer = async () => (tries++, { ok: false, output: 'npm error code ENOTFOUND' })
    expect(await sync(down)).toMatchObject({ ok: false, environment: true })
    expect(tries).toBe(3)
  })

  it('a package that does not exist is the project\'s to fix, and is not tried again', async () => {
    manifest(copy, { nope: '1' })
    let tries = 0
    const r = await sync(async () => (tries++, { ok: false, output: 'npm error code E404 ... ENOTFOUND' }))
    expect(r).toMatchObject({ ok: false })
    expect('environment' in r).toBe(false)
    expect(tries).toBe(1)
    expect(environmentFailure('ENOTEMPTY: directory not empty, rmdir')).toBe(true)
  })
})

describe('the real npm installer', () => {
  it('installs a manifest offline (a local file: dependency) and the copy can require it', async () => {
    const { npmInstall } = await import('./deps')
    const local = path.join(root, 'local-pkg')
    fs.mkdirSync(local)
    fs.writeFileSync(path.join(local, 'package.json'), '{"name":"local-pkg","version":"1.0.0","main":"index.js"}')
    fs.writeFileSync(path.join(local, 'index.js'), 'module.exports = 42\n')
    fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ name: 'x', dependencies: { 'local-pkg': `file:${local.split(path.sep).join('/')}` } }))
    const r = await syncDependencies({ cwd: copy, project, cacheRoot: cache, signal, install: npmInstall })
    expect(r).toEqual({ ok: true, action: 'installed' })
    const { execFileSync } = await import('node:child_process')
    expect(execFileSync('node', ['-e', "console.log(require('local-pkg'))"], { cwd: copy, encoding: 'utf8' }).trim()).toBe('42')
  }, 120_000)

  it("tries once more without peer resolution when npm itself crashes, and says it is npm's bug when that fails too", async () => {
    const { npmInstall, npmCrashed } = await import('./deps')
    expect(npmCrashed("npm ERR! Cannot read properties of null (reading 'edgesOut')")).toBe(true)
    expect(npmCrashed('npm ERR! 404 Not Found - GET https://registry.npmjs.org/nope')).toBe(false)
    // A stand-in npm with the crash seen from npm 9.8 on a Vite 8 tree: fine with --legacy-peer-deps, unless told to crash anyway.
    const bin = path.join(root, 'fake-npm')
    fs.mkdirSync(bin)
    fs.writeFileSync(
      path.join(bin, 'fake-npm.js'),
      [
        "const fs = require('fs'), path = require('path')",
        "fs.appendFileSync(path.join(__dirname, 'calls.txt'), process.argv.slice(2).join(' ') + '\\n')",
        "if (!process.argv.includes('--legacy-peer-deps') || process.env.FAKE_NPM_ALWAYS) { console.error(\"npm ERR! Cannot read properties of null (reading 'edgesOut')\"); process.exit(1) }",
        "fs.mkdirSync(path.join('node_modules', 'x'), { recursive: true }); fs.writeFileSync(path.join('node_modules', 'x', 'package.json'), '{}')"
      ].join('\n')
    )
    fs.writeFileSync(path.join(bin, 'npm.cmd'), '@node "%~dp0fake-npm.js" %*\r\n')
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nexec node "$(dirname "$0")/fake-npm.js" "$@"\n', { mode: 0o755 })
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
    const before = process.env[key]
    process.env[key] = `${bin}${path.delimiter}${before}`
    try {
      fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ name: 'x-app', dependencies: { x: '1.0.0' } }))
      expect(await syncDependencies({ cwd: copy, project, cacheRoot: cache, signal, install: npmInstall })).toEqual({ ok: true, action: 'installed' })
      const calls = fs.readFileSync(path.join(bin, 'calls.txt'), 'utf8').trim().split('\n')
      expect(calls).toHaveLength(2)
      expect(calls[1]).toContain('--legacy-peer-deps')

      process.env.FAKE_NPM_ALWAYS = '1'
      removePackages(path.join(copy, 'node_modules'))
      fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ name: 'x-app', dependencies: { x: '2.0.0' } }))
      const r = await syncDependencies({ cwd: copy, project, cacheRoot: cache, signal, install: npmInstall })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.reason).toMatch(/npm itself crashed .* not in the project's code/)
    } finally {
      process.env[key] = before
      delete process.env.FAKE_NPM_ALWAYS
    }
  }, 60_000)
})

describe('missingPackageHint', () => {
  it('says a package is imported but undeclared, for the error the reported run hit', async () => {
    const { missingPackageHint } = await import('./deps')
    manifest(copy, { 'cannon-es': '1' })
    const out = "Error: Cannot find package 'three' imported from '/x/src/scene/ball.ts'"
    const hint = missingPackageHint(out, copy)
    expect(hint).toMatch(/"three" is imported but not declared in package\.json/)
  })

  it('says the install is the problem when the package is declared', async () => {
    const { missingPackageHint } = await import('./deps')
    manifest(copy, { three: '1' })
    expect(missingPackageHint("Cannot find package 'three' imported from 'x'", copy)).toMatch(/declared in package\.json but not installed/)
  })

  it('reduces subpaths and scopes to the package, and ignores relative and node: imports', async () => {
    const { missingPackageHint } = await import('./deps')
    manifest(copy, {})
    const out = ["Cannot find module 'three/examples/jsm/controls/OrbitControls.js'", "Failed to resolve import '@types/three/index' from x", "Cannot find module './local'", "Cannot find module 'node:fs'"].join('\n')
    const hint = missingPackageHint(out, copy)
    expect(hint).toContain('"three"')
    expect(hint).toContain('"@types/three"')
    expect(hint).not.toContain('local')
    expect(hint).not.toContain('node:fs')
  })

  it('says nothing about a failure that is not a missing package', async () => {
    const { missingPackageHint } = await import('./deps')
    expect(missingPackageHint('AssertionError: expected 1 to be 2', copy)).toBe('')
  })
})

describe('installCommand', () => {
  it('uses the package manager whose lockfile the project has', async () => {
    const { installCommand } = await import('./deps')
    const d = path.join(root, 'pm')
    fs.mkdirSync(d)
    expect(installCommand(d)).toMatch(/^npm install --include=dev/)
    fs.writeFileSync(path.join(d, 'package-lock.json'), '{}')
    expect(installCommand(d)).toMatch(/^npm ci --include=dev/)
    fs.writeFileSync(path.join(d, 'yarn.lock'), '')
    expect(installCommand(d)).toBe('yarn install --frozen-lockfile --production=false')
    fs.writeFileSync(path.join(d, 'pnpm-lock.yaml'), '')
    expect(installCommand(d)).toBe('pnpm install --frozen-lockfile --prod=false')
  })

  it('a different lockfile is a different manifest, so switching package manager reinstalls', async () => {
    const { syncDependencies: sd } = await import('./deps')
    manifest(copy, { three: '1' })
    const calls: string[] = []
    await sd({ cwd: copy, project, cacheRoot: cache, signal, install: fakeInstall(calls) })
    removePackages(path.join(copy, 'node_modules'))
    fs.writeFileSync(path.join(copy, 'pnpm-lock.yaml'), 'lockfileVersion: 9')
    await sd({ cwd: copy, project, cacheRoot: cache, signal, install: fakeInstall(calls) })
    expect(calls).toHaveLength(2)
  })
})

describe('the real installer when Agent Ship runs as a built app (NODE_ENV=production)', () => {
  it('still installs devDependencies, which is what typescript, vite and vitest are', async () => {
    // Reported: "The install finished without providing every package". npm exits 0 and skips devDependencies under NODE_ENV=production.
    const { npmInstall } = await import('./deps')
    const local = path.join(root, 'dev-pkg')
    fs.mkdirSync(local)
    fs.writeFileSync(path.join(local, 'package.json'), '{"name":"dev-pkg","version":"1.0.0","main":"index.js"}')
    fs.writeFileSync(path.join(local, 'index.js'), 'module.exports = 7')
    fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ name: 'x', devDependencies: { 'dev-pkg': `file:${local.split(path.sep).join('/')}` } }))
    const before = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const r = await syncDependencies({ cwd: copy, project, cacheRoot: cache, signal, install: npmInstall })
      expect(r).toEqual({ ok: true, action: 'installed' })
      expect(fs.existsSync(path.join(copy, 'node_modules', 'dev-pkg', 'package.json'))).toBe(true)
    } finally {
      if (before === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = before
    }
  }, 120_000)

  it('and names the packages that are missing when an install really falls short', async () => {
    manifest(copy, { three: '1', 'cannon-es': '1' })
    const partial: Installer = async (dir) => {
      fs.mkdirSync(path.join(dir, 'node_modules', 'three'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'node_modules', 'three', 'package.json'), '{}')
      return { ok: true }
    }
    const r = await syncDependencies({ cwd: copy, project, cacheRoot: cache, signal, install: partial })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toContain('cannon-es')
      expect(r.reason).not.toContain('three,')
      expect(r.reason).toMatch(/npm view/)
    }
  })
})
