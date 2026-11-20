import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isScratchDir, stopStrays } from './strays'

const started: ChildProcess[] = []
const dirs: string[] = []

/** A process that stays up, started the way a dev server is: a script inside the directory. */
function server(dir: string): ChildProcess {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'server.js')
  fs.writeFileSync(file, 'setInterval(() => {}, 1000)\n')
  const child = spawn(process.execPath, [file], { detached: true, stdio: 'ignore' })
  child.unref()
  started.push(child)
  return child
}

const alive = (c: ChildProcess): boolean => {
  try {
    process.kill(c.pid!, 0)
    return true
  } catch {
    return false
  }
}

const until = async (ok: () => boolean, ms = 5000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (ok()) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  return ok()
}

afterEach(() => {
  for (const c of started.splice(0)) {
    try {
      process.kill(c.pid!)
    } catch {
      // Already stopped, which is the point.
    }
  }
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('what an agent left running in its scratch worktree', () => {
  it('is stopped, and a process from anywhere else is left alone', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-strays-'))
    dirs.push(root)
    const left = server(path.join(root, 'worktrees', 'task-build'))
    const other = server(path.join(root, 'project'))
    await until(() => alive(left) && alive(other))

    expect(await stopStrays(path.join(root, 'worktrees', 'task-build'), path.join(root, 'project'))).toBe(1)
    expect(await until(() => !alive(left))).toBe(true)
    expect(alive(other)).toBe(true)
    // Nothing left to stop is not an error.
    expect(await stopStrays(path.join(root, 'worktrees', 'task-build'), path.join(root, 'project'))).toBe(0)
  }, 40_000)

  it('never matches on the project folder, a folder above it, or a path too short to be scratch', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-strays-'))
    dirs.push(root)
    const project = path.join(root, 'project')
    const mine = server(project)
    await until(() => alive(mine))

    expect(isScratchDir(project, project)).toBe(false)
    expect(isScratchDir(root, project)).toBe(false)
    expect(isScratchDir(path.parse(root).root)).toBe(false)
    expect(isScratchDir('relative/dir')).toBe(false)
    expect(isScratchDir(path.join(root, 'worktrees', 'x'), project)).toBe(true)

    expect(await stopStrays(project, project)).toBe(0)
    expect(await stopStrays(root, project)).toBe(0)
    expect(alive(mine)).toBe(true)
  }, 40_000)
})
