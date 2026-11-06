import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { commitPaths, initRepo, inspectProject, isSecretFile, projectRoot } from './projectSetup'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

describe('project setup', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-setup-'))
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('initializes an empty folder with a first commit and a .gitignore', async () => {
    expect(await initRepo(dir)).toEqual({ ok: true, created: true })
    expect(git(dir, 'log', '--format=%s')).toBe('Initial commit')
    expect(git(dir, 'ls-files')).toBe('.gitignore')
    expect(await inspectProject(dir)).toEqual({ inRepo: true, hasCommit: true, empty: true })
  })

  it('adds the repository a folder is inside, not the folder itself', async () => {
    await initRepo(dir)
    fs.mkdirSync(path.join(dir, 'planning'))
    expect((await projectRoot(path.join(dir, 'planning'))).toLowerCase()).toBe(fs.realpathSync.native(dir).toLowerCase())
    expect(await projectRoot(dir)).toBe(path.resolve(dir))
  })

  it('keeps a folder that is in no repository as it is', async () => {
    expect(await projectRoot(dir)).toBe(path.resolve(dir))
  })

  it('commits existing files, but never secrets', async () => {
    fs.writeFileSync(path.join(dir, 'app.js'), 'x')
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1')
    fs.writeFileSync(path.join(dir, 'server.pem'), 'KEY')
    await initRepo(dir)
    const files = git(dir, 'ls-files').split('\n')
    expect(files).toContain('app.js')
    expect(files).not.toContain('.env')
    expect(files).not.toContain('server.pem')
  })

  it('keeps a .gitignore that is already there', async () => {
    fs.writeFileSync(path.join(dir, '.gitignore'), 'mine\n')
    await initRepo(dir)
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).toBe('mine\n')
  })

  it('keeps secrets out of the first commit even when the folder has its own .gitignore', async () => {
    fs.writeFileSync(path.join(dir, '.gitignore'), 'mine\n')
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1')
    fs.writeFileSync(path.join(dir, '.env.example'), 'SECRET=')
    fs.writeFileSync(path.join(dir, 'app.js'), 'x')
    await initRepo(dir)
    const files = git(dir, 'ls-files').split('\n')
    expect(files).toContain('app.js')
    expect(files).toContain('.env.example')
    expect(files).not.toContain('.env')
    // It stays out later too, and the file itself is untouched.
    expect(git(dir, 'status', '--porcelain')).toBe('')
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toBe('SECRET=1')
  })

  it('knows a secret file when it sees one', () => {
    for (const f of ['.env', '.env.local', 'a/b/.env.production', 'server.pem', 'x.KEY', 'id_rsa', 'config/credentials.json', '.npmrc', '.netrc']) expect(isSecretFile(f)).toBe(true)
    for (const f of ['.env.example', '.env.sample', '.env.template', 'env.js', 'keys.ts', 'README.md', 'key.txt']) expect(isSecretFile(f)).toBe(false)
  })

  it('never touches a folder already in a repository', async () => {
    git(dir, 'init', '-b', 'main')
    git(dir, '-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '--allow-empty', '-m', 'mine')
    const inner = path.join(dir, 'sub')
    fs.mkdirSync(inner)
    expect(await initRepo(dir)).toEqual({ ok: true, created: false })
    expect(await initRepo(inner)).toEqual({ ok: true, created: false })
    expect(fs.existsSync(path.join(inner, '.git'))).toBe(false)
    expect(fs.existsSync(path.join(dir, '.gitignore'))).toBe(false)
    expect(git(dir, 'log', '--format=%s')).toBe('mine')
  })

  it('refuses the home folder and a drive root', async () => {
    const r = await initRepo(os.homedir(), async (_c, args) => ({ code: args[0] === 'rev-parse' ? 128 : 0, stdout: '', stderr: '' }))
    expect(r.ok).toBe(false)
    const root = path.parse(os.homedir()).root
    const s = await initRepo(root, async (_c, args) => ({ code: args[0] === 'rev-parse' ? 128 : 0, stdout: '', stderr: '' }))
    expect(s.ok).toBe(false)
  })

  it('does not call a folder with real files empty', async () => {
    fs.writeFileSync(path.join(dir, 'README.md'), 'x')
    expect((await inspectProject(dir)).empty).toBe(true)
    fs.writeFileSync(path.join(dir, 'main.py'), 'x')
    expect((await inspectProject(dir)).empty).toBe(false)
  })

  it('commits only the paths asked for', async () => {
    await initRepo(dir)
    fs.mkdirSync(path.join(dir, 'planning'))
    fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), 'plan')
    fs.writeFileSync(path.join(dir, 'other.txt'), 'other')
    git(dir, 'add', 'other.txt')
    expect((await commitPaths(dir, ['planning'], 'Plan')).ok).toBe(true)
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD')).toBe('planning/PLAN.md')
    expect(git(dir, 'diff', '--cached', '--name-only')).toBe('other.txt')
    // Nothing new to commit is fine, and adds no commit.
    const before = git(dir, 'rev-parse', 'HEAD')
    expect((await commitPaths(dir, ['planning'], 'Plan')).ok).toBe(true)
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(before)
  })
})
