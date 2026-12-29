import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildLandBlueprint } from '../../shared/flows/patterns'
import { foldRun, type RunEvent, type RunView } from '../../shared/flows/runs'
import type { AgentAdapter, StepRequest, StepResult } from './adapter'
import { RunEngine } from './runner'

let root: string
let repo: string

const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
const write = (rel: string, text: string, dir = repo): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  fs.writeFileSync(path.join(dir, rel), text)
}
const commitAll = (msg: string): void => {
  git('add', '-A')
  git('commit', '-q', '-m', msg)
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'land-test-'))
  repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@t')
  git('config', 'core.autocrlf', 'false')
  write('README.md', 'line one\nline two\n')
  commitAll('init')
  // A finished feature branch that adds one file.
  git('checkout', '-q', '-b', 'feat/x')
  write('feat.txt', 'feature\n')
  commitAll('add feature')
  git('checkout', '-q', 'main')
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const ok = (over: Partial<StepResult> = {}): StepResult => ({
  ok: true, result: '', costUsd: 0, tokens: 0, sessionId: 's', budgetExhausted: false, timedOut: false, cancelled: false, ...over
})

class Fake implements AgentAdapter {
  reqs: StepRequest[] = []
  constructor(private readonly h: (r: StepRequest) => StepResult = () => ok()) {}
  async run(r: StepRequest): Promise<StepResult> {
    this.reqs.push(r)
    return this.h(r)
  }
}

const exists = (f: string): string => `node -e "process.exit(require('fs').existsSync('${f}')?0:1)"`

async function land(opts: { test?: string; resolve?: boolean; adapter?: AgentAdapter; branch?: string } = {}): Promise<{ v: RunView; events: RunEvent[]; adapter: Fake }> {
  const events: RunEvent[] = []
  const adapter = (opts.adapter as Fake) ?? new Fake()
  const engine = new RunEngine({ adapter, worktreeRoot: path.join(root, 'wt'), emit: (e) => events.push(e) })
  const branch = opts.branch ?? 'feat/x'
  const bp = buildLandBlueprint({ branch, base: 'main', testCommand: opts.test ?? exists('feat.txt'), resolveConflicts: opts.resolve ?? true, maxUsd: 1 })
  const r = await engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: '__land__', blueprint: bp, inputs: { branch } })
  if (!r.ok) throw new Error(r.error)
  await engine.whenDone(r.runId)
  return { v: foldRun(events)!, events, adapter }
}

const worktreeCount = (): number => git('worktree', 'list').split('\n').length

describe('conflicts', () => {
  beforeEach(() => {
    // Both sides edit the same line.
    git('checkout', '-q', 'feat/x')
    write('README.md', 'line one\nFEATURE line two\n')
    commitAll('feature edits readme')
    git('checkout', '-q', 'main')
    write('README.md', 'line one\nMAIN line two\n')
    commitAll('main edits readme')
  })

  it('without the resolver: fails, names the file, changes nothing, cleans up', async () => {
    const before = git('rev-parse', 'main')
    const { v } = await land({ resolve: false })
    expect(v.status).toBe('failed')
    expect(v.reason).toMatch(/conflicts with main in: README\.md/)
    expect(git('rev-parse', 'main')).toBe(before)
    expect(worktreeCount()).toBe(1)
  })

  it('with the resolver: an agent fixes only the files, the engine finishes the merge, tests run on the result', async () => {
    const fake = new Fake((req) => {
      // A well-behaved resolver: writes the merged text and stages it. Never commits.
      fs.writeFileSync(path.join(req.cwd, 'README.md'), 'line one\nMAIN and FEATURE line two\n')
      execFileSync('git', ['add', 'README.md'], { cwd: req.cwd })
      return ok({ costUsd: 0.04, tokens: 500 })
    })
    const { v, adapter } = await land({ adapter: fake, test: exists('feat.txt') })
    expect(v.status).toBe('passed')
    expect(git('show', 'main:README.md')).toContain('MAIN and FEATURE')
    expect(v.nodes.merge.detail).toMatch(/An agent settled 1 file: README\.md/)
    expect(v.spentUsd).toBeCloseTo(0.04)
    // The agent was scoped: edit access in the scratch copy, no commit/push/checkout allowed.
    const req = adapter.reqs[0]
    expect(req.access).toBe('edit')
    expect(req.cwd).toContain('wt')
    expect(req.tools.join(' ')).not.toMatch(/commit|push|checkout|reset/)
    expect(req.prompt).toContain('README.md')
    expect(worktreeCount()).toBe(1)
  })

  it('rejects a resolver that leaves conflict markers behind, and changes nothing', async () => {
    const before = git('rev-parse', 'main')
    const fake = new Fake((req) => {
      // Stages a file that still has markers.
      execFileSync('git', ['add', 'README.md'], { cwd: req.cwd })
      return ok({ costUsd: 0.01 })
    })
    const { v } = await land({ adapter: fake })
    expect(v.status).toBe('failed')
    expect(v.reason).toMatch(/Still conflicts with main in README\.md/)
    // A second, stronger one was asked before giving up.
    expect(fake.reqs.map((r) => r.model)).toEqual(['sonnet', 'opus'])
    expect(git('rev-parse', 'main')).toBe(before)
  })

  it('a failed resolver call aborts the merge and leaves main alone', async () => {
    const before = git('rev-parse', 'main')
    const { v } = await land({ adapter: new Fake(() => ok({ ok: false, error: 'boom' })) })
    expect(v.status).toBe('failed')
    expect(git('rev-parse', 'main')).toBe(before)
    expect(worktreeCount()).toBe(1)
  })
})

describe('conflicts in several files', () => {
  const files = ['a.txt', 'b.txt', 'c.txt']
  const settle = (cwd: string, names: string[]): void => {
    for (const f of names) fs.writeFileSync(path.join(cwd, f), `MAIN and FEATURE ${f}\n`)
    execFileSync('git', ['add', ...names], { cwd })
  }
  beforeEach(() => {
    for (const f of files) write(f, `start ${f}\n`)
    commitAll('three files')
    git('checkout', '-q', '-B', 'feat/x')
    for (const f of files) write(f, `FEATURE ${f}\n`)
    write('feat.txt', 'feature\n')
    commitAll('feature edits them')
    git('checkout', '-q', 'main')
    for (const f of files) write(f, `MAIN ${f}\n`)
    commitAll('main edits them')
  })
  const run = (adapter: Fake, maxUsd?: number, test = exists('feat.txt')): Promise<RunView> => {
    const events: RunEvent[] = []
    const engine = new RunEngine({ adapter, worktreeRoot: path.join(root, 'wt'), emit: (e) => events.push(e) })
    const bp = buildLandBlueprint({ branch: 'feat/x', base: 'main', testCommand: test, resolveConflicts: true, maxUsd })
    return engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: '__land__', blueprint: bp, inputs: { branch: 'feat/x' } }).then(async (r) => {
      if (!r.ok) throw new Error(r.error)
      await engine.whenDone(r.runId)
      return foldRun(events)!
    })
  }

  it('an agent stopped by its limit is not the end: the next one takes only what is left', async () => {
    const fake = new Fake((req) => {
      if (fake.reqs.length === 1) {
        settle(req.cwd, ['a.txt', 'b.txt'])
        return ok({ ok: false, budgetExhausted: true, costUsd: 2.5 })
      }
      settle(req.cwd, ['c.txt'])
      return ok({ costUsd: 0.2 })
    })
    const v = await run(fake)
    expect(v.status).toBe('passed')
    expect(fake.reqs).toHaveLength(2)
    expect(fake.reqs[0].maxUsd).toBeCloseTo(2.5) // room for three files, not a fixed dollar
    expect(fake.reqs[1].prompt).toContain('c.txt')
    expect(fake.reqs[1].prompt).not.toMatch(/- a\.txt/)
    expect(git('show', 'main:c.txt')).toBe('MAIN and FEATURE c.txt')
  })

  it('what was settled before a failure is not paid for again on the next try', async () => {
    const first = new Fake((req) => (first.reqs.length === 1 && settle(req.cwd, ['a.txt', 'b.txt']), ok({ costUsd: 0.1 })))
    const v = await run(first)
    expect(v.status).toBe('failed')
    expect(v.reason).toMatch(/Still conflicts with main in c\.txt\. The 2 files already settled are kept/)
    const second = new Fake((req) => (settle(req.cwd, ['c.txt']), ok({ costUsd: 0.1 })))
    expect((await run(second)).status).toBe('passed')
    expect(second.reqs).toHaveLength(1)
    expect(second.reqs[0].prompt).toMatch(/- c\.txt/)
    expect(second.reqs[0].prompt).not.toMatch(/- a\.txt/)
  })

  it('a finished merge is kept when the landing stops for another reason', async () => {
    const all = new Fake((req) => (settle(req.cwd, files), ok({ costUsd: 0.1 })))
    write('feat.txt', 'mine, unsaved\n')
    expect((await run(all)).reason).toMatch(/uncommitted changes to feat\.txt.*the finished merge is kept/)
    fs.rmSync(path.join(repo, 'feat.txt'))
    const none = new Fake(() => ok({ ok: false, error: 'should not be asked' }))
    expect((await run(none)).status).toBe('passed')
    expect(none.reqs).toHaveLength(0)
    expect(git('for-each-ref', 'refs/agentship')).toBe('')
  })

  it('a merge whose tests fail for good is settled afresh next time, not the same way again', async () => {
    const events: RunEvent[] = []
    const fake = new Fake((req) => (/still conflict/.test(req.prompt) && settle(req.cwd, files), ok({ costUsd: 0.1 })))
    const engine = new RunEngine({ adapter: fake, worktreeRoot: path.join(root, 'wt'), emit: (e) => events.push(e) })
    const go = async (test: string): Promise<RunView> => {
      const bp = buildLandBlueprint({ branch: 'feat/x', base: 'main', testCommand: test, resolveConflicts: true })
      const r = await engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: '__land__', blueprint: bp, inputs: { branch: 'feat/x' } })
      if (!r.ok) throw new Error(r.error)
      await engine.whenDone(r.runId)
      return foldRun(events.filter((e) => e.runId === r.runId))!
    }
    expect((await go(exists('nope.txt'))).status).toBe('failed')
    const asked = fake.reqs.length
    expect((await go(exists('feat.txt'))).status).toBe('passed')
    expect(fake.reqs.length).toBe(asked + 1)
    expect(fake.reqs.at(-1)!.prompt).toMatch(/- a\.txt/)
  })
})
