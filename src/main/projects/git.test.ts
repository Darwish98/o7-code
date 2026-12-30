import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitState, unmergedBranches } from './git'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitstate-test-'))
  const g = (...a: string[]): string => execFileSync('git', a, { cwd: dir, encoding: 'utf8' })
  g('init', '-q', '-b', 'main')
  g('config', 'user.name', 't')
  g('config', 'user.email', 't@t')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x')
  g('add', '-A')
  g('commit', '-q', '-m', 'init')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))

describe('a project\'s changed-file count', () => {
  it("does not count o7 Code's own flow folder as work in progress", async () => {
    fs.mkdirSync(path.join(dir, '.o7', 'flows'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.o7', 'flows', 'autopilot.flow.json'), '{}')
    // Nor the folder it had when it was called Agent Ship.
    fs.mkdirSync(path.join(dir, '.agentship'))
    fs.writeFileSync(path.join(dir, '.agentship', 'run.json'), '{}')
    expect((await gitState(dir)).dirtyFiles).toBe(0)
  })

  it('still counts real changes next to it', async () => {
    fs.mkdirSync(path.join(dir, '.o7'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.o7', 'x.json'), '{}')
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed')
    fs.writeFileSync(path.join(dir, 'new.txt'), 'new')
    expect((await gitState(dir)).dirtyFiles).toBe(2)
  })
})

describe('where a project stands', () => {
  const g = (...a: string[]): string => execFileSync('git', a, { cwd: dir, encoding: 'utf8' })

  it('reads the branch, the commit and how far it is ahead of main', async () => {
    g('checkout', '-q', '-b', 'feature')
    fs.writeFileSync(path.join(dir, 'b.txt'), 'y')
    g('add', '-A')
    g('commit', '-q', '-m', 'more')
    const s = await gitState(dir)
    expect(s).toMatchObject({ isRepo: true, branch: 'feature', baseBranch: 'main', ahead: 1, dirtyFiles: 0, hasUnmergedWork: true })
    expect(s.head).toBe(g('rev-parse', '--short=7', 'HEAD').trim())
  })

  it('says a detached checkout is on HEAD, and a folder outside git is no repository', async () => {
    g('checkout', '-q', '--detach')
    expect((await gitState(dir)).branch).toBe('HEAD')
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'gitstate-none-'))
    expect((await gitState(outside)).isRepo).toBe(false)
    fs.rmSync(outside, { recursive: true, force: true })
  })

  it('lists the branches ahead of main, newest first, with their subjects', async () => {
    for (const [name, commits] of [['one', 1], ['two', 2]] as const) {
      g('checkout', '-q', '-b', name, 'main')
      for (let i = 0; i < commits; i++) {
        fs.writeFileSync(path.join(dir, `${name}${i}.txt`), String(i))
        g('add', '-A')
        g('commit', '-q', '-m', `${name}: step\t${i}`)
      }
    }
    g('checkout', '-q', '-b', 'even', 'main')
    const list = await unmergedBranches(dir)
    expect(list.map((b) => [b.branch, b.ahead])).toEqual(expect.arrayContaining([['one', 1], ['two', 2]]))
    expect(list).toHaveLength(2)
    expect(list.find((b) => b.branch === 'two')!.subject).toBe('two: step\t1')
  })
})
