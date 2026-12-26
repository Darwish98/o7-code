import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkInferred, inferNeeds } from './planDeps'
import { checksState, createPrivateRepo, githubAccess, mergeBlockedReason, syncBase, type Exec } from './pr'
import { PlanRunner, type RunStarter } from './planRunner'
import { parsePlan } from '../../shared/plan/planGraph'
import type { PlanRunState } from '../../shared/plan/planRun'
import { buildTaskBlueprint, LAND_FLOW, PLAN_QA_FLOW, PLAN_TASK_FLOW } from '../../shared/flows/patterns'
import { BASE_MOVED, ENGINE_FULL, RAN_OUT_OF_TIME, type RunEvent } from '../../shared/flows/runs'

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
function fakeEngine(): RunStarter & { started: { runId: string; flowSlug: string; inputs: Record<string, string>; limitUsd?: number; done?: boolean }[]; cancelled: string[]; paused: string[]; resumed: string[]; busy: boolean } {
  let n = 0
  const engine = {
    started: [] as { runId: string; flowSlug: string; inputs: Record<string, string>; limitUsd?: number; done?: boolean }[],
    cancelled: [] as string[],
    paused: [] as string[],
    resumed: [] as string[],
    busy: false,
    start: async (a: { flowSlug: string; inputs: Record<string, string>; limitUsd?: number }) => {
      if (engine.busy) return { ok: false as const, error: ENGINE_FULL }
      const runId = `run-${++n}`
      engine.started.push({ runId, flowSlug: a.flowSlug, inputs: a.inputs, limitUsd: a.limitUsd })
      return { ok: true as const, runId }
    },
    hasRoom: () => !engine.busy,
    cancel: (id: string, suspend?: boolean) => {
      ;(suspend ? engine.paused : engine.cancelled).push(id)
      return true
    },
    resume: async (events: readonly RunEvent[]) => {
      const id = events[0]?.runId
      if (!id) return { ok: false as const, error: 'no' }
      engine.resumed.push(id)
      return { ok: true as const, runId: id }
    }
  }
  return engine
}

const finish = (runId: string, status: 'passed' | 'failed' | 'budget', extra: { branch?: string; reason?: string } = {}): RunEvent =>
  ({ type: 'run.finished', at: 1, runId, status, reason: extra.reason ?? '', branch: extra.branch }) as RunEvent

describe('PlanRunner', () => {
  let dir: string
  let store: string
  let engine: ReturnType<typeof fakeEngine>
  let runner: PlanRunner
  const project = (): { id: string; name: string; path: string } => ({ id: 'p', name: 'demo', path: dir })
  /** What each run's events were, for the runs a test reads back. */
  let events: Record<string, RunEvent[]> = {}
  const make = (exec?: Exec): PlanRunner => new PlanRunner({ dir: store, engine, project: (id) => (id === 'p' ? project() : undefined), readEvents: (id) => events[id] ?? [], emit: () => undefined, timers: false, exec })
  // Fast unless a test is about trying the result out, so the rest finish where the plan does.
  const startPlan = (landVia: 'local' | 'pr' = 'local', quality: 'fast' | 'balanced' | 'best' = 'fast') =>
    runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia, parallel: 2, limitUsd: 10, quality })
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
    events = {}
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
    // Each builder is told which plan tasks it builds, so Agent Ship can tick them if it does not.
    expect(engine.started.map((s) => s.inputs.ids)).toEqual(['1', '5'])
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

  it('keeps the builder’s guesses apart from its handoff, and records how the person settled them', async () => {
    await startPlan()
    const said = ['Built the scaffold.', '', 'GUESS: The home page shows: a welcome line | the list straight away', 'GUESS: no alternative'].join('\n')
    runner.onEvent({ type: 'node.finished', at: 1, runId: 'run-1', nodeId: 'build', attempt: 1, status: 'passed', costUsd: 0.1, tokens: 10, summary: said } as RunEvent)
    const t = runner.get('p')!.tasks[0]
    expect(t.summary).toBe('Built the scaffold.')
    expect(t.guesses).toEqual([{ decision: 'The home page shows', chosen: 'a welcome line', others: ['the list straight away'] }])
    expect(runner.answerGuess('p', t.key, 0, { answer: 'kept', knob: 'A1' })).toBe(true)
    expect(runner.get('p')!.tasks[0].guesses![0]).toMatchObject({ answer: 'kept', knob: 'A1' })
    // Settled once; a guess that is not there is not settled.
    expect(runner.answerGuess('p', t.key, 0, { answer: 'changed' })).toBe(false)
    expect(runner.answerGuess('p', t.key, 5, { answer: 'kept' })).toBe(false)
    // The builder runs again after review and says nothing new: its guesses stay.
    runner.onEvent({ type: 'node.finished', at: 2, runId: 'run-1', nodeId: 'build', attempt: 2, status: 'passed', costUsd: 0.1, tokens: 10, summary: 'Fixed the review notes.' } as RunEvent)
    expect(runner.get('p')!.tasks[0].guesses).toHaveLength(1)
    runner.onEvent(finish('run-1', 'passed', { branch: 'b1' }))
    await settled()
    runner.onEvent(finish(engine.started.at(-1)!.runId, 'passed'))
    await settled()
    const api = engine.started.find((s) => s.inputs.task?.startsWith('API'))!
    expect(api.inputs.handoff).toBe('- 1. Scaffold: Fixed the review notes.')
  })

  it('starts nothing while out of Claude, and Continue tries again what only hit the usage limit', async () => {
    let out: number | null = Date.now() + 3_600_000
    runner = new PlanRunner({ dir: store, engine, project: (id) => (id === 'p' ? project() : undefined), readEvents: (id) => events[id] ?? [], emit: () => undefined, timers: false, buildersOutUntil: () => out })
    await startPlan()
    expect(engine.started).toHaveLength(0)
    expect(runner.get('p')!.tasks.every((t) => t.status === 'waiting')).toBe(true)
    // The limit resets: work starts. One task then fails on the limit, as it would have before the wait existed.
    out = null
    await runner.resume('p')
    expect(engine.started.map((s) => s.inputs.task.split('\n')[0])).toEqual(['Scaffold', 'Docs'])
    runner.onEvent(finish('run-1', 'failed', { reason: "You've hit your session limit · resets 12:20pm (Europe/Stockholm)" }))
    await settled()
    expect(statusOf('1')).toBe('failed')
    await runner.resume('p')
    expect(engine.started.filter((s) => s.inputs.task.startsWith('Scaffold'))).toHaveLength(2)
  })

  it('never starts a task with too little of the limit to build anything', async () => {
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 2, limitUsd: 0.4, quality: 'fast' })
    await settled()
    expect(engine.started).toHaveLength(0)
    expect(runner.get('p')!.status).toBe('budget')
  })

  it('does not start a task with less left than tasks like it cost, and Continue with a higher limit starts it', async () => {
    // The expenses plan of the benchmark (12 Nov 2026) at its $6 limit: $2.94 and $1.74 landed, and the
    // third task was started with $1.32, spent $0.69 and failed. Now it waits for money instead.
    fs.writeFileSync(
      path.join(dir, 'planning', 'PLAN.md'),
      ['Log a line, see your month|slice · Size: L|none', 'Fix mistakes, keep data safe|feature · Size: M|1', 'Any month, at a keystroke|feature · Size: M|1, 2']
        .map((line, i) => {
          const [title, kind, needs] = line.split('|')
          return `- [ ] ${i + 1}. **${title}.**\n      Done when: npm test passes.\n      Kind: ${kind}\n      Needs: ${needs}\n`
        })
        .join('\n')
    )
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 2, limitUsd: 6, quality: 'balanced' })
    const land = async (costUsd: number, branch: string): Promise<void> => {
      const build = engine.started.filter((s) => s.flowSlug === PLAN_TASK_FLOW).at(-1)!
      runner.onEvent({ type: 'node.finished', at: 1, runId: build.runId, nodeId: 'build', attempt: 1, status: 'passed', costUsd, tokens: 10, summary: 'Built.' } as RunEvent)
      runner.onEvent(finish(build.runId, 'passed', { branch }))
      await settled()
      runner.onEvent(finish(engine.started.filter((s) => s.flowSlug === LAND_FLOW).at(-1)!.runId, 'passed'))
      await settled()
    }
    await land(2.94, 'b1')
    await land(1.74, 'b2')
    expect(statusOf('1')).toBe('landed')
    expect(statusOf('2')).toBe('landed')
    expect(engine.started.filter((s) => s.flowSlug === PLAN_TASK_FLOW)).toHaveLength(2)
    expect(statusOf('3')).toBe('waiting')
    expect(runner.get('p')!.status).toBe('budget')
    await runner.resume('p', 10)
    expect(engine.started.at(-1)!.inputs.task).toMatch(/^Any month/)
  })

  it('stops at the limit when a task runs out of money, and Continue with a higher limit tries it again', async () => {
    await startPlan()
    expect(engine.started.every((s) => (s.limitUsd ?? 0) >= 0.5)).toBe(true)
    runner.onEvent({ type: 'node.finished', at: 1, runId: 'run-1', nodeId: 'build', attempt: 1, status: 'failed', costUsd: 9.5, tokens: 1 } as RunEvent)
    runner.onEvent(finish('run-1', 'budget', { reason: '"Builder" hit its dollar limit.' }))
    runner.onEvent(finish('run-2', 'passed', { branch: 'b5' }))
    await settled()
    runner.onEvent(finish(engine.started.find((s) => s.flowSlug === LAND_FLOW)!.runId, 'passed'))
    await settled()
    expect(runner.get('p')!.tasks[0]).toMatchObject({ status: 'failed', outOfMoney: true })
    expect(runner.get('p')!.status).toBe('budget')
    // The same limit buys nothing more.
    const before = engine.started.length
    await runner.resume('p')
    expect(engine.started).toHaveLength(before)
    expect(runner.get('p')!.status).toBe('budget')
    await runner.resume('p', 20)
    expect(runner.get('p')!.limitUsd).toBe(20)
    expect(engine.started.at(-1)!.inputs.task).toMatch(/^Scaffold/)
    expect(runner.get('p')!.status).toBe('running')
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

  it('pausing keeps each task on its own run, and Continue resumes that same run where it stopped', async () => {
    await startPlan()
    runner.stop('p')
    // Paused, not thrown away: the work stays on its branch, and the task keeps its run.
    expect(engine.paused).toEqual(['run-1', 'run-2'])
    expect(engine.cancelled).toEqual([])
    expect(runner.get('p')!.status).toBe('stopped')
    const paused = (id: string): RunEvent[] => [{ type: 'run.started', at: 1, runId: id, projectId: 'p', projectName: 'demo', projectPath: dir, flowSlug: PLAN_TASK_FLOW, blueprint: { nodes: [], edges: [] }, inputs: {}, ceilingUsd: 5 } as unknown as RunEvent, finish(id, 'interrupted' as 'failed')]
    events['run-1'] = paused('run-1')
    events['run-2'] = paused('run-2')
    runner.onEvent(events['run-1'][1])
    expect(statusOf('1')).toBe('running')
    expect(runner.get('p')!.tasks[0].runId).toBe('run-1')
    await runner.resume('p')
    // The same runs go on: nothing new is started, so no task is built twice.
    expect(engine.resumed).toEqual(['run-1', 'run-2'])
    expect(engine.started).toHaveLength(2)
    expect(runner.get('p')!.status).toBe('running')
  })

  it('carries a build that ran out of time on where it stopped, and Try again carries it on too', async () => {
    await startPlan()
    const outOfTime = finish('run-1', 'interrupted' as 'failed', { reason: `"Build" ${RAN_OUT_OF_TIME} (30 minutes).` })
    events['run-1'] = [{ type: 'run.started', at: 1, runId: 'run-1', projectId: 'p', projectName: 'demo', projectPath: dir, flowSlug: PLAN_TASK_FLOW, blueprint: { nodes: [], edges: [] }, inputs: {}, ceilingUsd: 5 } as unknown as RunEvent, outOfTime]
    for (let i = 1; i <= 2; i++) {
      runner.onEvent(outOfTime)
      await settled()
      // The same run goes on, and the rest of the plan never stopped.
      expect(engine.resumed).toHaveLength(i)
      expect(statusOf('1')).toBe('running')
      expect(runner.get('p')!.status).toBe('running')
    }
    runner.onEvent(outOfTime)
    await settled()
    expect(engine.resumed).toHaveLength(2)
    expect(statusOf('1')).toBe('failed')
    expect(runner.get('p')!.tasks[0].reason).toMatch(/Try again carries on/)

    const starts = engine.started.length
    await runner.retry('p', runner.get('p')!.tasks[0].key)
    // Carried on, not built again from zero.
    expect(engine.resumed).toEqual(['run-1', 'run-1', 'run-1'])
    expect(engine.started).toHaveLength(starts)
    expect(statusOf('1')).toBe('running')
    expect(runner.get('p')!.tasks[0].runId).toBe('run-1')
  })

  it('remembers a plan across a restart, waiting for a person to continue', async () => {
    await startPlan()
    const again = make()
    expect(again.get('p')!.status).toBe('interrupted')
    expect(again.get('p')!.tasks).toHaveLength(5)
  })

  it('builds a straight chain in one session, and lands it once', async () => {
    fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), '- [ ] 1. **One.**\n      Needs: none\n\n- [ ] 2. **Two.**\n      Needs: 1\n\n- [ ] 3. **Three.**\n      Needs: 2\n')
    await startPlan()
    expect(engine.started).toHaveLength(1)
    const brief = engine.started[0].inputs.task
    expect(brief.split('\n')[0]).toBe('One, then Two, then Three')
    expect(brief).toContain('Task 3 of 3 (3 in the plan)')
    expect(runner.get('p')!.tasks.map((t) => t.status)).toEqual(['running', 'running', 'running'])
    runner.onEvent(finish('run-1', 'passed', { branch: 'b1' }))
    await settled()
    const lands = engine.started.filter((x) => x.flowSlug === LAND_FLOW)
    expect(lands).toHaveLength(1)
    runner.onEvent(finish(lands[0].runId, 'passed'))
    await settled()
    expect(runner.get('p')!.tasks.map((t) => t.status)).toEqual(['landed', 'landed', 'landed'])
    expect(runner.get('p')!.status).toBe('finished')
  })

  it('builds large tasks apart, even in a chain', async () => {
    const long = 'x'.repeat(1600)
    fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), `- [ ] 1. **One.** ${long}\n      Needs: none\n\n- [ ] 2. **Two.** ${long}\n      Needs: 1\n`)
    await startPlan()
    expect(engine.started.map((x) => x.inputs.task.split('\n')[0])).toEqual(['One'])
    expect(runner.get('p')!.tasks[1].status).toBe('waiting')
  })

  it('gives a group the limits of all its tasks together', async () => {
    fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), '- [ ] 1. **One.**\n      Needs: none\n\n- [ ] 2. **Two.**\n      Needs: 1\n')
    await startPlan()
    const one = buildTaskBlueprint({ tasks: 1 }).nodes.find((n) => n.id === 'build')!
    const two = buildTaskBlueprint({ tasks: 2 }).nodes.find((n) => n.id === 'build')!
    expect(two.budget?.maxUsd).toBe(2 * one.budget!.maxUsd!)
    const review = (n: number): number => buildTaskBlueprint({ tasks: n }).nodes.find((x) => x.id === 'review')!.budget!.maxUsd!
    expect(review(2)).toBeCloseTo(2 * review(1))
  })

  it('can be told to build every task alone', async () => {
    fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), '- [ ] 1. **One.**\n      Needs: none\n\n- [ ] 2. **Two.**\n      Needs: 1\n')
    process.env.AGENT_SHIP_GROUP_TASKS = '0'
    try {
      await startPlan()
    } finally {
      delete process.env.AGENT_SHIP_GROUP_TASKS
    }
    expect(engine.started.map((x) => x.inputs.task.split('\n')[0])).toEqual(['One'])
    expect(runner.get('p')!.tasks[1].status).toBe('waiting')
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
    const github = (state: { pr: Record<string, unknown>; merge?: { code: number; stderr: string }; tested?: string; tip?: string; tipAfterMerge?: string }): Exec & { calls: string[] } => {
      const calls: string[] = []
      const exec = (async (cmd: string, args: string[]) => {
        const line = `${cmd} ${args.join(' ')}`
        calls.push(line)
        const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
        if (line.startsWith('git rev-parse --abbrev-ref')) return ok('main\n')
        if (line.startsWith('git rev-parse refs/heads/b1')) return ok(`${state.tested ?? 'abc'}\n`)
        if (line.startsWith('git remote get-url')) return ok('https://github.com/o/r.git\n')
        if (line.startsWith('git ls-remote')) return state.tip === '' ? { code: 2, stdout: '', stderr: 'unreachable' } : ok(`${state.tip ?? 'tip-1'}	refs/heads/main
`)
        if (line.startsWith('git rev-parse refs/remotes/origin/')) return ok(`${state.tip || 'tip-1'}
`)
        if (line.startsWith('git add') || line.startsWith('git commit') || line.startsWith('git config')) return ok('x')
        if (line.startsWith('git diff --cached')) return { code: 0, stdout: '', stderr: '' }
        if (line.startsWith('gh repo view')) return ok(JSON.stringify({ viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' }, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false }))
        if (line.startsWith('gh pr view b1 ')) return { code: 1, stdout: '', stderr: 'none' }
        if (line.startsWith('gh pr create')) return ok('https://github.com/o/r/pull/7\n')
        if (line.startsWith('gh pr view 7')) return ok(JSON.stringify(state.pr))
        if (line.startsWith('gh pr merge')) {
          if (state.tipAfterMerge) state.tip = state.tipAfterMerge
          return state.merge ?? ok('')
        }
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

    it('never merges without its proof, even when the engine was too full to start it', async () => {
      const exec = github({ pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [] } })
      runner = make(exec)
      await startPlan('pr')
      engine.busy = true
      runner.onEvent(finish('run-1', 'passed', { branch: 'b1' }))
      for (let i = 0; i < 100 && !exec.calls.some((c) => c.startsWith('gh pr create')); i++) await settled()
      await settled()
      await runner.prCheck('p', 'scaffold')
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(false)
      // Once there is room, the proof runs, and only then the merge.
      engine.busy = false
      await runner.retry('p', 'none')
      for (let i = 0; i < 100 && !runner.get('p')!.tasks[0].landRunId; i++) await settled()
      expect(engine.started.find((x) => x.runId === runner.get('p')!.tasks[0].landRunId)?.flowSlug).toBe(LAND_FLOW)
      runner.onEvent(finish(runner.get('p')!.tasks[0].landRunId!, 'passed'))
      for (let i = 0; i < 100 && statusOf('1') !== 'landed'; i++) await settled()
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(true)
    })

    it('stopping during the proof means proving again, not merging', async () => {
      const exec = github({ pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [] } })
      const first = await reachPr(exec)
      runner.stop('p')
      await runner.resume('p')
      for (let i = 0; i < 100 && (!runner.get('p')!.tasks[0].landRunId || runner.get('p')!.tasks[0].landRunId === first); i++) await settled()
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(false)
      expect(runner.get('p')!.tasks[0].landRunId).not.toBe(first)
    })

    it('notices a pull request a person merged while its proof was waiting', async () => {
      const state = { pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [] } as Record<string, unknown> }
      const exec = github(state)
      await reachPr(exec)
      runner.stop('p')
      state.pr = { state: 'MERGED', headRefOid: 'abc', statusCheckRollup: [] }
      await runner.resume('p')
      for (let i = 0; i < 100 && statusOf('1') !== 'landed'; i++) await settled()
      expect(statusOf('1')).toBe('landed')
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(false)
    })

    it('tests again when the base moved after the proof, and only then merges', async () => {
      const state = { pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [] } as Record<string, unknown>, tip: 'tip-1' }
      const exec = github(state)
      const first = await reachPr(exec)
      state.tip = 'tip-2'
      runner.onEvent(finish(first, 'passed'))
      for (let i = 0; i < 100 && (!runner.get('p')!.tasks[0].landRunId || runner.get('p')!.tasks[0].landRunId === first); i++) await settled()
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(false)
      runner.onEvent(finish(runner.get('p')!.tasks[0].landRunId!, 'passed'))
      for (let i = 0; i < 100 && statusOf('1') !== 'landed'; i++) await settled()
      expect(exec.calls.filter((c) => c.startsWith('gh pr merge'))).toHaveLength(1)
    })

    it('tests again when a refused merge turns out to be because the base moved', async () => {
      const state = { pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [] } as Record<string, unknown>, tipAfterMerge: 'tip-2', merge: { code: 1, stderr: 'any wording at all' } as { code: number; stderr: string } | undefined }
      const exec = github(state)
      const first = await reachPr(exec)
      runner.onEvent(finish(first, 'passed'))
      for (let i = 0; i < 100 && (!runner.get('p')!.tasks[0].landRunId || runner.get('p')!.tasks[0].landRunId === first); i++) await settled()
      expect(statusOf('1')).toBe('landing')
    })

    it('does not merge when it cannot tell where the base is', async () => {
      const state = { pr: { state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [] } as Record<string, unknown>, tip: '' }
      const exec = github(state)
      const first = await reachPr(exec)
      runner.onEvent(finish(first, 'passed'))
      await settled()
      await settled()
      expect(exec.calls.some((c) => c.startsWith('gh pr merge'))).toBe(false)
      expect(runner.get('p')!.tasks[0].reason).toContain('Could not reach GitHub')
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
  const scripted = (answers: Record<string, { code: number; stdout?: string; stderr?: string }>): Exec =>
    (async (cmd: string, args: string[]) => {
      const line = `${cmd} ${args.join(' ')}`
      const hit = Object.keys(answers).find((k) => line.startsWith(k))
      return { code: 0, stdout: '', stderr: '', ...(hit ? answers[hit] : {}) }
    }) as Exec

  it('explains each kind of missing access, and how to fix it', async () => {
    const remote = { 'git remote get-url': { code: 0, stdout: 'https://github.com/o/r.git' } }
    expect(await githubAccess('.', scripted({ 'gh --version': { code: 1 } }))).toMatchObject({ ok: false, code: 'no-gh', reason: expect.stringContaining('cli.github.com') })
    expect(await githubAccess('.', scripted({ 'gh auth status': { code: 1 } }))).toMatchObject({ ok: false, code: 'signed-out', reason: expect.stringContaining('gh auth login') })
    expect(await githubAccess('.', scripted({ 'git remote get-url': { code: 1 } }))).toMatchObject({ ok: false, code: 'no-remote' })
    expect(await githubAccess('.', scripted({ ...remote, 'gh repo view': { code: 1 } }))).toMatchObject({ ok: false, code: 'not-github', reason: expect.stringContaining('github.com/o/r') })
    expect(await githubAccess('.', scripted({ ...remote, 'gh repo view': { code: 0, stdout: '{"viewerPermission":"READ"}' } }))).toMatchObject({ ok: false, code: 'read-only', reason: expect.stringContaining('write access') })
  })

  it('reads the default branch and the merge methods the repository allows', async () => {
    const view = { 'git remote get-url': { code: 0, stdout: 'x' }, 'gh repo view': { code: 0, stdout: '{"viewerPermission":"WRITE","defaultBranchRef":{"name":"trunk"},"mergeCommitAllowed":false,"squashMergeAllowed":true}' } }
    expect(await githubAccess('.', scripted(view))).toEqual({ ok: true, defaultBranch: 'trunk', methods: ['squash'] })
  })

  it('a base with local commits catches up without losing them, and a conflict is undone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-sync-'))
    const work = path.join(dir, 'work')
    const bare = path.join(dir, 'remote.git')
    const g = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    fs.mkdirSync(work)
    g(dir, 'init', '-q', '--bare', '-b', 'main', bare)
    g(work, 'init', '-q', '-b', 'main')
    g(work, 'config', 'user.name', 'T')
    g(work, 'config', 'user.email', 't@t')
    g(work, 'config', 'core.autocrlf', 'false')
    fs.writeFileSync(path.join(work, 'plan.md'), 'one\n\n\n\ntwo\n')
    g(work, 'add', '-A')
    g(work, 'commit', '-qm', 'first')
    g(work, 'remote', 'add', 'origin', bare)
    g(work, 'push', '-q', 'origin', 'main')
    // Squashed on the remote: the same content, under a different commit, plus more.
    const other = path.join(dir, 'other')
    g(dir, 'clone', '-q', bare, other)
    g(other, 'config', 'user.name', 'T')
    g(other, 'config', 'user.email', 't@t')
    g(other, 'config', 'core.autocrlf', 'false')
    fs.writeFileSync(path.join(work, 'plan.md'), 'ONE\n\n\n\ntwo\n')
    g(work, 'commit', '-qam', 'Plan approved')
    fs.writeFileSync(path.join(other, 'plan.md'), 'ONE\n\n\n\ntwo\n')
    fs.writeFileSync(path.join(other, 'code.js'), 'x')
    g(other, 'add', '-A')
    g(other, 'commit', '-qm', 'Task (squashed)')
    g(other, 'push', '-q', 'origin', 'main')
    expect(await syncBase(work, 'main')).toEqual({ ok: true })
    expect(fs.existsSync(path.join(work, 'code.js'))).toBe(true)
    expect(g(work, 'log', '--format=%s', '-1')).toBe('Task (squashed)')
    // An edit made during the run survives.
    fs.writeFileSync(path.join(work, 'plan.md'), 'ONE\n\n\n\nTWO\n')
    g(work, 'commit', '-qam', 'Plan edited')
    fs.writeFileSync(path.join(other, 'more.js'), 'y')
    g(other, 'add', '-A')
    g(other, 'commit', '-qm', 'Another task')
    g(other, 'push', '-q', 'origin', 'main')
    expect(await syncBase(work, 'main')).toEqual({ ok: true })
    expect(fs.readFileSync(path.join(work, 'plan.md'), 'utf8')).toContain('TWO')
    expect(fs.existsSync(path.join(work, 'more.js'))).toBe(true)
    // Both sides changed the same line: nothing is guessed, and the local commit is intact.
    const before = g(work, 'rev-parse', 'HEAD')
    g(other, 'pull', '-q', '--rebase', 'origin', 'main')
    fs.writeFileSync(path.join(other, 'plan.md'), 'ONE\n\n\n\nOTHER\n')
    g(other, 'commit', '-qam', 'Conflict')
    g(other, 'push', '-q', 'origin', 'main')
    fs.writeFileSync(path.join(work, 'plan.md'), 'ONE\n\n\n\nMINE\n')
    g(work, 'commit', '-qam', 'Mine')
    const r = await syncBase(work, 'main')
    expect(r.ok).toBe(false)
    expect(g(work, 'log', '--format=%s', '-1')).toBe('Mine')
    // A rebase of the person's own is never touched.
    fs.mkdirSync(path.join(work, '.git', 'rebase-merge'))
    const theirs = await syncBase(work, 'main')
    expect(!theirs.ok && theirs.error).toContain('already in progress')
    expect(fs.existsSync(path.join(work, '.git', 'rebase-merge'))).toBe(true)
    fs.rmSync(path.join(work, '.git', 'rebase-merge'), { recursive: true })
    // Uncommitted edits stop it, rather than ending up hidden in a stash.
    fs.writeFileSync(path.join(work, 'plan.md'), 'uncommitted')
    expect((await syncBase(work, 'main')).ok).toBe(false)
    expect(fs.readFileSync(path.join(work, 'plan.md'), 'utf8')).toBe('uncommitted')
    g(work, 'checkout', '--', 'plan.md')
    expect(g(work, 'rev-parse', 'HEAD~1')).toBe(before)
    expect(g(work, 'status', '--porcelain')).toBe('')
    fs.rmSync(dir, { recursive: true, force: true })
  }, 60_000)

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

describe('PlanRunner, trying the result out', () => {
  let dir: string
  let store: string
  let engine: ReturnType<typeof fakeEngine>
  let runner: PlanRunner
  let events: Record<string, RunEvent[]> = {}
  const settled = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 60))
  }
  /** Committing takes a few git calls: wait for what the look leads to, not a fixed time. */
  const until = async (ok: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50))
  }
  const answer = (runId: string, a: object): void => {
    events[runId] = [{ type: 'node.finished', at: 1, runId, nodeId: 'qa', attempt: 1, status: 'passed', costUsd: 1, tokens: 100, summary: JSON.stringify(a) } as RunEvent]
    runner.onEvent(events[runId][0])
    runner.onEvent(finish(runId, 'passed'))
  }
  /** Builds and lands every task that is waiting, until none is. */
  const landAll = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) {
      const open = engine.started.filter((s) => !s.done && s.flowSlug !== PLAN_QA_FLOW)
      if (!open.length) return
      for (const s of open) {
        s.done = true
        runner.onEvent(finish(s.runId, 'passed', { branch: `b-${s.runId}` }))
        await settled()
      }
    }
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-planqa-'))
    store = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-planqastore-'))
    git(dir, 'init', '-b', 'main')
    git(dir, 'config', 'user.name', 'T')
    git(dir, 'config', 'user.email', 't@t')
    fs.mkdirSync(path.join(dir, 'planning'))
    fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), '- [ ] 1. **Game.** Make it.\n      Needs: none\n')
    git(dir, 'commit', '--allow-empty', '-m', 'first')
    engine = fakeEngine()
    events = {}
    runner = new PlanRunner({ dir: store, engine, project: (id) => (id === 'p' ? { id: 'p', name: 'demo', path: dir } : undefined), readEvents: (id) => events[id] ?? [], emit: () => undefined, timers: false })
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(store, { recursive: true, force: true })
  })

  it('tries the result out once everything landed, then builds the polish it asks for', async () => {
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 2, limitUsd: 20, quality: 'balanced' })
    await landAll()
    const look = engine.started.find((s) => s.flowSlug === PLAN_QA_FLOW)!
    expect(look).toBeTruthy()
    expect(runner.get('p')!.status).toBe('running')
    answer(look.runId, {
      verdict: 'polish',
      scores: { works: 6, looks: 4, feels: 3 },
      summary: 'It works but looks bare.',
      tasks: [
        { title: 'Court and arena', detail: 'Add a floor.', doneWhen: 'a test sees the floor mesh', inApp: 'the hoop stands on a court', kind: 'ui', size: 'M' },
        { title: 'Swish effects', detail: 'Particles on a basket.', doneWhen: 'a test sees the burst', inApp: 'a basket bursts into light', kind: 'polish', size: 'S' }
      ]
    })
    await until(() => runner.get('p')!.qa!.status === 'done' && engine.started.some((s) => s.inputs.task?.startsWith('Court and arena')))
    const plan = fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8')
    expect(plan).toContain('**Court and arena.**')
    expect(plan).toContain('In the app: the hoop stands on a court')
    expect(plan).toMatch(/Swish effects[\s\S]*Needs: 2/)
    expect(git(dir, 'log', '-1', '--format=%s')).toContain('Polish round 1')
    const run = runner.get('p')!
    expect(run.qa).toMatchObject({ round: 1, status: 'done', verdict: 'polish', scores: { works: 6, looks: 4, feels: 3 } })
    expect(run.tasks.map((t) => t.title)).toEqual(['Game', 'Court and arena', 'Swish effects'])
    expect(engine.started.some((s) => s.inputs.task?.startsWith('Court and arena'))).toBe(true)
    // Its cost counts against the limit like any other work.
    expect(run.qa!.spentUsd).toBe(1)

    await landAll()
    const second = engine.started.filter((s) => s.flowSlug === PLAN_QA_FLOW)
    expect(second).toHaveLength(2)
    expect(second[1].inputs.previous).toContain('It works but looks bare.')
    answer(second[1].runId, { verdict: 'ship', scores: { works: 9, looks: 8, feels: 8 }, summary: 'Ready.', tasks: [] })
    await until(() => runner.get('p')!.status === 'finished')
    expect(runner.get('p')!.status).toBe('finished')
  })

  it('records each goal the look checked, and gives each fix its goal', async () => {
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 2, limitUsd: 20, quality: 'balanced' })
    await landAll()
    const look = engine.started.find((s) => s.flowSlug === PLAN_QA_FLOW)!
    expect(look.inputs.focus).toBe('')
    answer(look.runId, {
      verdict: 'polish',
      scores: { works: 5, looks: 6, feels: 6 },
      summary: 'Scores do not save.',
      goals: [
        { id: 'm1', verdict: 'fail', saw: 'The score is gone after a reload' },
        { id: 'D1', verdict: 'pass', saw: 'Dark arena' },
        { id: 'nope', verdict: 'pass', saw: 'x' },
        { id: 'M2', verdict: 'maybe', saw: 'x' }
      ],
      tasks: [{ title: 'Keep the score', detail: 'Save it.', doneWhen: 'a test reloads and sees the score', inApp: 'the score survives a reload', kind: 'feature', size: 'S', goal: 'm1' }]
    })
    await until(() => runner.get('p')!.qa!.status === 'done' && fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8').includes('Keep the score'))
    const qa = runner.get('p')!.qa!
    expect(qa.checks).toEqual({ M1: { verdict: 'fail', saw: 'The score is gone after a reload' }, D1: { verdict: 'pass', saw: 'Dark arena' } })
    expect(qa.checkedLanded!.M1).toHaveLength(1)
    const fix = parsePlan(fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8')).find((t) => t.title === 'Keep the score')!
    expect(fix.covers).toEqual(['M1'])
  })

  it('checks a goal on its own once its tasks land, when asked to', async () => {
    fs.writeFileSync(path.join(dir, 'planning', 'OVERVIEW.md'), '# Game\n\n## Must-haves\n\n1. Shoot hoops\n2. Keep score\n')
    fs.writeFileSync(
      path.join(dir, 'planning', 'PLAN.md'),
      [
        '- [ ] 1. **Game.** Make it.\n      Covers: M1, M2\n      Needs: none',
        '- [ ] 2. **Hoop.** Shooting.\n      Covers: M1\n      Needs: 1',
        '- [ ] 3. **Score.** Count.\n      Covers: M2\n      Needs: 1'
      ].join('\n\n') + '\n'
    )
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 1, limitUsd: 20, quality: 'balanced', checkGoals: true })
    // Two tasks wait on the first, so none is built in one session with another. Land one at a time, until a look starts.
    for (let i = 0; i < 10 && !engine.started.some((s) => s.flowSlug === PLAN_QA_FLOW); i++) {
      const s = engine.started.find((x) => !x.done && x.flowSlug !== PLAN_QA_FLOW)
      if (!s) break
      s.done = true
      runner.onEvent(finish(s.runId, 'passed', { branch: `b-${s.runId}` }))
      await settled()
    }
    const look = engine.started.find((s) => s.flowSlug === PLAN_QA_FLOW)!
    expect(look.inputs.focus).toContain('one goal only: M1')
    expect(look.inputs.maxTasks).toBe('0')
    expect(look.limitUsd).toBeLessThanOrEqual(2)
    expect(runner.get('p')!.goalLook).toEqual({ goal: 'M1', runId: look.runId })
    // It records only the goal it was asked about.
    answer(look.runId, { verdict: 'polish', scores: { works: 8, looks: 7, feels: 7 }, summary: '', goals: [{ id: 'M1', verdict: 'pass', saw: 'A shot goes in' }, { id: 'M2', verdict: 'fail', saw: 'x' }], tasks: [] })
    await until(() => !runner.get('p')!.goalLook)
    expect(runner.get('p')!.qa!.checks).toEqual({ M1: { verdict: 'pass', saw: 'A shot goes in' } })
    expect(runner.get('p')!.goalLooked!.M1).toBeTruthy()
  })

  it('checks the goals only the foundation builds in one look, once it lands', async () => {
    fs.writeFileSync(path.join(dir, 'planning', 'OVERVIEW.md'), '# Game\n\n## Must-haves\n\n1. Shoot hoops\n2. Keep score\n3. Remember the best score\n')
    fs.writeFileSync(path.join(dir, 'planning', 'DIRECTION.md'), '# Game\n\n## Signature moments\n\n1. The net swishes\n')
    fs.writeFileSync(
      path.join(dir, 'planning', 'PLAN.md'),
      [
        '- [ ] 1. **Game.** Make it.\n      Covers: M1, M2, M3, D1\n      Needs: none',
        '- [ ] 2. **Swish.** The net.\n      Covers: D1\n      Needs: 1',
        '- [ ] 3. **Swish sound.** The sound.\n      Covers: D1\n      Needs: 1'
      ].join('\n\n') + '\n'
    )
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 1, limitUsd: 20, quality: 'balanced', checkGoals: true })
    // Two tasks wait on the first, so it is built on its own. Land one at a time, until a look starts.
    for (let i = 0; i < 10 && !engine.started.some((s) => s.flowSlug === PLAN_QA_FLOW); i++) {
      const s = engine.started.find((x) => !x.done && x.flowSlug !== PLAN_QA_FLOW)
      if (!s) break
      s.done = true
      runner.onEvent(finish(s.runId, 'passed', { branch: `b-${s.runId}` }))
      await settled()
    }
    expect(runner.get('p')!.tasks.filter((t) => t.status === 'landed').map((t) => t.id)).toEqual(['1'])
    const looks = engine.started.filter((s) => s.flowSlug === PLAN_QA_FLOW)
    expect(looks).toHaveLength(1)
    expect(looks[0].inputs.focus).toContain('M1, M2, M3')
    expect(looks[0].inputs.focus).not.toContain('D1')
    expect(runner.get('p')!.goalLook).toEqual({ goal: 'M1', runId: looks[0].runId, also: ['M2', 'M3'] })
    answer(looks[0].runId, {
      verdict: 'polish',
      scores: { works: 8, looks: 7, feels: 7 },
      summary: '',
      goals: [
        { id: 'M1', verdict: 'pass', saw: 'A shot goes in' },
        { id: 'M2', verdict: 'pass', saw: 'The score counts' },
        { id: 'M3', verdict: 'fail', saw: 'The best score is gone after a reload' },
        { id: 'D1', verdict: 'pass', saw: 'x' }
      ],
      tasks: []
    })
    await until(() => !runner.get('p')!.goalLook)
    expect(Object.keys(runner.get('p')!.qa!.checks ?? {}).sort()).toEqual(['M1', 'M2', 'M3'])
  })

  describe('Hands-off', () => {
    const game = (): void => {
      // Only the foundation builds M1 and M2, so they are checked together once it lands.
      fs.writeFileSync(path.join(dir, 'planning', 'OVERVIEW.md'), '# Game\n\n## Must-haves\n\n1. Shoot hoops\n2. Keep score\n3. A leaderboard\n')
      fs.writeFileSync(
        path.join(dir, 'planning', 'PLAN.md'),
        ['- [ ] 1. **Game.** Make it.\n      Covers: M1, M2\n      Needs: none', '- [ ] 2. **Board.** Leaders.\n      Covers: M3\n      Needs: 1', '- [ ] 3. **Names.** Who scored.\n      Covers: M3\n      Needs: 1'].join('\n\n') + '\n'
      )
    }
    const landOneByOne = async (stop: () => boolean): Promise<void> => {
      for (let i = 0; i < 12 && !stop(); i++) {
        const s = engine.started.find((x) => !x.done && x.flowSlug !== PLAN_QA_FLOW)
        if (!s) break
        s.done = true
        runner.onEvent(finish(s.runId, 'passed', { branch: `b-${s.runId}` }))
        await settled()
      }
    }

    it('fixes a goal whose check failed, and checks it again once the fix lands', async () => {
      game()
      await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 1, limitUsd: 30, quality: 'balanced', afterBuild: 'auto', checkGoals: true, mode: 'hands-off' })
      await landOneByOne(() => engine.started.some((s) => s.flowSlug === PLAN_QA_FLOW))
      const look = engine.started.find((s) => s.flowSlug === PLAN_QA_FLOW)!
      // The foundation landed first: its goals are looked at together, and a failing one may get a fix.
      expect(look.inputs.maxTasks).toBe('2')
      expect(look.inputs.focus).toContain('give one task that fixes it')
      look.done = true
      answer(look.runId, {
        verdict: 'polish',
        scores: { works: 6, looks: 7, feels: 7 },
        summary: '',
        goals: [
          { id: 'M1', verdict: 'pass', saw: 'A shot goes in' },
          { id: 'M2', verdict: 'fail', saw: 'The score stays at 0' }
        ],
        tasks: [
          { title: 'Count the score', detail: 'Add one per basket.', doneWhen: 'a test scores a basket and sees 1', inApp: 'score a basket', kind: 'feature', size: 'S', goal: 'M2' },
          { title: 'Shinier hoop', detail: 'x', doneWhen: 'x', inApp: 'x', kind: 'ui', size: 'S', goal: 'M1' }
        ]
      })
      await until(() => fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8').includes('Count the score'))
      const plan = parsePlan(fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8'))
      // Only the failed goal gets a fix: a passing goal is left as it is.
      expect(plan.find((t) => t.title === 'Count the score')!.covers).toEqual(['M2'])
      expect(plan.some((t) => t.title === 'Shinier hoop')).toBe(false)
      await until(() => runner.get('p')!.fixTries?.M2 === 1)
      expect(runner.get('p')!.fixTries).toEqual({ M2: 1 })
      // The fix joins the run, to be built like any task, without waiting for the person.
      await until(() => runner.get('p')!.tasks.some((t) => t.title === 'Count the score'))
      expect(runner.get('p')!.tasks.find((t) => t.title === 'Count the score')?.status).toMatch(/waiting|ready|running/)
      await settled()
    })

    it('stops fixing a goal after a few tries, and leaves it for the person', async () => {
      game()
      await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 1, limitUsd: 30, quality: 'balanced', afterBuild: 'auto', checkGoals: true, mode: 'hands-off' })
      // As if every fix it may have were already spent on both goals.
      const r = runner.get('p')!
      ;(runner as unknown as { runs: Map<string, PlanRunState> }).runs.set('p', { ...r, fixTries: { M1: 3, M2: 3 } })
      await landOneByOne(() => engine.started.some((s) => s.flowSlug === PLAN_QA_FLOW))
      const look = engine.started.find((s) => s.flowSlug === PLAN_QA_FLOW)!
      expect(look.inputs.maxTasks).toBe('0')
      expect(look.inputs.focus).toContain('Give no tasks')
    })

    it('sends a finished task’s open guesses to the proxy, and only in Hands-off', async () => {
      const asked: string[] = []
      const withProxy = new PlanRunner({ dir: store, engine, project: (id) => (id === 'p' ? { id: 'p', name: 'demo', path: dir } : undefined), readEvents: (id) => events[id] ?? [], emit: () => undefined, timers: false, onGuesses: (_p, key) => asked.push(key) })
      await withProxy.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 1, limitUsd: 20, quality: 'balanced', mode: 'hands-off' })
      const build = engine.started[0]
      const said = { type: 'node.finished', at: 1, runId: build.runId, nodeId: 'build', attempt: 1, status: 'passed', costUsd: 0.1, tokens: 10, summary: 'Done.\nGUESS: Shots are: aimed with the mouse | aimed with the keys' } as RunEvent
      events[build.runId] = [said]
      withProxy.onEvent(said)
      withProxy.onEvent(finish(build.runId, 'passed', { branch: 'b-1' }))
      await settled()
      expect(asked).toEqual([withProxy.get('p')!.tasks[0].key])
      withProxy.addAnswerSpend('p', 0.05, 900)
      expect(withProxy.get('p')!.answers).toEqual({ spentUsd: 0.05, tokens: 900 })
    })
  })

  it('checks every goal when the person asks, once the run is not building, and builds nothing', async () => {
    fs.writeFileSync(path.join(dir, 'planning', 'OVERVIEW.md'), '# Game\n\n## Must-haves\n\n1. Shoot hoops\n2. Keep score\n')
    fs.writeFileSync(path.join(dir, 'planning', 'DIRECTION.md'), '# Game\n\n## Signature moments\n\n1. The net swishes\n')
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 1, limitUsd: 20, quality: 'fast', afterBuild: 'off' })
    expect(await runner.checkGoalsNow('p')).toEqual({ ok: false, error: expect.stringContaining('still building') })
    await landAll()
    expect(runner.get('p')!.status).toBe('finished')
    expect(await runner.checkGoalsNow('p')).toEqual({ ok: true })
    const look = engine.started.find((s) => s.flowSlug === PLAN_QA_FLOW)!
    expect(look.inputs.focus).toContain('M1, M2, D1')
    expect(look.inputs.maxTasks).toBe('0')
    expect(look.limitUsd).toBe(3)
    expect(await runner.checkGoalsNow('p')).toEqual({ ok: false, error: 'A check is already running.' })
    look.done = true
    answer(look.runId, {
      verdict: 'polish',
      scores: { works: 7, looks: 7, feels: 7 },
      summary: '',
      goals: [
        { id: 'M1', verdict: 'pass', saw: 'A shot goes in' },
        { id: 'M2', verdict: 'fail', saw: 'No score' }
      ],
      tasks: [{ title: 'Count', detail: 'x', doneWhen: 'x', inApp: 'x', kind: 'feature', size: 'S', goal: 'M2' }]
    })
    await until(() => !runner.get('p')!.goalLook)
    const after = runner.get('p')!
    expect(after.qa!.checks).toEqual({ M1: { verdict: 'pass', saw: 'A shot goes in' }, M2: { verdict: 'fail', saw: 'No score' } })
    expect(after.status).toBe('finished')
    expect(fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8')).not.toContain('Count')
  })

  it('Hands-on: a finished task waits for the person to land it', async () => {
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 1, limitUsd: 20, quality: 'fast', afterBuild: 'off', mode: 'hands-on' })
    const build = engine.started[0]
    build.done = true
    runner.onEvent(finish(build.runId, 'passed', { branch: 'b-1' }))
    await settled()
    const task = runner.get('p')!.tasks[0]
    expect(task).toMatchObject({ status: 'landing', waitsForYou: true })
    expect(engine.started.filter((s) => s.flowSlug !== PLAN_QA_FLOW)).toHaveLength(1)
    expect(await runner.approveLanding('p', task.key)).toBe(true)
    await settled()
    expect(engine.started).toHaveLength(2)
    expect(runner.get('p')!.tasks[0].waitsForYou).toBe(false)
  })

  it('never takes a look at Fast', async () => {
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 2, limitUsd: 20, quality: 'fast' })
    await landAll()
    expect(engine.started.some((s) => s.flowSlug === PLAN_QA_FLOW)).toBe(false)
    expect(runner.get('p')!.status).toBe('finished')
  })

  const FIXES = {
    verdict: 'polish',
    scores: { works: 7, looks: 5, feels: 6 },
    summary: 'Works; looks bare.',
    tasks: [
      { title: 'Court and arena', detail: 'Add a floor.', doneWhen: 'a test sees the floor mesh', inApp: 'the hoop stands on a court', kind: 'ui', size: 'M' },
      { title: 'Swish effects', detail: 'Particles on a basket.', doneWhen: 'a test sees the burst', inApp: 'a basket bursts into light', kind: 'polish', size: 'S' },
      { title: 'Crowd noise', detail: 'A cheer on a score.', doneWhen: 'a test hears the cheer', inApp: 'a basket draws a cheer', kind: 'polish', size: 'S' }
    ]
  }

  it('Suggest: the fixes wait for the person, and nothing joins the plan or is built until they pick', async () => {
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 2, limitUsd: 20, quality: 'balanced', afterBuild: 'suggest' })
    await landAll()
    const look = engine.started.find((s) => s.flowSlug === PLAN_QA_FLOW)!
    const before = fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8')
    const commits = git(dir, 'rev-list', '--count', 'HEAD')
    answer(look.runId, FIXES)
    await until(() => runner.get('p')!.qa!.status === 'review')
    await settled()
    const run = runner.get('p')!
    expect(run.qa).toMatchObject({ status: 'review', scores: { works: 7, looks: 5, feels: 6 } })
    expect(run.qa!.suggested!.map((f) => f.title)).toEqual(['Court and arena', 'Swish effects', 'Crowd noise'])
    expect(run.status).toBe('finished')
    expect(fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8')).toBe(before)
    expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe(commits)
    expect(engine.started.filter((s) => s.flowSlug !== PLAN_QA_FLOW && !s.done)).toHaveLength(0)

    // The person picks the first and the last.
    expect(await runner.reviewFixes('p', [0, 2, 7, 'x'])).toEqual({ ok: true })
    await until(() => engine.started.some((s) => s.inputs.task?.startsWith('Court and arena')))
    const plan = fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8')
    expect(plan).toContain('**Court and arena.**')
    expect(plan).toContain('**Crowd noise.**')
    expect(plan).not.toContain('Swish effects')
    expect(plan).toMatch(/Crowd noise[\s\S]*From: try-out 1[\s\S]*Needs: 2/)
    expect(git(dir, 'log', '-1', '--format=%s')).toBe('Polish round 1: 2 of 3 suggested fixes, picked by hand')
    expect(runner.get('p')!.qa).toMatchObject({ status: 'done', suggested: undefined })
    expect(runner.get('p')!.status).toBe('running')

    // Once they land, it looks again, and asks again.
    await landAll()
    const looks = engine.started.filter((s) => s.flowSlug === PLAN_QA_FLOW)
    expect(looks).toHaveLength(2)
    answer(looks[1].runId, FIXES)
    await until(() => runner.get('p')!.qa!.status === 'review')
    // None picked: the plan is done as it stands, and nothing more is looked at.
    expect(await runner.reviewFixes('p', [])).toEqual({ ok: true })
    await landAll()
    expect(runner.get('p')!.status).toBe('finished')
    expect(runner.get('p')!.qa).toMatchObject({ status: 'done', verdict: 'ship' })
    expect(engine.started.filter((s) => s.flowSlug === PLAN_QA_FLOW)).toHaveLength(2)
    expect(await runner.reviewFixes('p', [0])).toMatchObject({ ok: false })
  })

  it('Off: never takes a look, at any quality', async () => {
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 2, limitUsd: 20, quality: 'best', afterBuild: 'off' })
    await landAll()
    expect(engine.started.some((s) => s.flowSlug === PLAN_QA_FLOW)).toBe(false)
    expect(runner.get('p')!.status).toBe('finished')
  })

  it('treats an answer it cannot read as no answer: the product stands as built', async () => {
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 2, limitUsd: 20, quality: 'balanced' })
    await landAll()
    const look = engine.started.find((s) => s.flowSlug === PLAN_QA_FLOW)!
    answer(look.runId, { verdict: 'polish', scores: { works: 'great' }, tasks: [] })
    await until(() => runner.get('p')!.status === 'finished')
    const run = runner.get('p')!
    expect(run.qa!.status).toBe('failed')
    expect(run.status).toBe('finished')
    expect(engine.started.filter((s) => s.flowSlug === PLAN_QA_FLOW)).toHaveLength(1)
  })

  it('starts a builder on the router\'s choice, and records it for the person', async () => {
    fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), '- [ ] 1. **Playable core.** One hoop, one ball.\n      Kind: slice · Size: M\n      Needs: none\n')
    await runner.start({ projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local', parallel: 2, limitUsd: 20, quality: 'balanced' })
    const t = runner.get('p')!.tasks[0]
    expect(t).toMatchObject({ kind: 'slice', model: 'Opus · xhigh', tries: 1 })
  })
})
