// Runs an approved plan: starts each task once everything it needs has landed,
// builds independent tasks in parallel, and lands finished ones one at a time.
// The rules live in shared/planRun.ts; this owns the side effects: engine runs,
// GitHub, and remembering where things stand across a restart.
import fs from 'node:fs'
import path from 'node:path'
import { commitPaths } from './projectSetup'
import * as prs from './pr'
import type { Exec, MergeMethod } from './pr'
import { BASE_MOVED, ENGINE_FULL, foldRun, type RunEvent } from '../shared/runs'
import { buildLandBlueprint, buildTaskBlueprint, LAND_FLOW, PLAN_TASK_FLOW, PLANNING_DIR } from '../shared/patterns'
import type { Blueprint } from '../shared/schema'
import { analyzeGraph, normalizePlan, parsePlan, taskBrief, type PlanTask } from '../shared/planGraph'
import { chainFrom, followGroups, handoffFor, initialRun, isLead, MIN_START_USD, nextToLand, overallStatus, readyToStart, retryTask, settle, spentOf, syncPlan, type LandVia, type PlanRunState, type TaskRun } from '../shared/planRun'

const CHECK_POLL_MS = 30_000
const RETRY_START_MS = 15_000
/** About three short tasks' worth of plan text: more than that, and they are built apart. */
const GROUP_TEXT_CHARS = 2_400
const MAX_LAND_ATTEMPTS = 3

export interface RunStarter {
  start(a: { limitUsd?: number; projectId: string; projectName: string; projectPath: string; flowSlug: string; blueprint: Blueprint; inputs: Record<string, string> }): Promise<{ ok: true; runId: string } | { ok: false; error: string }>
  cancel(runId: string): boolean
  hasRoom(): boolean
  resume(events: readonly RunEvent[]): Promise<{ ok: true; runId: string } | { ok: false; error: string }>
}

export interface PlanProject {
  id: string
  name: string
  path: string
}

export interface PlanRunnerDeps {
  dir: string
  engine: RunStarter
  project(id: string): PlanProject | undefined
  readEvents(runId: string): RunEvent[]
  emit(state: PlanRunState): void
  recordPr?(rec: prs.PrRecord): void
  exec?: Exec
  now?: () => number
  /** Off in tests, which drive the checks by hand. */
  timers?: boolean
  pollMs?: number
}

export interface StartPlan {
  projectId: string
  planFile: string
  base: string
  test: string
  landVia: LandVia
  parallel: number
  limitUsd: number
}

/** A pull request whose merged result passed, whose next step depends on GitHub. */
const awaitsGitHub = (t: TaskRun): boolean => t.prNumber != null && Boolean(t.provenSha) && (t.status === 'landing' || t.status === 'attention')

/**
 * The front of a chain whose tasks are small enough to share a session. Measured savings came from small
 * tasks; large ones fill the context, so the chain is cut once their text grows past GROUP_TEXT_CHARS.
 */
function smallEnough(plan: string, chain: string[]): string[] {
  let total = 0
  const kept: string[] = []
  for (const id of chain) {
    total += taskBrief(plan, id).length
    if (kept.length && total > GROUP_TEXT_CHARS) break
    kept.push(id)
  }
  return kept
}

/** One task's own text, or a short chain's, in build order. Its first line titles the card. */
function briefOf(plan: string, group: PlanTask[]): string {
  if (group.length === 1) return taskBrief(plan, group[0].id)
  return [
    group.map((g) => g.title).join(', then '),
    `Build these ${group.length} tasks in this order. Verify and tick each one in the plan before starting the next.`,
    ...group.map((g, i) => `\nTask ${i + 1} of ${group.length} (${g.id} in the plan):\n${taskBrief(plan, g.id)}`)
  ].join('\n')
}

export class PlanRunner {
  private readonly runs = new Map<string, PlanRunState>()
  private readonly queue = new Map<string, Promise<void>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly checking = new Set<string>()
  private readonly exec: Exec

  constructor(private readonly deps: PlanRunnerDeps) {
    this.exec = deps.exec ?? prs.realExec
    fs.mkdirSync(deps.dir, { recursive: true })
    this.load()
  }

  list(): PlanRunState[] {
    return [...this.runs.values()]
  }

  get(projectId: string): PlanRunState | null {
    return this.runs.get(projectId) ?? null
  }

  async start(o: StartPlan): Promise<{ ok: true; state: PlanRunState } | { ok: false; error: string }> {
    const project = this.deps.project(o.projectId)
    if (!project) return { ok: false, error: 'Unknown project.' }
    const live = this.runs.get(o.projectId)
    if (live && (live.status === 'running' || live.status === 'blocked')) return { ok: false, error: 'This plan is already running.' }
    const file = path.join(project.path, o.planFile)
    let text: string
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      return { ok: false, error: `${o.planFile} could not be read.` }
    }
    const tidy = normalizePlan(text)
    const tasks = parsePlan(tidy)
    if (!tasks.length) return { ok: false, error: `${o.planFile} has no tasks. A task is a line like: - [ ] 1. **Title.**` }
    const { cycle } = analyzeGraph(tasks)
    if (cycle) return { ok: false, error: `These tasks wait for each other: ${cycle.join(' → ')}. Change one so the loop is broken.` }
    if (o.test.length > 1000 || /[\r\n]/.test(o.test) || !o.test.trim()) return { ok: false, error: 'The test command must be a single line.' }

    let base = o.base
    let mergeMethods: MergeMethod[] | undefined
    if (o.landVia === 'pr') {
      const access = await prs.githubAccess(project.path, this.exec)
      if (!access.ok) return { ok: false, error: access.reason }
      // GitHub knows which branch is the default; the local guess may not.
      base = access.defaultBranch || base
      mergeMethods = access.methods
    }
    const head = await this.exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], project.path)
    if (head.code !== 0) return { ok: false, error: 'This project has no commits yet.' }
    if (head.stdout.trim() !== base) return { ok: false, error: `Switch this project to ${base} first: tasks branch from it, and it is on ${head.stdout.trim()}.` }
    // Builders work from the commit, not from these files on disk.
    if (tidy !== text) fs.writeFileSync(file, tidy)
    // planning/ also holds what the interview wrote; a legacy plan sits outside it.
    const paths = fs.existsSync(path.join(project.path, PLANNING_DIR)) ? [PLANNING_DIR, o.planFile] : [o.planFile]
    const committed = await commitPaths(project.path, paths, 'Plan approved', this.exec)
    if (!committed.ok) return { ok: false, error: `Could not commit the plan: ${committed.error}` }

    const state = { ...initialRun(tasks, { ...o, base, parallel: Math.min(3, Math.max(1, Math.round(o.parallel))) }, this.now()), mergeMethods }
    this.put(state)
    await this.pump(o.projectId)
    return { ok: true, state: this.runs.get(o.projectId)! }
  }

  /** The plan was edited: board and schedule follow, without duplicating anything. */
  async planEdited(projectId: string): Promise<void> {
    const project = this.deps.project(projectId)
    const run = this.runs.get(projectId)
    if (!project || !run || run.status === 'finished') return
    await commitPaths(project.path, [run.planFile], 'Plan edited', this.exec)
    await this.pump(projectId)
  }

  /** Stops everything in progress. Work done so far stays, and Continue picks it up. */
  stop(projectId: string): void {
    const run = this.runs.get(projectId)
    if (!run) return
    const ids = run.tasks.flatMap((t) => (t.status === 'running' && t.runId ? [t.runId] : t.status === 'landing' && t.landRunId ? [t.landRunId] : []))
    this.put({
      ...run,
      status: 'stopped',
      tasks: run.tasks.map((t) => (t.status === 'running' ? { ...t, status: 'waiting' as const, runId: undefined, groupOf: undefined } : t.status === 'landing' && t.landRunId ? { ...t, landRunId: undefined } : t))
    })
    this.clearTimer(projectId)
    for (const id of ids) this.deps.engine.cancel(id)
  }

  async resume(projectId: string): Promise<void> {
    const run = this.runs.get(projectId)
    if (!run || run.status === 'finished') return
    let next: PlanRunState = { ...run, status: 'running', note: undefined }
    // Whatever was mid-flight when the app closed: finish it if it ended, resume it if it can be.
    for (const t of next.tasks) {
      const id = t.status === 'running' ? t.runId : t.status === 'landing' ? t.landRunId : undefined
      if (!id) continue
      const events = this.deps.readEvents(id)
      const view = foldRun(events)
      if (view && view.status === 'interrupted') {
        const r = await this.deps.engine.resume(events)
        if (!r.ok) next = this.patch(next, t.key, t.status === 'running' ? { status: 'failed', reason: r.error } : { landRunId: undefined })
      } else if (view && view.status !== 'running' && view.status !== 'awaiting') {
        this.runs.set(projectId, next)
        this.onEvent(events[events.length - 1])
        next = this.runs.get(projectId)!
      }
    }
    this.put(next)
    await this.pump(projectId)
  }

  async retry(projectId: string, key: string): Promise<void> {
    const run = this.runs.get(projectId)
    if (!run) return
    this.put(retryTask(run, this.readTasks(run), key))
    await this.pump(projectId)
  }

  /** Every run event passes through here. */
  onEvent(e: RunEvent): void {
    const hit = this.findRun(e.runId)
    if (!hit) return
    const { run, task, role } = hit
    if (e.type === 'node.finished' || e.type === 'gate.result') {
      const usd = e.costUsd ?? 0
      const tokens = e.tokens ?? 0
      const summary = e.type === 'node.finished' && e.nodeId === 'build' && role === 'build' && e.status === 'passed' ? e.summary : undefined
      const review = e.type === 'gate.result' && e.nodeId === 'review' && role === 'build' ? e.detail : undefined
      if (usd || tokens || summary || review) this.put(this.patch(run, task.key, { costUsd: task.costUsd + usd, tokens: task.tokens + tokens, ...(summary ? { summary: summary.slice(-500) } : {}), ...(review ? { review } : {}) }))
      return
    }
    if (e.type !== 'run.finished') return
    if (run.status === 'stopped') return
    if (role === 'build') this.builderFinished(run, task, e)
    else this.landingFinished(run, task, e)
    void this.pump(run.projectId)
  }

  // --- internals -----------------------------------------------------------------

  private builderFinished(run: PlanRunState, task: TaskRun, e: Extract<RunEvent, { type: 'run.finished' }>): void {
    if (e.status === 'passed') {
      const branch = e.branch ?? foldRun(this.deps.readEvents(e.runId))?.branch
      if (branch) this.put(this.patch(run, task.key, { status: 'landing', branch, reason: undefined }))
      else this.put(this.patch(run, task.key, { status: 'failed', reason: 'It finished without leaving a branch.' }))
    } else if (e.status === 'interrupted') {
      this.put({ ...run, status: 'interrupted' })
    } else {
      this.put(this.patch(run, task.key, { status: 'failed', reason: e.reason }))
    }
  }

  private landingFinished(run: PlanRunState, task: TaskRun, e: Extract<RunEvent, { type: 'run.finished' }>): void {
    const passed = e.status === 'passed'
    if (e.status === 'interrupted') return this.put({ ...run, status: 'interrupted' })
    if (run.landVia === 'pr') {
      if (passed) void this.proved(run.projectId, task.key)
      else this.put(this.patch(run, task.key, { status: 'failed', landRunId: undefined, reason: `The merged result did not pass: ${e.reason}` }))
      return
    }
    if (passed) return this.put(this.patch(run, task.key, { status: 'landed', landRunId: undefined, reason: undefined }))
    // The base moved under it, which is what happens with several landing: try again on the new base.
    if (e.reason.includes(BASE_MOVED) && task.landAttempts < MAX_LAND_ATTEMPTS) {
      return this.put(this.patch(run, task.key, { landRunId: undefined, landAttempts: task.landAttempts + 1 }))
    }
    this.put(this.patch(run, task.key, { status: 'failed', landRunId: undefined, reason: e.reason }))
  }

  /** Records which commit passed, then moves on. Whatever is on the branch later has to match it. */
  private async proved(projectId: string, key: string): Promise<void> {
    const project = this.deps.project(projectId)
    const task = this.runs.get(projectId)?.tasks.find((t) => t.key === key)
    if (!project || !task) return
    const sha = await this.exec('git', ['rev-parse', `refs/heads/${task.branch}`], project.path)
    if (sha.code !== 0) return this.update(projectId, key, { status: 'failed', landRunId: undefined, reason: 'The branch that was tested is gone.' })
    this.update(projectId, key, { landRunId: undefined, provenSha: sha.stdout.trim() })
    await this.prCheck(projectId, key)
  }

  /** One pass at a time per project: runs started here feed events back in here. */
  private pump(projectId: string): Promise<void> {
    const next = (this.queue.get(projectId) ?? Promise.resolve()).then(() => this.step(projectId)).catch((err: Error) => {
      const run = this.runs.get(projectId)
      if (run) this.put({ ...run, note: `Could not continue: ${err.message}` })
    })
    this.queue.set(projectId, next)
    return next
  }

  private async step(projectId: string): Promise<void> {
    let run = this.runs.get(projectId)
    const project = this.deps.project(projectId)
    if (!run || !project) return
    const tasks = this.readTasks(run)
    run = syncPlan(run, tasks)
    if (run.status === 'blocked') run = { ...run, status: 'running' }
    this.runs.set(projectId, run)

    const left = run.limitUsd - spentOf(run)
    if (left > MIN_START_USD || run.limitUsd <= 0) {
      const ready = readyToStart(run, tasks)
      // Whatever is left is shared, so tasks in parallel cannot together pass the limit.
      const share = left / (ready.length + run.tasks.filter((t) => t.status === 'running' && isLead(t)).length || 1)
      const taken = new Set<string>()
      const byId = new Map(tasks.map((x) => [x.id, x]))
      const text = ready.length ? fs.readFileSync(path.join(project.path, run.planFile), 'utf8') : ''
      for (const t of ready) {
        const plan = byId.get(t.id)
        if (!plan || taken.has(t.id)) continue
        // A short chain is built in one session: later tasks reuse what the first one read and cached.
        const chain = process.env.AGENT_SHIP_GROUP_TASKS === '0' ? [t.id] : smallEnough(text, chainFrom(run, tasks, t.id))
        for (const id of chain) taken.add(id)
        const group = chain.map((id) => byId.get(id)!)
        const r = await this.deps.engine.start({
          projectId,
          projectName: project.name,
          projectPath: project.path,
          flowSlug: PLAN_TASK_FLOW,
          blueprint: buildTaskBlueprint(process.env.AGENT_SHIP_TASK_EFFORT === 'medium' ? 'medium' : 'high', chain.length),
          // A chain spends the shares of all its tasks, never more than is left.
          limitUsd: run.limitUsd > 0 ? Math.max(MIN_START_USD, Math.min(left, share * chain.length)) : undefined,
          inputs: { plan: run.planFile, base: run.base, test: run.test, task: briefOf(text, group), handoff: handoffFor(run, plan) || 'None: this task builds on nothing earlier.' }
        })
        run = this.runs.get(projectId)!
        if (r.ok) {
          run = this.patch(run, t.key, { status: 'running', runId: r.runId, reason: undefined })
          // The rest follow their leader: settle fills in their status and reason.
          for (const member of group.slice(1)) run = this.patch(run, member.key, { groupOf: t.key })
        }
        // The engine runs a few at a time: wait for room rather than failing the task.
        else if (r.error === ENGINE_FULL) this.later(projectId, RETRY_START_MS)
        else run = this.patch(run, t.key, { status: 'failed', reason: r.error })
        this.runs.set(projectId, run)
      }
    }
    run = settle(this.runs.get(projectId)!, tasks)
    this.runs.set(projectId, run)

    const landing = run.status === 'running' ? nextToLand(run) : null
    if (landing) await this.startLanding(project, run, landing)
    run = this.runs.get(projectId)!
    if (run.tasks.some(awaitsGitHub)) this.later(projectId, this.deps.pollMs ?? CHECK_POLL_MS, true)

    run = settle(run, tasks)
    this.put({ ...run, status: overallStatus(run) })
  }

  private async startLanding(project: PlanProject, run: PlanRunState, task: TaskRun): Promise<void> {
    if (!task.branch) return this.update(project.id, task.key, { status: 'failed', reason: 'Nothing to land.' })
    if (run.landVia === 'pr') {
      // No room for the proof yet: nothing to gain from asking GitHub again until there is.
      if (!this.deps.engine.hasRoom()) return this.later(project.id, RETRY_START_MS)
      // Someone may have merged it on GitHub while its proof was waiting.
      const known = task.prNumber != null ? await prs.prStatus(project.path, task.prNumber, this.exec) : null
      if (known?.state === 'MERGED') return this.afterMerge(project, project.id, task.key, task, 'merge')
      if (!(await this.openPr(project, run, task))) return
    }
    const r = await this.deps.engine.start({
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      flowSlug: LAND_FLOW,
      // Through a pull request this only proves the merged result; GitHub does the merge.
      blueprint: buildLandBlueprint({ branch: task.branch, base: run.base, testCommand: run.test, resolveConflicts: run.landVia === 'local', proveOnly: run.landVia === 'pr' }),
      inputs: { branch: task.branch }
    })
    if (r.ok) this.update(project.id, task.key, { landRunId: r.runId })
    else if (r.error === ENGINE_FULL) this.later(project.id, RETRY_START_MS)
    else this.update(project.id, task.key, { status: 'failed', reason: r.error })
  }

  private async openPr(project: PlanProject, run: PlanRunState, task: TaskRun): Promise<boolean> {
    const synced = await prs.syncBase(project.path, run.base, this.exec)
    if (!synced.ok) {
      this.update(project.id, task.key, { status: 'attention', reason: synced.error })
      return false
    }
    const opened = await prs.openPullRequest({ cwd: project.path, branch: task.branch!, base: run.base, title: task.title.slice(0, 200), body: this.prBody(run, task) }, this.exec)
    if (!opened.ok) {
      this.update(project.id, task.key, { status: 'attention', reason: opened.error })
      return false
    }
    this.deps.recordPr?.({ projectId: project.id, branch: task.branch!, url: opened.url, number: opened.number, at: this.now() })
    this.update(project.id, task.key, { prUrl: opened.url, prNumber: opened.number, reason: undefined, provenBase: await prs.syncedTip(project.path, run.base, this.exec) })
    return true
  }

  private prBody(run: PlanRunState, task: TaskRun): string {
    return [
      `Task ${task.id} of the plan in \`${run.planFile}\`.`,
      '',
      task.summary ?? '',
      '',
      `**Checked by Agent Ship:** \`${run.test}\` passed on this branch, and an independent review accepted it. The merged result is tested before this merges.`,
      `**Cost so far:** $${task.costUsd.toFixed(2)}`
    ].join('\n')
  }

  /** Where a pull request stands, and the next thing it can do. Safe to call repeatedly. */
  async prCheck(projectId: string, key: string): Promise<void> {
    // The poll and a finishing proof can both get here: one look at a time, or it merges twice.
    const id = `${projectId}:${key}`
    if (this.checking.has(id)) return
    this.checking.add(id)
    try {
      await this.checkPr(projectId, key)
    } finally {
      this.checking.delete(id)
    }
    // Whatever it found, something still waiting on GitHub gets looked at again.
    if (this.runs.get(projectId)?.tasks.some(awaitsGitHub)) this.later(projectId, this.deps.pollMs ?? CHECK_POLL_MS, true)
  }

  private async checkPr(projectId: string, key: string): Promise<void> {
    const run = this.runs.get(projectId)
    const task = run?.tasks.find((t) => t.key === key)
    const project = this.deps.project(projectId)
    // Nothing to decide until its merged result has passed.
    if (!run || !task || !project || task.prNumber == null || !task.provenSha || run.status === 'stopped') return
    const number = task.prNumber
    const status = await prs.prStatus(project.path, number, this.exec)
    const set = (patch: Partial<TaskRun>): void => this.update(projectId, key, patch)
    if (!status) return set({ landRunId: undefined })
    if (status.state === 'MERGED') return this.afterMerge(project, projectId, key, task, 'merge')
    if (status.state === 'CLOSED') return set({ status: 'failed', landRunId: undefined, prNumber: undefined, prUrl: undefined, provenSha: undefined, reason: 'The pull request was closed on GitHub.' })
    if (status.checks === 'failed') return set({ status: 'attention', landRunId: undefined, reason: 'GitHub checks failed on the pull request.' })
    if (status.checks === 'pending') return set({ status: 'landing', landRunId: undefined, reason: 'Waiting for GitHub checks' })

    // Only the exact commit whose merged result passed. Anything else has not been proven.
    if (task.provenSha !== status.headSha) {
      return set({ status: 'attention', landRunId: undefined, reason: 'The pull request changed after it was tested, so it was not merged.' })
    }
    // Posted once: a later check of the same pull request has nothing new to say.
    if (task.review) {
      await prs.commentOnPr(project.path, number, `**Independent review (Agent Ship):** ${task.review}`, this.exec)
      set({ review: undefined })
    }
    // Another task merged since this one's result was tested: that combination has not been.
    const prove = (): void => {
      set({ status: 'landing', landRunId: undefined, provenSha: undefined, provenBase: undefined, reason: 'Testing again: the base branch moved' })
      void this.pump(projectId)
    }
    // Not knowing where it is, on either side, is not the same as it not having moved.
    const tip = await prs.remoteTip(project.path, run.base, this.exec)
    if (!tip || !task.provenBase) return set({ reason: 'Could not reach GitHub to check the base branch. Trying again.' })
    if (tip !== task.provenBase) return prove()
    const merged = await prs.mergePr(project.path, number, status.headSha, run.mergeMethods ?? [], this.exec)
    if (merged.ok) return this.afterMerge(project, projectId, key, task, merged.method)
    // Refused for any reason: if the base moved meanwhile, that is the thing to act on, whatever GitHub's wording.
    if ((await prs.remoteTip(project.path, run.base, this.exec)) !== tip) return prove()
    set({ status: 'attention', landRunId: undefined, reason: prs.mergeBlockedReason(status, merged.error) })
  }

  private async afterMerge(project: PlanProject, projectId: string, key: string, task: TaskRun, method: MergeMethod): Promise<void> {
    const set = (patch: Partial<TaskRun>): void => this.update(projectId, key, patch)
    const run = this.runs.get(projectId)!
    const synced = await prs.syncBase(project.path, run.base, this.exec)
    if (!synced.ok) return set({ status: 'attention', landRunId: undefined, reason: `Merged on GitHub, but your copy is behind. ${synced.error}` })
    // A squash or rebase leaves the branch unconnected, so it would look unmerged forever.
    if (method !== 'merge' && task.branch) await this.exec('git', ['branch', '-D', task.branch], project.path)
    set({ status: 'landed', landRunId: undefined, reason: undefined })
    // Not awaited: this can be called from inside a pass, which the next one queues behind.
    void this.pump(projectId)
  }

  private readTasks(run: PlanRunState): PlanTask[] {
    const project = this.deps.project(run.projectId)
    if (!project) return []
    try {
      return parsePlan(fs.readFileSync(path.join(project.path, run.planFile), 'utf8'))
    } catch {
      return []
    }
  }

  private findRun(runId: string): { run: PlanRunState; task: TaskRun; role: 'build' | 'land' } | null {
    for (const run of this.runs.values()) {
      for (const task of run.tasks) {
        if (task.runId === runId) return { run, task, role: 'build' }
        if (task.landRunId === runId) return { run, task, role: 'land' }
      }
    }
    return null
  }

  private update(projectId: string, key: string, p: Partial<TaskRun>): void {
    this.put(this.patch(this.runs.get(projectId)!, key, p))
  }

  private patch(run: PlanRunState, key: string, p: Partial<TaskRun>): PlanRunState {
    return { ...run, tasks: run.tasks.map((t) => (t.key === key ? { ...t, ...p } : t)) }
  }

  private later(projectId: string, ms: number, checks = false): void {
    if (this.deps.timers === false || this.timers.has(projectId)) return
    this.timers.set(
      projectId,
      setTimeout(() => {
        this.timers.delete(projectId)
        const run = this.runs.get(projectId)
        if (checks && run) for (const t of run.tasks.filter(awaitsGitHub)) void this.prCheck(projectId, t.key)
        void this.pump(projectId)
      }, ms)
    )
  }

  private clearTimer(projectId: string): void {
    const t = this.timers.get(projectId)
    if (t) clearTimeout(t)
    this.timers.delete(projectId)
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  // --- memory --------------------------------------------------------------------

  private file(projectId: string): string {
    return path.join(this.deps.dir, `${projectId}.json`)
  }

  private put(state: PlanRunState): void {
    // What is saved and shown already has grouped tasks following their leader.
    state = { ...state, tasks: followGroups(state.tasks) }
    this.runs.set(state.projectId, state)
    try {
      const tmp = `${this.file(state.projectId)}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(state))
      fs.renameSync(tmp, this.file(state.projectId))
    } catch {
      /* best effort: the run goes on, it just would not survive a restart */
    }
    this.deps.emit(state)
  }

  /** A plan that was mid-flight when the app closed waits for a person to continue it. */
  private load(): void {
    let names: string[] = []
    try {
      names = fs.readdirSync(this.deps.dir).filter((n) => n.endsWith('.json'))
    } catch {
      return
    }
    for (const name of names) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(this.deps.dir, name), 'utf8')) as PlanRunState
        if (!s.projectId || !Array.isArray(s.tasks)) continue
        this.runs.set(s.projectId, s.status === 'running' ? { ...s, status: 'interrupted' } : s)
      } catch {
        /* an unreadable record is skipped, not fatal */
      }
    }
  }
}
