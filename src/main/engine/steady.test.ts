// A plan task's build: what happens when the money runs out in the middle, when other work lands meanwhile, and when a
// test fails for a reason that is not the code.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildTaskBlueprint } from '../../shared/flows/patterns'
import { foldRun, type RunEvent, type RunView } from '../../shared/flows/runs'
import type { AgentAdapter, StepRequest, StepResult } from './adapter'
import { RunEngine, type EngineDeps } from './runner'

let root: string
let repo: string
let events: RunEvent[]

const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
const put = (dir: string, rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  fs.writeFileSync(path.join(dir, rel), text)
}
const commitAll = (msg: string): void => void (git('add', '-A'), git('commit', '-q', '-m', msg))

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'steady-test-'))
  repo = path.join(root, 'repo')
  events = []
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@t')
  git('config', 'core.autocrlf', 'false')
  put(repo, 'app.txt', 'start\n')
  put(repo, 'PLAN.md', '- [ ] 1. **Do it.**\n')
  commitAll('init')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))

const ok = (over: Partial<StepResult> = {}): StepResult => ({ ok: true, result: 'done', costUsd: 0.1, tokens: 10, sessionId: 's', budgetExhausted: false, timedOut: false, cancelled: false, ...over })
class Fake implements AgentAdapter {
  reqs: StepRequest[] = []
  constructor(private readonly h: (r: StepRequest, n: number) => StepResult | Promise<StepResult>) {}
  async run(r: StepRequest): Promise<StepResult> {
    if (r.jsonSchema) return ok({ structured: { done: true, reason: 'Good.' } })
    this.reqs.push(r)
    return this.h(r, this.reqs.length)
  }
}
const PASS = `node -e "console.log('Tests  1 passed (1)')"`
const make = (adapter: AgentAdapter, deps: Partial<EngineDeps> = {}): RunEngine => new RunEngine({ adapter, worktreeRoot: path.join(root, 'wt'), emit: (e) => events.push(e), ...deps })
async function build(engine: RunEngine, o: { test?: string; limitUsd?: number; during?: (runId: string) => void } = {}): Promise<RunView> {
  const r = await engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: '__plantask__', blueprint: buildTaskBlueprint({}), limitUsd: o.limitUsd, inputs: { plan: 'PLAN.md', base: 'main', test: o.test ?? PASS, task: 'Do it', handoff: '', ids: '1' } })
  if (!r.ok) throw new Error(r.error)
  o.during?.(r.runId)
  await engine.whenDone(r.runId)
  return foldRun(events)!
}

describe('money', () => {
  it('a builder at its own limit carries on in the same session while the run has money', async () => {
    const fake = new Fake((r, n) => (put(r.cwd, 'app.txt', `part ${n}\n`), n === 1 ? ok({ ok: false, budgetExhausted: true, costUsd: r.maxUsd }) : ok()))
    const v = await build(make(fake), { limitUsd: 40 })
    expect(v.status).toBe('passed')
    expect(fake.reqs).toHaveLength(2)
    expect(fake.reqs[1]).toMatchObject({ resume: true, sessionId: fake.reqs[0].sessionId })
    expect(fake.reqs[1].prompt).toMatch(/Carry on exactly where you left off/)
  })

  it('a run at its limit gets more from whoever set it, and says so', async () => {
    const fake = new Fake((r, n) => (put(r.cwd, 'app.txt', `part ${n}\n`), n === 1 ? ok({ ok: false, budgetExhausted: true, costUsd: r.maxUsd }) : ok()))
    const asked: number[] = []
    const v = await build(make(fake, { moreMoney: (_id, need) => (asked.push(need), need) }), { limitUsd: 1 })
    expect(v.status).toBe('passed')
    expect(asked.length).toBeGreaterThan(0)
    expect(v.ceilingUsd).toBeGreaterThan(1)
  })

  it('raising the limit while it runs is enough for it to go on', async () => {
    let engine!: RunEngine
    let id = ''
    const fake = new Fake(async (r, n) => {
      put(r.cwd, 'app.txt', `part ${n}\n`)
      if (n > 1) return ok()
      while (!id) await new Promise((done) => setTimeout(done, 5))
      expect(engine.setLimit(id, 20)).toBe(true)
      return ok({ ok: false, budgetExhausted: true, costUsd: r.maxUsd })
    })
    engine = make(fake)
    const v = await build(engine, { limitUsd: 1, during: (runId) => (id = runId) })
    expect(v.status).toBe('passed')
    expect(v.ceilingUsd).toBe(20)
    expect(engine.setLimit(id, 30)).toBe(false) // over
  })

  it('stopped at its limit, it carries on with a higher one: same session, same work', async () => {
    const fake = new Fake((r, n) => {
      if (n === 1) {
        put(r.cwd, 'half.txt', 'half\n')
        return ok({ ok: false, budgetExhausted: true, costUsd: 1 })
      }
      expect(fs.existsSync(path.join(r.cwd, 'half.txt'))).toBe(true)
      put(r.cwd, 'app.txt', 'whole\n')
      return ok()
    })
    const engine = make(fake)
    const v = await build(engine, { limitUsd: 1 })
    expect(v.status).toBe('budget')
    expect(await engine.resume(events)).toMatchObject({ ok: false }) // no more money, no more work
    const r = await engine.resume(events, 12)
    expect(r.ok).toBe(true)
    await engine.whenDone(v.runId)
    const after = foldRun(events)!
    expect(after.status).toBe('passed')
    expect(after.ceilingUsd).toBe(12)
    expect(fake.reqs[1]).toMatchObject({ resume: true, sessionId: fake.reqs[0].sessionId })
  })
})

describe('other work landing while it builds', () => {
  const landElsewhere = (rel: string, text: string): void => (put(repo, rel, text), commitAll(`other: ${rel}`))

  it('is merged into the branch before its tests, for free when nothing conflicts', async () => {
    const fake = new Fake((r) => (put(r.cwd, 'mine.txt', 'mine\n'), landElsewhere('theirs.txt', 'theirs\n'), ok()))
    const v = await build(make(fake), { test: `node -e "if(!require('fs').existsSync('theirs.txt'))process.exit(1);console.log('Tests  1 passed (1)')"` })
    expect(v.status).toBe('passed')
    expect(fake.reqs).toHaveLength(1)
    expect(v.nodes.tests.attempts).toBe(1)
  })

  it('a conflict goes to the builder that knows its own change, and is not a failed test', async () => {
    const fake = new Fake((r, n) => {
      if (n === 1) {
        put(r.cwd, 'app.txt', 'mine\n')
        landElsewhere('app.txt', 'theirs\n')
        return ok({ result: 'Changed app.txt.' })
      }
      expect(fs.readFileSync(path.join(r.cwd, 'app.txt'), 'utf8')).toContain('<<<<<<<')
      put(r.cwd, 'app.txt', 'mine and theirs\n')
      return ok({ result: 'Both kept.' })
    })
    const v = await build(make(fake))
    expect(v.status).toBe('passed')
    expect(fake.reqs[1].resume).toBe(true)
    expect(fake.reqs[1].prompt).toMatch(/Other work landed on "main"/)
    expect(fake.reqs[1].prompt).toMatch(/- app\.txt/)
    expect(git('show', `${v.branch}:app.txt`)).toBe('mine and theirs')
    // The branch now holds the base: landing it cannot conflict.
    expect(git('merge-base', v.branch!, 'main')).toBe(git('rev-parse', 'main'))
    expect(events.some((e) => e.type === 'gate.result' && e.uncounted === 'catch-up')).toBe(true)
  })

  it('markers are never committed: a builder that cannot settle it leaves the merge for landing', async () => {
    const fake = new Fake((r, n) => {
      if (n === 1) {
        put(r.cwd, 'app.txt', 'mine\n')
        landElsewhere('app.txt', 'theirs\n')
      }
      return ok({ result: 'I did not manage.' })
    })
    const v = await build(make(fake))
    expect(v.status).toBe('passed')
    expect(git('show', `${v.branch}:app.txt`)).toBe('mine')
    expect(git('log', '--format=%s', `main..${v.branch}`)).not.toMatch(/Merge/)
  })
})

describe('tests that fail for another reason than the code', () => {
  it('a flaky one is run once more, and nobody is paid to look at it', async () => {
    const flag = path.join(root, 'ran').replace(/\\/g, '/')
    const fake = new Fake((r) => (put(r.cwd, 'app.txt', 'mine\n'), ok()))
    const v = await build(make(fake), { test: `node -e "const f=require('fs');if(!f.existsSync('${flag}')){f.writeFileSync('${flag}','');process.exit(1)}console.log('Tests  1 passed (1)')"` })
    expect(v.status).toBe('passed')
    expect(fake.reqs).toHaveLength(1)
    expect(v.nodes.tests.detail).toMatch(/Passed the second time/)
  })

  it('packages that cannot be installed stop it with that reason, before any repair', async () => {
    put(repo, 'package.json', '{"name":"x","dependencies":{"left-pad":"1.3.0"}}')
    commitAll('package')
    const fake = new Fake((r) => (put(r.cwd, 'app.txt', 'mine\n'), ok()))
    const install = async (): Promise<{ ok: false; output: string }> => ({ ok: false, output: 'npm error code ENOTEMPTY\nnpm error ENOTEMPTY: directory not empty, rmdir node_modules/vite' })
    const v = await build(make(fake, { install, againMs: [1, 1] }))
    expect(v.status).toBe('failed')
    expect(v.reason).toMatch(/packages could not be installed on this computer/)
    expect(fake.reqs).toHaveLength(1)
  })

  it('two tasks of one project never run their tests at the same time', async () => {
    const log = path.join(root, 'log.txt').replace(/\\/g, '/')
    const test = `node -e "const f=require('fs');f.appendFileSync('${log}','<');setTimeout(()=>{f.appendFileSync('${log}','>');console.log('Tests  1 passed (1)')},400)"`
    let n = 0
    const engine = make(new Fake((r) => (put(r.cwd, `f${++n}.txt`, `${n}\n`), ok())))
    const start = () => engine.start({ projectId: 'p', projectName: 'repo', projectPath: repo, flowSlug: '__plantask__', blueprint: buildTaskBlueprint({}), inputs: { plan: 'PLAN.md', base: 'main', test, task: 'Do it', handoff: '', ids: '1' } })
    const runs = await Promise.all([start(), start()])
    await Promise.all(runs.map((r) => (r.ok ? engine.whenDone(r.runId) : undefined)))
    expect(fs.readFileSync(log, 'utf8')).toBe('<><>')
  })
})
