import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkInferred, inferNeeds } from './planDeps'
import { checksState, createPrivateRepo, mergeBlockedReason, type Exec } from './pr'
import { PlanRunner, type RunStarter } from './planRunner'
import { parsePlan } from '../shared/planGraph'
import { LAND_FLOW, PLAN_TASK_FLOW } from '../shared/patterns'
import { BASE_MOVED, ENGINE_FULL, type RunEvent } from '../shared/runs'

const PLAN = `# Plan

- [ ] 1. **Scaffold.**
      Done when: it runs.
      Needs: none

- [ ] 2. **API.**
      Needs: 1

- [ ] 3. **UI.**
      Needs: 1

- [ ] 4. **Wire up.**
      Needs: 2, 3

- [ ] 5. **Docs.**
      Needs: none
`

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

/** A stand-in for the engine: records what was started; tests finish runs by hand. */
function fakeEngine(): RunStarter & { started: { runId: string; flowSlug: string; inputs: Record<string, string> }[]; cancelled: string[]; busy: boolean } {
  let n = 0
  const engine = {
    started: [] as { runId: string; flowSlug: string; inputs: Record<string, string> }[],
    cancelled: [] as string[],
    busy: false,
    start: async (a: { flowSlug: string; inputs: Record<string, string> }) => {
      if (engine.busy) return { ok: false as const, error: ENGINE_FULL }
      const runId = `run-${++n}`
      engine.started.push({ runId, flowSlug: a.flowSlug, inputs: a.inputs })
      return { ok: true as const, runId }
    },
    cancel: (id: string) => {
      engine.cancelled.push(id)
      return true
    },
    resume: async () => ({ ok: false as const, error: 'no' })
  }
  return engine
}

const finish = (runId: string, status: 'passed' | 'failed', extra: { branch?: string; reason?: string } = {}): RunEvent =>
  ({ type: 'run.finished', at: 1, runId, status, reason: extra.reason ?? '', branch: extra.branch }) as RunEvent

describe('PlanRunner', () => {
  let dir: string
  let store: string
  let engine: ReturnType<typeof fakeEngine>
  let runner: PlanRunner
  const project = (): { id: string; name: string; path: string } => ({ id: 'p', name: 'demo', path: dir })
  const make = (exec?: Exec): PlanRunner => new PlanRunner({ dir: store, engine, project: (id) => (id === 'p' ? project() : undefined), readEvents: () => [], emit: () => undefined, timers: false, exec })
  const startPlan = (landVia: 'local' | 'pr' = 'local') => runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia, parallel: 2, limitUsd: 10 })
  const statusOf = (id: string) => runner.get('p')!.tasks.find((t) => t.id === id)!.status
  const settled = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 60))
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-planrun-'))
    store = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-planstore-'))
    git(dir, 'init', '-b', 'main')
    git(dir, 'config', 'user.name', 'T')
    git(dir, 'config', 'user.email', 't@t')
    fs.mkdirSync(path.join(dir, 'planning'))
    fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), PLAN)
    git(dir, 'commit', '--allow-empty', '-m', 'first')
    engine = fakeEngine()
    runner = make()
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(store, { recursive: true, force: true })
  })

  it('creates every task, commits the plan, and starts independent tasks together', async () => {
    const r = await startPlan()
    expect(r.ok).toBe(true)
    expect(runner.get('p')!.tasks).toHaveLength(5)
    expect(git(dir, 'log', '-1', '--format=%s')).toBe('Plan approved')
    expect(engine.started.map((s) => s.inputs.task.split('\n')[0])).toEqual(['Scaffold', 'Docs'])
    expect(engine.started.every((s) => s.flowSlug === PLAN_TASK_FLOW)).toBe(true)
    expect(statusOf('2')).toBe('waiting')
  })

  it('gives a builder only its own task, plus one line per dependency', async () => {
    await startPlan()
    expect(engine.started[0].inputs.task).not.toContain('API')
    runner.onEvent({ type: 'node.finished', at: 1, runId: 'run-1', nodeId: 'build', attempt: 1, status: 'passed', costUsd: 0.1, tokens: 10, summary: 'Built the scaffold.' } as RunEvent)
    runner.onEvent(finish('run-1', 'passed', { branch: 'b1' }))
    await settled()
    runner.onEvent(finish(engine.started.at(-1)!.runId, 'passed'))
    await settled()
    const api = engine.started.find((s) => s.inputs.task?.startsWith('API'))!
    expect(api.inputs.handoff).toBe('- 1. Scaffold: Built the scaffold.')
  })

  it('lands one at a time, and only then starts what depended on it', async () => {
    await startPlan()
    runner.onEvent(finish('run-1', 'passed', { branch: 'b1' }))
    runner.onEvent(finish('run-2', 'passed', { branch: 'b5' }))
    await settled()
    const lands = engine.started.filter((s) => s.flowSlug === LAND_FLOW)
    expect(lands.map((s) => s.inputs.branch)).toEqual(['b1'])
    expect(statusOf('2')).toBe('waiting')
    runner.onEvent(finish(lands[0].runId, 'passed'))
    await settled()
    expect(statusOf('1')).toBe('landed')
    expect(engine.started.filter((s) => s.flowSlug === LAND_FLOW).map((s) => s.inputs.branch)).toEqual(['b1', 'b5'])
    expect(engine.started.some((s) => s.inputs.task?.startsWith('API'))).toBe(true)
    expect(engine.started.some((s) => s.inputs.task?.startsWith('Wire up'))).toBe(false)
  })

  it('tries a landing again when the base moved under it', async () => {
    await startPlan()
    runner.onEvent(finish('run-1', 'passed', { branch: 'b1' }))
    await settled()
    const land = engine.started.at(-1)!
    runner.onEvent(finish(land.runId, 'failed', { reason: `main ${BASE_MOVED}, so it was left alone.` }))
    await settled()
    expect(statusOf('1')).toBe('landing')
    expect(engine.started.at(-1)!.runId).not.toBe(land.runId)
  })

  it('blocks what depends on a failed task, and keeps the rest going', async () => {
    await startPlan()
    runner.onEvent(finish('run-1', 'failed', { reason: 'Tests never passed.' }))
    await settled()
    expect(statusOf('1')).toBe('failed')
    expect(statusOf('2')).toBe('blocked')
    expect(statusOf('4')).toBe('blocked')
    expect(runner.get('p')!.tasks.find((t) => t.id === '2')!.reason).toBe('Blocked by 1. Scaffold')
    expect(statusOf('5')).toBe('running')
  })

  it('retries a failed task and releases what it held up', async () => {
    await startPlan()
    runner.onEvent(finish('run-1', 'failed'))
    await settled()
    await runner.retry('p', 'scaffold')
    expect(statusOf('1')).toBe('running')
    expect(statusOf('2')).toBe('waiting')
  })

  it('waits for room when the engine is full, instead of failing the task', async () => {
    engine.busy = true
    await startPlan()
    expect(statusOf('1')).toBe('waiting')
  })

  it('refuses a plan with a loop, and starts nothing', async () => {
    fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), '- [ ] 1. **A.**\n      Needs: 2\n\n- [ ] 2. **B.**\n      Needs: 1\n')
    const r = await startPlan()
    expect(r).toMatchObject({ ok: false })
    expect(!r.ok && r.error).toContain('wait for each other')
    expect(engine.started).toEqual([])
  })

  it('refuses when the project is on another branch', async () => {
    git(dir, 'checkout', '-q', '-b', 'other')
    const r = await startPlan()
    expect(!r.ok && r.error).toContain('Switch this project to main')
  })

  it('edits to a running plan never duplicate tasks', async () => {
    await startPlan()
    const file = path.join(dir, 'planning', 'PLAN.md')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('**API.**', '**Backend.**'))
    await runner.planEdited('p')
    expect(runner.get('p')!.tasks).toHaveLength(5)
    expect(runner.get('p')!.tasks[1].title).toBe('Backend')
    expect(git(dir, 'log', '-1', '--format=%s')).toBe('Plan edited')
  })

  it('stop cancels what is running; continue picks the work up', async () => {
    await startPlan()
    runner.stop('p')
    expect(engine.cancelled).toEqual(['run-1', 'run-2'])
    expect(runner.get('p')!.status).toBe('stopped')
    runner.onEvent(finish('run-1', 'failed'))
    expect(statusOf('1')).toBe('waiting')
    await runner.resume('p')
    expect(statusOf('1')).toBe('running')
  })

  it('remembers a plan across a restart, waiting for a person to continue', async () => {
    await startPlan()
    const again = make()
    expect(again.get('p')!.status).toBe('interrupted')
    expect(again.get('p')!.tasks).toHaveLength(5)
  })

  it('lands nothing once stopped', async () => {
    await startPlan()
    runner.onEvent(finish('run-1', 'passed', { branch: 'b1' }))
    runner.stop('p')
    await settled()
    expect(engine.started.some((x) => x.flowSlug === LAND_FLOW && !engine.cancelled.includes(x.runId))).toBe(false)
  })

  it('counts cost from run events', async () => {
    await startPlan()
    runner.onEvent({ type: 'gate.result', at: 1, runId: 'run-1', nodeId: 'review', attempt: 1, pass: true, by: 'agent', detail: 'ok', costUsd: 0.25, tokens: 100 } as RunEvent)
    expect(runner.get('p')!.tasks[0]).toMatchObject({ costUsd: 0.25, tokens: 100 })
  })

  describe('through a pull request', () => {
    /** A scripted gh and git: records every command, so what it never runs can be asserted too. */
    const github = (state: { pr: Record<string, unknown>; merge?: { code: number; stderr: string }; tested?: string }): Exec & { calls: string[] } => {
      const calls: string[] = []
      const exec = (async (cmd: string, args: string[]) => {
        const line = `${cmd} ${args.join(' ')}`
        calls.push(line)
        const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
        if (line.startsWith('git rev-parse --abbrev-ref')) return ok('main\n')
        if (line.startsWith('git rev-parse refs/heads/b1')) return ok(`${state.tested ?? 'abc'}\n`)
        if (line.startsWith('git remote get-url')) return ok('https://github.com/o/r.git\n')
        if (line.startsWith('git add') || line.startsWith('git commit') || line.startsWith('git config')) return ok('x')
        if (line.startsWith('git diff --cached')) return { code: 0, stdout: '', stderr: '' }
        if (line.startsWith('gh repo view')) return ok(JSON.stringify({ viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' }, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false }))
        if (line.startsWith('gh pr view b1 ')) return { code: 1, stdout: '', stderr: 'none' }
        if (line.startsWith('gh pr create')) return ok('https://github.com/o/r/pull/7\n')
        if (line.startsWith('gh pr view 7')) return ok(JSON.stringify(state.pr))
        if (line.startsWith('gh pr merge')) return state.merge ?? ok('')
        return ok('')
      }) as unknown as Exec & { calls: string[] }
      exec.calls = calls
      return exec
    }

    const reachPr = async (exec: Exec): Promise<string> => {
      runner = make(exec)
      await startPlan('pr')
      runner.onEvent(finish('run-1', 'passed', { branch: 'b1' }))
      for (let i = 0; i < 100 && !runner.get('p')!.tasks[0].landRunId; i++) await settled()
      return runner.get('p')!.tasks[0].landRunId!
    }

    it('opens the PR, proves the merged result, then merges only the tested commit', async () => {
      const exec = github({ pr: { state: 'OPEN', headRefOid: 'abc', reviewDecision: '', mergeable: 'MERGEABLE', statusCheckRollup: [] } })
      const prove = await reachPr(exec)
      expect(exec.calls.some((c) => c.startsWith('gh pr create --base main --head b1'))).toBe(true)
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(false)
      runner.onEvent(finish(prove, 'passed'))
      await settled()
      expect(exec.calls).toContain('gh pr merge 7 --merge --match-head-commit abc')
      expect(statusOf('1')).toBe('landed')
    })

    it('refuses to merge a commit that was not the one tested', async () => {
      const exec = github({ pr: { state: 'OPEN', headRefOid: 'pushed-later', statusCheckRollup: [] } })
      const proved = await reachPr(exec)
      runner.onEvent(finish(proved, 'passed'))
      await settled()
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(false)
      expect(statusOf('1')).toBe('attention')
      expect(runner.get('p')!.tasks[0].reason).toContain('changed after it was tested')
    })

    it('never forces a merge or a push', async () => {
      const exec = github({ pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [] } })
      const proved = await reachPr(exec)
      runner.onEvent(finish(proved, 'passed'))
      await settled()
      expect(exec.calls.join('\n')).not.toMatch(/--admin|--force|-f\b/)
    })

    it('waits while GitHub checks run, and stops when they fail', async () => {
      const state = { pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [{ status: 'IN_PROGRESS' }] } as Record<string, unknown> }
      const exec = github(state)
      const proved = await reachPr(exec)
      runner.onEvent(finish(proved, 'passed'))
      await settled()
      expect(statusOf('1')).toBe('landing')
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(false)
      state.pr = { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [{ conclusion: 'FAILURE' }] }
      await runner.prCheck('p', 'scaffold')
      expect(statusOf('1')).toBe('attention')
    })

    it('keeps looking while checks run, and merges by itself once they pass', async () => {
      const state = { pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [{ status: 'IN_PROGRESS' }] } as Record<string, unknown> }
      const exec = github(state)
      runner = new PlanRunner({ dir: store, engine, project: (id) => (id === 'p' ? project() : undefined), readEvents: () => [], emit: () => undefined, exec, pollMs: 20 })
      await startPlan('pr')
      runner.onEvent(finish('run-1', 'passed', { branch: 'b1' }))
      for (let i = 0; i < 100 && !runner.get('p')!.tasks[0].landRunId; i++) await settled()
      const proved = runner.get('p')!.tasks[0].landRunId!
      runner.onEvent(finish(proved, 'passed'))
      await settled()
      expect(statusOf('1')).toBe('landing')
      state.pr = { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [{ conclusion: 'SUCCESS' }] }
      for (let i = 0; i < 50 && statusOf('1') !== 'landed'; i++) await settled()
      expect(statusOf('1')).toBe('landed')
      runner.stop('p')
    })

    it('posts the review once, and it survives a restart', async () => {
      const state = { pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [] } as Record<string, unknown>, merge: { code: 1, stderr: 'no' } }
      const exec = github(state)
      const proved = await reachPr(exec)
      runner.onEvent({ type: 'gate.result', at: 1, runId: 'run-1', nodeId: 'review', attempt: 1, pass: true, by: 'agent', detail: 'Looks right.' } as RunEvent)
      runner = make(exec)
      await runner.resume('p').catch(() => undefined)
      runner.onEvent(finish(proved, 'passed'))
      await settled()
      await runner.prCheck('p', 'scaffold')
      expect(exec.calls.filter((c) => c.startsWith('gh pr comment')).length).toBe(1)
    })

    it('reports branch protection to the person, and picks up once approved', async () => {
      const state = {
        pr: { state: 'OPEN', headRefOid: 'abc', reviewDecision: 'REVIEW_REQUIRED', statusCheckRollup: [] } as Record<string, unknown>,
        merge: { code: 1, stderr: 'the base branch policy prohibits the merge' } as { code: number; stderr: string } | undefined
      }
      const exec = github(state)
      const proved = await reachPr(exec)
      runner.onEvent(finish(proved, 'passed'))
      await settled()
      expect(statusOf('1')).toBe('attention')
      expect(runner.get('p')!.tasks[0].reason).toContain('approving review')
      state.pr = { state: 'MERGED', headRefOid: 'abc', statusCheckRollup: [] }
      await runner.prCheck('p', 'scaffold')
      await settled()
      expect(statusOf('1')).toBe('landed')
    })

    it('does not open a PR when the merged result fails', async () => {
      const exec = github({ pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [] } })
      const proved = await reachPr(exec)
      runner.onEvent(finish(proved, 'failed', { reason: 'tests failed' }))
      await settled()
      expect(statusOf('1')).toBe('failed')
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(false)
    })

    it('explains missing access before starting anything', async () => {
      const exec = (async (cmd: string, args: string[]) => {
        if (cmd === 'git' && args[0] === 'rev-parse') return { code: 0, stdout: 'main\n', stderr: '' }
        if (cmd === 'git' && args[0] === 'remote') return { code: 1, stdout: '', stderr: '' }
        return { code: 0, stdout: '', stderr: '' }
      }) as Exec
      runner = make(exec)
      const r = await startPlan('pr')
      expect(!r.ok && r.error).toContain('no GitHub repository')
      expect(engine.started).toEqual([])
    })
  })
})

describe('inferring dependencies', () => {
  const tasks = parsePlan('- [ ] 1. **A.**\n\n- [ ] 2. **B.**\n\n- [ ] 3. **C.**\n')
  const adapter = (structured: unknown, ok = true) => ({ run: async () => ({ ok, structured, result: '', costUsd: 0.01, tokens: 5, sessionId: 's', budgetExhausted: false, timedOut: false, cancelled: false }) })

  it('keeps only real ids and no self-dependency', () => {
    expect(checkInferred({ tasks: [{ id: '2', needs: ['1', '2', '9'] }] }, tasks)).toEqual({ 2: ['1'] })
  })

  it('rejects an answer with a loop', () => {
    expect(checkInferred({ tasks: [{ id: '1', needs: ['2'] }, { id: '2', needs: ['1'] }] }, tasks)).toBeNull()
  })

  it('rejects nonsense', () => {
    expect(checkInferred('hello', tasks)).toBeNull()
    expect(checkInferred({ tasks: 'x' }, tasks)).toBeNull()
  })

  it('uses the answer, reading a skipped task in file order', async () => {
    const r = await inferNeeds(adapter({ tasks: [{ id: '1', needs: [] }, { id: '2', needs: [] }] }), '.', tasks)
    expect(r).toMatchObject({ inferred: true, needs: { 1: [], 2: [], 3: ['2'] } })
  })

  it('falls back to file order when the call fails', async () => {
    const r = await inferNeeds(adapter(null, false), '.', tasks)
    expect(r).toMatchObject({ inferred: false, needs: { 1: [], 2: ['1'], 3: ['2'] } })
  })

  it('spends nothing when every task already says', async () => {
    const said = parsePlan('- [ ] 1. **A.**\n      Needs: none\n')
    const r = await inferNeeds({ run: async () => { throw new Error('should not be called') } }, '.', said)
    expect(r.costUsd).toBe(0)
  })
})

describe('reading GitHub', () => {
  it('never lets a repository name be read as a flag', async () => {
    const exec = (async () => ({ code: 0, stdout: 'https://github.com/a/b', stderr: '' })) as Exec
    expect((await createPrivateRepo('.', '--public', exec)).ok).toBe(false)
    expect((await createPrivateRepo('.', '../evil', exec)).ok).toBe(false)
    expect((await createPrivateRepo('.', 'my-app.v2', exec)).ok).toBe(true)
  })

  it('reduces check rows to one verdict', () => {
    expect(checksState([])).toBe('none')
    expect(checksState([{ conclusion: 'SUCCESS' }, { state: 'SUCCESS' }])).toBe('passed')
    expect(checksState([{ conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS' }])).toBe('pending')
    expect(checksState([{ conclusion: 'FAILURE' }, { status: 'IN_PROGRESS' }])).toBe('failed')
  })

  it('explains a refused merge in a person\'s terms', () => {
    const base = { state: 'OPEN' as const, checks: 'none' as const, headSha: 'a', reviewDecision: '', mergeable: '' }
    expect(mergeBlockedReason({ ...base, reviewDecision: 'REVIEW_REQUIRED' }, 'x')).toContain('approving review')
    expect(mergeBlockedReason({ ...base, mergeable: 'CONFLICTING' }, 'x')).toContain('Conflicts')
    expect(mergeBlockedReason(base, 'boom')).toContain('boom')
  })
})
