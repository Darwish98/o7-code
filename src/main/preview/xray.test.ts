import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as git from '../engine/gitops'
import { tasksForLines } from './xray'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

describe('which task wrote a line', () => {
  it('follows a line to the landing merge that brought it in, through the task number it carries', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-'))
    dirs.push(repo)
    sh(repo, 'init', '-q', '-b', 'main')
    sh(repo, 'config', 'user.name', 'T')
    sh(repo, 'config', 'user.email', 't@t')
    fs.mkdirSync(path.join(repo, 'src'))
    const file = path.join(repo, 'src', 'App.tsx')
    fs.writeFileSync(file, 'export const App = () => (\n  <main>\n  </main>\n)\n')
    sh(repo, 'add', '.')
    sh(repo, 'commit', '-q', '-m', 'Initial commit')

    // Task 1 adds a heading on its own branch, and lands through a merge that names it.
    sh(repo, 'checkout', '-q', '-b', 'agentship/t1-build')
    fs.writeFileSync(file, 'export const App = () => (\n  <main>\n    <h1>Spent this month</h1>\n  </main>\n)\n')
    sh(repo, 'commit', '-q', '-am', 'agentship: Builder (Plan task)')
    sh(repo, 'checkout', '-q', 'main')
    expect((await git.mergeNoFf(repo, 'agentship/t1-build', 'Land task 1: Log a line\n\nAgent-Ship-Task: 1')).ok).toBe(true)

    // Tasks 2 and 3 were built together and land as one.
    sh(repo, 'checkout', '-q', '-b', 'agentship/t2-build')
    fs.writeFileSync(file, 'export const App = () => (\n  <main>\n    <h1>Spent this month</h1>\n    <button>Export</button>\n  </main>\n)\n')
    sh(repo, 'commit', '-q', '-am', 'agentship: Builder (Plan task)')
    sh(repo, 'checkout', '-q', 'main')
    await git.mergeNoFf(repo, 'agentship/t2-build', 'Land task 2, 3: Keep data safe\n\nAgent-Ship-Task: 2, 3')

    // A change of the person's own, not committed yet.
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('</main>', '  <p>mine</p>\n  </main>'))

    const byLine = await tasksForLines(repo, 'src/App.tsx', [1, 3, 4, 5])
    expect(byLine).toEqual({ 1: null, 3: ['1'], 4: ['2', '3'], 5: null })

    // A landing from before task numbers were written has only git's own message: its branch says which task.
    sh(repo, 'checkout', '-q', '--', '.')
    sh(repo, 'checkout', '-q', '-b', 'agentship/t9-build')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('</main>', '  <footer>old</footer>\n  </main>'))
    sh(repo, 'commit', '-q', '-am', 'agentship: Builder (Plan task)')
    sh(repo, 'checkout', '-q', 'main')
    await git.mergeNoFf(repo, 'agentship/t9-build')
    const old = await tasksForLines(repo, 'src/App.tsx', [5], { 'agentship/t9-build': ['9'] })
    expect(old).toEqual({ 5: ['9'] })
    // With its task no longer known, it is still Agent Ship's work, not the project's own: an empty list, not null.
    expect(await tasksForLines(repo, 'src/App.tsx', [5])).toEqual({ 5: [] })
    // Never a file outside the project.
    expect(await tasksForLines(repo, '../elsewhere.ts', [1])).toEqual({})
  })
})
