import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { unrunnableReasons, usdCeiling } from '../../shared/flows/blueprint'
import { buildLandBlueprint, fromPattern, PATTERNS } from '../../shared/flows/patterns'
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
const has = (ref: string, file: string): boolean => git('ls-tree', '-r', '--name-only', ref).split('\n').includes(file)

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

describe('landing a branch', () => {
  it('merges it in a scratch copy, tests the merged result once, then moves main (checked out, clean)', async () => {
    const { v } = await land()
    expect(v.status).toBe('passed')
    expect(Object.fromEntries(Object.entries(v.nodes).map(([k, n]) => [k, n.state]))).toEqual({
      start: 'idle', merge: 'passed', verify: 'passed', repair: 'idle', land: 'passed' // repair exists but was never needed
    })
    // main moved, with a real merge commit, and the files on disk moved with it.
    expect(has('main', 'feat.txt')).toBe(true)
    expect(git('rev-list', '--parents', '-n', '1', 'main').split(' ')).toHaveLength(3)
    expect(fs.existsSync(path.join(repo, 'feat.txt'))).toBe(true)
    expect(git('status', '--porcelain')).toBe('')
    // Nothing is left behind, and the source branch is kept.
    expect(worktreeCount()).toBe(1)
    expect(git('branch', '--list', 'feat/x')).toContain('feat/x')
  })

  it('runs the test command once, not once for the branch and again for the merge', async () => {
    const counter = path.join(root, 'runs.txt').replace(/\\/g, '/')
    const test = `node -e "require('fs').appendFileSync('${counter}','x')"`
    const { v } = await land({ test })
    expect(v.status).toBe('passed')
    expect(fs.readFileSync(counter, 'utf8')).toBe('x')
  })

  it('moves main without touching your files when main is not the checked-out branch', async () => {
    git('checkout', '-q', '-b', 'dev')
    write('wip.txt', 'work in progress\n') // untracked, and must survive
    const { v } = await land()
    expect(v.status).toBe('passed')
    expect(has('main', 'feat.txt')).toBe(true)
    expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('dev')
    expect(fs.existsSync(path.join(repo, 'wip.txt'))).toBe(true)
    expect(fs.existsSync(path.join(repo, 'feat.txt'))).toBe(false)
  })

  it('leaves main exactly where it was when the merged result fails its tests', async () => {
    const before = git('rev-parse', 'main')
    const { v } = await land({ test: exists('does-not-exist.txt'), resolve: false })
    expect(v.status).toBe('failed')
    expect(v.nodes.verify.state).toBe('failed')
    expect(v.nodes.land.state).toBe('idle')
    expect(git('rev-parse', 'main')).toBe(before)
    expect(worktreeCount()).toBe(1)
  })

  it('does not land when only the MERGED result fails (revert-on-red)', async () => {
    // main gained a file the branch has never seen. Branch alone would be fine; merged, both are present: fail.
    write('base-only.txt', 'x\n')
    commitAll('main moves on')
    const before = git('rev-parse', 'main')
    const test = `node -e "const f=require('fs');process.exit(f.existsSync('feat.txt')&&f.existsSync('base-only.txt')?1:0)"`
    const { v } = await land({ test, resolve: false })
    expect(v.nodes.merge.state).toBe('passed')
    expect(v.nodes.verify.state).toBe('failed')
    expect(v.status).toBe('failed')
    expect(v.nodes.land.state).toBe('idle')
    expect(git('rev-parse', 'main')).toBe(before)
  })

  it('lands around your unsaved edits when they are in files the work does not change', async () => {
    write('README.md', 'line one\nMY UNSAVED EDIT\n')
    const { v } = await land()
    expect(v.status).toBe('passed')
    expect(has('main', 'feat.txt')).toBe(true)
    expect(fs.readFileSync(path.join(repo, 'README.md'), 'utf8')).toContain('MY UNSAVED EDIT')
  })

  it('refuses when your unsaved edits are in a file the work changes, names it, and changes nothing', async () => {
    const before = git('rev-parse', 'main')
    write('feat.txt', 'mine, not saved anywhere else\n')
    const { v } = await land()
    expect(v.status).toBe('failed')
    expect(v.reason).toMatch(/uncommitted changes to feat\.txt/)
    expect(git('rev-parse', 'main')).toBe(before)
    expect(fs.readFileSync(path.join(repo, 'feat.txt'), 'utf8')).toContain('mine, not saved')
    expect(worktreeCount()).toBe(1)
  })

  it('catches up and lands when main moved while the tests were running, testing the new result', async () => {
    const dir = repo.replace(/\\/g, '/')
    const flag = path.join(root, 'once').replace(/\\/g, '/')
    // The first test run also commits a file to main behind the run's back.
    const js = path.join(root, 'sneaky.js')
    fs.writeFileSync(js, `const fs=require('fs'),g=(...a)=>require('child_process').execFileSync('git',['-C','${dir}',...a]);if(!fs.existsSync('${flag}')){fs.writeFileSync('${flag}','');fs.writeFileSync('${dir}/other.txt','x');g('add','other.txt');g('commit','-qm','moved')}else if(!fs.existsSync('other.txt'))process.exit(1)`)
    const { v } = await land({ test: `node "${js.replace(/\\/g, '/')}"`, resolve: false })
    expect(v.status).toBe('passed')
    expect(has('main', 'feat.txt')).toBe(true)
    expect(has('main', 'other.txt')).toBe(true)
    expect(v.nodes.verify.attempts).toBe(2)
    // Still one ordinary merge commit on top of what main had become.
    expect(git('log', '-1', '--format=%s', 'main^1')).toBe('moved')
    expect(git('rev-parse', 'main^2')).toBe(git('rev-parse', 'feat/x'))
    expect(worktreeCount()).toBe(1)
  })

  it('gives up, changing nothing, on a main that never stops moving', async () => {
    const dir = repo.replace(/\\/g, '/')
    const js = path.join(root, 'always.js')
    fs.writeFileSync(js, `const fs=require('fs'),g=(...a)=>require('child_process').execFileSync('git',['-C','${dir}',...a]),f='m'+Date.now();fs.writeFileSync('${dir}/'+f,f);g('add',f);g('commit','-qm','moved')`)
    const { v } = await land({ test: `node "${js.replace(/\\/g, '/')}"`, resolve: false })
    expect(v.status).toBe('failed')
    expect(v.reason).toMatch(/moved while this was landing/)
    expect(has('main', 'feat.txt')).toBe(false)
  })

  it('two landings at once take turns, and both land', async () => {
    git('checkout', '-q', '-b', 'feat/y', 'main~0')
    write('y.txt', 'y\n')
    commitAll('y')
    git('checkout', '-q', 'main')
    const events: RunEvent[] = []
    const engine = new RunEngine({ adapter: new Fake(), worktreeRoot: path.join(root, 'wt'), emit: (e) => events.push(e) })
    const go = async (branch: string): Promise<string> => {
      const bp = buildLandBlueprint({ branch, base: 'main', testCommand: 'node -e "setTimeout(()=>0,300)"', resolveConflicts: false })
      const r = await engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: '__land__', blueprint: bp, inputs: { branch } })
      if (!r.ok) throw new Error(r.error)
      return r.runId
    }
    const ids = [await go('feat/x'), await go('feat/y')]
    await Promise.all(ids.map((id) => engine.whenDone(id)))
    for (const id of ids) expect(foldRun(events.filter((e) => e.runId === id))).toMatchObject({ status: 'passed' })
    expect(has('main', 'feat.txt') && has('main', 'y.txt')).toBe(true)
    expect(events.filter((e) => e.type === 'node.finished' && /Catching up/.test(e.error ?? ''))).toEqual([])
  })

  it('lands without tests when none are configured, and says so in the plan (no test steps)', async () => {
    const events: RunEvent[] = []
    const engine = new RunEngine({ adapter: new Fake(), worktreeRoot: path.join(root, 'wt'), emit: (e) => events.push(e) })
    const bp = buildLandBlueprint({ branch: 'feat/x', base: 'main', testCommand: '', resolveConflicts: false })
    expect(bp.nodes.map((n) => n.id)).toEqual(['start', 'merge', 'land'])
    const r = await engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: '__land__', blueprint: bp, inputs: { branch: 'feat/x' } })
    if (!r.ok) throw new Error(r.error)
    await engine.whenDone(r.runId)
    expect(foldRun(events)!.status).toBe('passed')
    expect(has('main', 'feat.txt')).toBe(true)
  })
})

describe('repairing a merged result that fails its tests', () => {
  // main gained a file the branch has never seen. Branch alone: passes. Merged: both present: fails.
  const bothPresentFails = `node -e "const f=require('fs');process.exit(f.existsSync('feat.txt')&&f.existsSync('base-only.txt')?1:0)"`
  const isRepair = (r: StepRequest): boolean => r.env.AGENT_SHIP_ROLE === 'Repair'
  beforeEach(() => {
    write('base-only.txt', 'x\n')
    commitAll('main moves on')
  })

  it('lets an agent fix the scratch copy, re-tests, and lands the repaired result - not the failing one', async () => {
    const adapter = new Fake((r) => {
      if (isRepair(r)) {
        fs.rmSync(path.join(r.cwd, 'base-only.txt'))
        write('README.md', 'line one\nline two\nrepaired\n', r.cwd)
      }
      return ok({ result: 'Removed the conflicting file.' })
    })
    const { v, events } = await land({ test: bothPresentFails, adapter })

    expect(v.status).toBe('passed')
    expect(v.nodes.verify.attempts).toBe(2) // failed once, repaired, passed
    expect(v.nodes.repair.state).toBe('passed')
    expect(adapter.reqs).toHaveLength(1)
    // The repair worked in the merge's scratch copy, with edit access, and was told what to weigh.
    const req = adapter.reqs[0]
    expect(req.access).toBe('edit')
    expect(req.cwd).toContain('wt')
    expect(req.prompt).toContain('feat/x')
    expect(req.prompt).toContain('PLAN.md')
    expect(req.prompt).toMatch(/Update a test only when the change deliberately changed/)
    expect(req.prompt).toMatch(/Never delete a test/)
    expect(req.prompt).toContain('A previous check failed') // the failing gate's output is handed over
    // What landed is the REPAIRED result, on top of a real merge commit.
    expect(has('main', 'feat.txt')).toBe(true)
    expect(has('main', 'base-only.txt')).toBe(false)
    expect(git('show', 'main:README.md')).toContain('repaired')
    expect(git('log', '--format=%s', '-3', 'main')).toContain('Repair the merged result')
    expect(git('status', '--porcelain')).toBe('')
    expect(worktreeCount()).toBe(1)
    // The first verify attempt really did fail before anything was repaired.
    const gates = events.filter((e) => e.type === 'gate.result' && e.nodeId === 'verify')
    expect(gates.map((g) => g.type === 'gate.result' && g.pass)).toEqual([false, true])
  })

  it('gives up once the repair has changed nothing twice in a row, without a third test, and main is untouched', async () => {
    const before = git('rev-parse', 'main')
    const adapter = new Fake(() => ok({ result: 'I changed nothing.' }))
    const { v } = await land({ test: bothPresentFails, adapter })
    expect(v.status).toBe('failed')
    expect(v.reason).toMatch(/"Repair the merged result" changed nothing 2 times in a row/)
    expect(v.reason).toMatch(/I changed nothing\./)
    expect(adapter.reqs).toHaveLength(2)
    expect(v.nodes.verify.attempts).toBe(2) // no third test of an unchanged tree
    expect(v.nodes.land.state).toBe('idle')
    expect(git('rev-parse', 'main')).toBe(before)
    expect(worktreeCount()).toBe(1)
  })

  it('gives up after its attempts if the repair changes things but does not help, and main is untouched', async () => {
    const before = git('rev-parse', 'main')
    let n = 0
    const adapter = new Fake((req) => {
      fs.writeFileSync(path.join(req.cwd, `try-${++n}.txt`), 'x')
      return ok({ result: 'I tried something.' })
    })
    const { v } = await land({ test: bothPresentFails, adapter })
    expect(v.status).toBe('failed')
    expect(v.reason).toBe('"Test the merged result" still failed after 3 tries, the most it may try.')
    expect(adapter.reqs).toHaveLength(2) // a repair between each of the three tests
    expect(git('rev-parse', 'main')).toBe(before)
    expect(worktreeCount()).toBe(1)
  })

  it('does not repair when the agent has not been allowed to edit (the checkbox is off): fails at once, as before', async () => {
    const adapter = new Fake()
    const { v } = await land({ test: bothPresentFails, adapter, resolve: false })
    expect(v.status).toBe('failed')
    expect(v.nodes.verify.attempts).toBe(1)
    expect(v.nodes.repair).toBeUndefined()
    expect(adapter.reqs).toHaveLength(0)
  })

  it('has no repair step when there are no tests to fail', () => {
    const bp = buildLandBlueprint({ branch: 'feat/x', base: 'main', testCommand: '', resolveConflicts: true })
    expect(bp.nodes.map((n) => n.id)).toEqual(['start', 'merge', 'land'])
  })

  it('keeps the whole landing under a ceiling that includes every repair attempt', () => {
    const bp = buildLandBlueprint({ branch: 'feat/x', base: 'main', testCommand: 'npm test', resolveConflicts: true, maxUsd: 1 })
    // merge resolver $1 once + repair $1 per loop pass (retry cap 2 => counted 3x) = $4
    expect(usdCeiling(bp)).toBeCloseTo(4)
    expect(unrunnableReasons(bp)).toEqual([])
  })
})

describe('preflight', () => {
  it('refuses a branch that does not exist, before anything is created', async () => {
    const engine = new RunEngine({ adapter: new Fake(), worktreeRoot: path.join(root, 'wt'), emit: () => undefined })
    const bp = buildLandBlueprint({ branch: 'nope', base: 'main', testCommand: '', resolveConflicts: false })
    const r = await engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: '__land__', blueprint: bp, inputs: { branch: 'nope' } })
    expect(r.ok).toBe(false)
    expect(worktreeCount()).toBe(1)
  })

  it('refuses a merge flow with no branch input', async () => {
    const engine = new RunEngine({ adapter: new Fake(), worktreeRoot: path.join(root, 'wt'), emit: () => undefined })
    const bp = fromPattern(PATTERNS[1])
    const r = await engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: 'x', blueprint: bp, inputs: {} })
    expect(r.ok).toBe(false)
  })
})

describe('project dependencies in scratch copies', () => {
  it('links node_modules so tests can run, and removing the copy never deletes the real ones', async () => {
    write('node_modules/dep/index.js', 'module.exports = 1\n')
    // node_modules is untracked in this repo, exactly as in a normal project.
    const { v } = await land({ test: exists('node_modules/dep/index.js') })
    expect(v.status).toBe('passed') // the test could see the dependency
    expect(fs.existsSync(path.join(repo, 'node_modules', 'dep', 'index.js'))).toBe(true) // and it is still there
    expect(has('main', 'node_modules')).toBe(false)
    expect(worktreeCount()).toBe(1)
  })

  for (const rule of ['node_modules', 'node_modules/']) {
    it(`commits an agent's work when the project itself ignores node_modules (${rule})`, async () => {
      // Reported: with node_modules in .gitignore, `git add` refused the exclude
      // pathspec ("The following paths are ignored...") and every Builder failed.
      write('.gitignore', `${rule}\n`)
      commitAll('ignore deps')
      write('node_modules/dep/index.js', 'module.exports = 1\n')
      const events: RunEvent[] = []
      const fake = new Fake((req) => {
        if (req.access === 'edit') fs.writeFileSync(path.join(req.cwd, 'made.txt'), 'x')
        return ok()
      })
      const engine = new RunEngine({ adapter: fake, worktreeRoot: path.join(root, 'wt'), emit: (e) => events.push(e) })
      const bp = fromPattern(PATTERNS[2])
      const gate = bp.nodes.find((n) => n.id === 'tests')!
      if (gate.kind === 'gate') gate.config.command = exists('made.txt')
      const r = await engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: 'f', blueprint: bp, inputs: { task: 't' } })
      if (!r.ok) throw new Error(r.error)
      await engine.whenDone(r.runId)
      const v = foldRun(events)!
      expect(v.status).toBe('passed')
      expect(has(v.branch!, 'made.txt')).toBe(true)
      expect(has(v.branch!, 'node_modules/dep/index.js')).toBe(false)
    })
  }

  it('never commits the linked dependencies into an agent branch', async () => {
    write('node_modules/dep/index.js', 'module.exports = 1\n')
    const events: RunEvent[] = []
    const fake = new Fake((req) => {
      if (req.access === 'edit') fs.writeFileSync(path.join(req.cwd, 'made.txt'), 'x')
      return ok()
    })
    const engine = new RunEngine({ adapter: fake, worktreeRoot: path.join(root, 'wt'), emit: (e) => events.push(e) })
    const bp = fromPattern(PATTERNS[2])
    const gate = bp.nodes.find((n) => n.id === 'tests')!
    if (gate.kind === 'gate') gate.config.command = exists('made.txt')
    const r = await engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: 'f', blueprint: bp, inputs: { task: 't' } })
    if (!r.ok) throw new Error(r.error)
    await engine.whenDone(r.runId)
    const v = foldRun(events)!
    expect(v.status).toBe('passed')
    expect(has(v.branch!, 'made.txt')).toBe(true)
    expect(has(v.branch!, 'node_modules')).toBe(false)
    expect(fs.existsSync(path.join(repo, 'node_modules', 'dep', 'index.js'))).toBe(true)
  })
})
