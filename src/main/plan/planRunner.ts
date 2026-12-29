// Runs an approved plan: starts each task once everything it needs has landed,
// builds independent tasks in parallel, and lands finished ones one at a time.
// The rules live in shared/plan/planRun.ts; this owns the side effects: engine runs,
// and remembering where things stand across a restart.
import { guessesIn, mergeGuesses, withoutGuesses, type Guess } from '../../shared/plan/guesses'
import fs from 'node:fs'
import path from 'node:path'
import { commitPaths } from '../projects/projectSetup'
import { realExec, type Exec } from './pr'
import { MONEY, PARALLEL } from '../../../config/limits'
import { BASE_MOVED, ENGINE_FULL, foldRun, isResumable, RAN_OUT_OF_TIME, type RunEvent } from '../../shared/flows/runs'
import { buildLandBlueprint, buildQaBlueprint, buildTaskBlueprint, LAND_FLOW, minTaskUsd, PLAN_QA_FLOW, PLAN_TASK_FLOW, PLANNING_DIR } from '../../shared/flows/patterns'
import type { Blueprint } from '../../shared/flows/schema'
import { addTask, analyzeGraph, dependentsOf, normalizePlan, parsePlan, taskBrief, type PlanTask } from '../../shared/plan/planGraph'
import {
  chainFrom,
  followGroups,
  handoffFor,
  initialRun,
  isLead,
  kindOf,
  MIN_START_USD,
  nextToLand,
  overallStatus,
  QA_MAX_TASKS,
  qaVerdict,
  readyToStart,
  retryTask,
  hitUsageLimit,
  groupSize,
  polishLabel,
  settle,
  sizeOf,
  spentOf,
  syncPlan,
  wantsQa,
  afterBuildOf,
  pickFixes,
  QA_MIN_USD,
  recordChecks,
  type AfterBuild,
  type CrewNote,
  type GoalCheck,
  type SuggestedFix,
  type ModelPick,
  type PlanRunState,
  type QaScores,
  type TaskRun
} from '../../shared/plan/planRun'
import { startCostUsd } from '../../shared/plan/estimate'
import { goalsOf, goalToCheck } from '../../shared/plan/goals'
import { answersFromPicks, FIX_LOOP_MAX, fixesUntilPass, holdsLanding, type RunMode } from '../../shared/plan/mode'
import { DIRECTION_FILE, OVERVIEW_FILE } from '../../shared/plan/planTemplate'
import { describeRoute, learnFloor, parseQuality, route, type Quality, type TaskKind } from '../../shared/models/router'
import { ROUNDS } from '../../../config/limits'

const RETRY_START_MS = 15_000
/** Times a build that ran out of time is carried on by itself before it waits for Try again. */
const MAX_CARRY_ON = ROUNDS.carryOn
/** About three short tasks' worth of plan text: more than that, and they are built apart. */
const GROUP_TEXT_CHARS = 2_400
const MAX_LAND_ATTEMPTS = ROUNDS.landAttempts
/** Times a task that ran out of money is carried on by itself before it waits for the person. Raising the limit starts the count again. */
const MAX_TOP_UPS = 3
/** Crew notes a plan keeps. */
const CREW_NOTES = 12

export interface RunStarter {
  start(a: { limitUsd?: number; projectId: string; projectName: string; projectPath: string; flowSlug: string; blueprint: Blueprint; inputs: Record<string, string> }): Promise<{ ok: true; runId: string } | { ok: false; error: string }>
  /** `suspend`: stop it so it can be resumed later, as when the app closes, instead of ending it. */
  cancel(runId: string, suspend?: boolean): boolean
  /** Resolves once a run has fully wound down. */
  whenDone?(runId: string): Promise<void>
  hasRoom(): boolean
  /** Moves a live run's spending limit. */
  setLimit?(runId: string, usd: number): boolean
  resume(events: readonly RunEvent[], limitUsd?: number): Promise<{ ok: true; runId: string } | { ok: false; error: string }>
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
  exec?: Exec
  /** Whether the branch is already part of the base: landed, whoever did it. */
  isIn?: (projectPath: string, base: string, branch: string) => Promise<boolean>
  now?: () => number
  /** Off in tests, which drive the checks by hand. */
  timers?: boolean
  /**
   * When the company that builds (Claude, or the one chosen in Settings, Models) can work again, while its usage
   * limit is used up. Nothing new starts until then; steps of another company wait for their own reset by themselves.
   */
  buildersOutUntil?: () => number | null
  /** How a builder's model is shown on its card: the router's pick by default; the app says which company's model really runs. */
  modelLabel?: (pick: Pick<ModelPick, 'model' | 'effort'>) => string
  /** Hands-off: a task finished with guesses still open, for the proxy to answer from the person's picks. */
  onGuesses?: (projectId: string, key: string) => void
}

export interface StartPlan {
  projectId: string
  planFile: string
  base: string
  test: string
  parallel: number
  limitUsd: number
  /** What to spend for. Absent: balanced. */
  quality?: Quality
  /** What happens once every task has landed. Absent: auto, as runs did before the choice existed. */
  afterBuild?: AfterBuild
  /** Check each goal as soon as its own tasks land. */
  checkGoals?: boolean
  /** How much the person hands over: Hands-off, Guided or Hands-on. */
  mode?: RunMode
}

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

/** Heaviest first: a chain is routed as its most demanding task. */
const KIND_WEIGHT: readonly TaskKind[] = ['slice', 'core', 'integration', 'ui', 'polish', 'feature', 'mechanical']
const heaviest = (kinds: TaskKind[]): TaskKind => kinds.reduce((a, b) => (KIND_WEIGHT.indexOf(b) < KIND_WEIGHT.indexOf(a) ? b : a))
/** Kinds whose result a person sees, whatever the project. */
const SEEN: ReadonlySet<TaskKind> = new Set(['slice', 'ui', 'polish', 'integration'])
/** A dependency that means a web page someone looks at. */
const WEB_DEPS = ['react', 'react-dom', 'vue', 'svelte', 'solid-js', 'preact', 'next', 'nuxt', 'astro', '@angular/core', 'vite', 'three', 'phaser', 'pixi.js', 'babylonjs', '@babylonjs/core', 'lit']

/** Something a person looks at in a browser: its builders and reviewers get one. */
export function looksLikeWebApp(dir: string): boolean {
  if (fs.existsSync(path.join(dir, 'index.html'))) return true
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    return WEB_DEPS.some((d) => d in deps)
  } catch {
    return false
  }
}

/** One task's own text, or a short chain's, in build order. Its first line titles the card. */
/** The trailer that names the plan tasks a landing merge brings in: git blame on any line leads to it. */
export const TASK_TRAILER = 'Agent-Ship-Task'

/** The landing merge's message: the task (and any that were built with it), and the trailer that names them. */
export function landMessage(run: PlanRunState, task: TaskRun): string {
  const group = [task, ...run.tasks.filter((t) => t.groupOf === task.key)]
  return `Land task ${group.map((t) => t.id).join(', ')}: ${task.title}\n\n${TASK_TRAILER}: ${group.map((t) => t.id).join(', ')}`
}

/** What a task was for and what its builder said it did, for whoever has to combine it with other work. */
function aboutTask(run: PlanRunState, task: TaskRun): string {
  return [task, ...run.tasks.filter((t) => t.groupOf === task.key)].map((t) => `Task ${t.id}: ${t.title}`).join('\n') + (task.summary ? `\nIts builder said: ${task.summary}` : '')
}

/** Who else is building right now, so nobody builds the same helper twice or rearranges what another is standing on. */
function besideYou(run: PlanRunState, starting: readonly { chain: string[] }[]): string {
  const ids = new Set(starting.flatMap((s) => s.chain))
  const others = run.tasks.filter((t) => t.status === 'running' || t.status === 'landing' || ids.has(t.id))
  return others.length ? `\n\nBeing built or landing right now by others (leave these to them):\n${others.map((t) => `- ${t.id}. ${t.title}`).join('\n')}` : ''
}

function briefOf(plan: string, group: PlanTask[]): string {
  if (group.length === 1) return taskBrief(plan, group[0].id)
  return [
    group.map((g) => g.title).join(', then '),
    `Build these ${group.length} tasks in this order. Verify and tick each one in the plan before starting the next.`,
    ...group.map((g, i) => `\nTask ${i + 1} of ${group.length} (${g.id} in the plan):\n${taskBrief(plan, g.id)}`)
  ].join('\n')
}

/** A run saved while plans could still land through pull requests: it pauses, and says what Continue does now. */
function withoutPullRequests(saved: PlanRunState): PlanRunState {
  const { landVia, ...run } = saved as PlanRunState & { landVia?: string }
  if (landVia !== 'pr' || run.status === 'finished') return run
  return {
    ...run,
    status: 'stopped',
    note: `Plans no longer go through pull requests. Continue lands the rest on ${run.base} on this computer.`,
    // What waited for GitHub is tried again by hand; its branch is kept, so it only lands.
    tasks: run.tasks.map((t) => ((t.status as string) === 'attention' ? { ...t, status: 'failed' as const } : t))
  }
}

export class PlanRunner {
  private readonly runs = new Map<string, PlanRunState>()
  private readonly queue = new Map<string, Promise<void>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly exec: Exec

  constructor(private readonly deps: PlanRunnerDeps) {
    this.exec = deps.exec ?? realExec
    fs.mkdirSync(deps.dir, { recursive: true })
    this.load()
  }

  list(): PlanRunState[] {
    return [...this.runs.values()]
  }

  get(projectId: string): PlanRunState | null {
    return this.runs.get(projectId) ?? null
  }

  /** Records how the person settled one of a task's guesses. The build is never waiting on it. */
  answerGuess(projectId: string, key: string, index: number, answer: Pick<Guess, 'answer' | 'choice' | 'knob' | 'by' | 'cite'>): boolean {
    const run = this.runs.get(projectId)
    const task = run?.tasks.find((t) => t.key === key)
    const guess = task?.guesses?.[index]
    if (!run || !task || !guess || guess.answer) return false
    this.put(this.patch(run, key, { guesses: task.guesses!.map((g, i) => (i === index ? { ...g, ...answer } : g)) }))
    return true
  }

  /** What answering guesses from the person's picks cost: it counts toward the run's limit. */
  addAnswerSpend(projectId: string, usd: number, tokens: number): void {
    const run = this.runs.get(projectId)
    if (!run || (!usd && !tokens)) return
    this.put({ ...run, answers: { spentUsd: (run.answers?.spentUsd ?? 0) + usd, tokens: (run.answers?.tokens ?? 0) + tokens } })
  }

  /** Hands-on: the person lands a task that was built and reviewed. */
  async approveLanding(projectId: string, key: string): Promise<boolean> {
    const run = this.runs.get(projectId)
    const task = run?.tasks.find((t) => t.key === key)
    if (!run || !task || task.status !== 'landing') return false
    this.put(this.patch(run, key, { landOk: true, waitsForYou: false, reason: undefined }))
    await this.pump(projectId)
    return true
  }

  /**
   * The person asks for every goal to be checked now, in the running app, against their words: one look that only
   * checks, for a run that is not building (finished, stopped, out of money). Costs at most CHECK_NOW_USD.
   */
  async checkGoalsNow(projectId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const run = this.runs.get(projectId)
    const project = this.deps.project(projectId)
    if (!run || !project) return { ok: false, error: 'This project has no plan run.' }
    if (run.status === 'running' || run.status === 'blocked') return { ok: false, error: 'The plan is still building: its goals are checked as it goes, or at the end.' }
    if (run.goalLook || run.qa?.status === 'running') return { ok: false, error: 'A check is already running.' }
    const read = (rel: string): string => {
      try {
        return fs.readFileSync(path.join(project.path, rel), 'utf8')
      } catch {
        return ''
      }
    }
    const goals = goalsOf(read(OVERVIEW_FILE), read(DIRECTION_FILE))
      .filter((g) => !g.dropped)
      .map((g) => g.id)
    if (!goals.length) return { ok: false, error: 'The plan documents list no goals to check.' }
    if (!this.deps.engine.hasRoom()) return { ok: false, error: 'Agent Ship is busy with other runs: try again in a moment.' }
    const r = await this.deps.engine.start({
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      flowSlug: PLAN_QA_FLOW,
      blueprint: buildQaBlueprint({ quality: run.quality, maxTasks: 0 }),
      limitUsd: CHECK_NOW_USD,
      inputs: {
        plan: run.planFile,
        previous: '',
        maxTasks: '0',
        focus: `This look only checks goals: every goal in the plan documents (${goals.join(', ')}). Put each one in "goals", and give no tasks. For a signature moment (D…), say what you saw: the person judges it.`
      }
    })
    if (!r.ok) return { ok: false, error: r.error === ENGINE_FULL ? 'Agent Ship is busy with other runs: try again in a moment.' : r.error }
    this.put({ ...this.runs.get(projectId)!, goalLook: { goal: goals[0], runId: r.runId, also: goals.slice(1), manual: true } })
    return { ok: true }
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

    const head = await this.exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], project.path)
    if (head.code !== 0) return { ok: false, error: 'This project has no commits yet.' }
    if (head.stdout.trim() !== o.base) return { ok: false, error: `Switch this project to ${o.base} first: tasks branch from it, and it is on ${head.stdout.trim()}.` }
    // Builders work from the commit, not from these files on disk.
    if (tidy !== text) fs.writeFileSync(file, tidy)
    // planning/ also holds what the interview wrote; a legacy plan sits outside it.
    const paths = fs.existsSync(path.join(project.path, PLANNING_DIR)) ? [PLANNING_DIR, o.planFile] : [o.planFile]
    const committed = await commitPaths(project.path, paths, 'Plan approved', this.exec)
    if (!committed.ok) return { ok: false, error: `Could not commit the plan: ${committed.error}` }

    const state = initialRun(tasks, { ...o, quality: parseQuality(o.quality), parallel: Math.min(PARALLEL.liveRuns, Math.max(1, Math.round(o.parallel))) }, this.now())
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
    // A task being built is paused, not thrown away: its work is kept on its branch, and Continue resumes
    // that same run (same task, branch and session) where it stopped. Landing and looking start over.
    const building = run.tasks.flatMap((t) => (t.status === 'running' && t.runId ? [t.runId] : []))
    const ending = run.tasks.flatMap((t) => (t.status === 'landing' && t.landRunId ? [t.landRunId] : []))
    if (run.qa?.status === 'running' && run.qa.runId) ending.push(run.qa.runId)
    if (run.goalLook) ending.push(run.goalLook.runId)
    this.put({
      ...run,
      status: 'stopped',
      // A one-goal look cut short is taken again once the run continues.
      ...(run.goalLook ? { goalLook: undefined, goalLooked: { ...run.goalLooked, ...Object.fromEntries([run.goalLook.goal, ...(run.goalLook.also ?? [])].map((g) => [g, ''])) } } : {}),
      // A look that was cut short is taken again on Continue.
      ...(run.qa?.status === 'running' ? { qa: { ...run.qa, status: 'idle' as const, runId: undefined, round: Math.max(0, run.qa.round - 1) } } : {}),
      tasks: run.tasks.map((t) => (t.status === 'landing' && t.landRunId ? { ...t, landRunId: undefined } : t))
    })
    this.clearTimer(projectId)
    for (const id of building) this.deps.engine.cancel(id, true)
    for (const id of ending) this.deps.engine.cancel(id)
  }

  /** Picks the run up again. A higher limit, when given, buys another go for every task that ran out of money. */
  async resume(projectId: string, limitUsd?: number): Promise<void> {
    const run = this.runs.get(projectId)
    if (!run || run.status === 'finished') return
    let next: PlanRunState = { ...run, status: 'running', note: undefined, needsMoney: false }
    if (limitUsd !== undefined && Number.isFinite(limitUsd) && limitUsd > run.limitUsd) next = { ...next, limitUsd }
    // More money: whatever ran out of it gets as many goes again (step picks each up where it stopped).
    if (next.limitUsd > run.limitUsd) next = { ...next, tasks: next.tasks.map((t) => (t.topUps ? { ...t, topUps: 0 } : t)) }
    const tasks = this.readTasks(next)
    // A task that stopped only because Claude's usage limit was reached was never wrong: it goes again.
    for (const t of next.tasks) if (t.status === 'failed' && hitUsageLimit(t)) next = retryTask(next, tasks, t.key)
    if (next.qa?.status === 'running' && next.qa.runId) {
      const view = foldRun(this.deps.readEvents(next.qa.runId))
      if (!view || view.status === 'interrupted') next = { ...next, qa: { ...next.qa, status: 'idle', runId: undefined, round: Math.max(0, next.qa.round - 1) } }
    }
    // Whatever was mid-flight when the app closed: finish it if it ended, resume it if it can be.
    for (const t of next.tasks) {
      const id = t.status === 'running' ? t.runId : t.status === 'landing' ? t.landRunId : undefined
      if (!id) continue
      // A run paused a moment ago may still be winding down: let it finish pausing first.
      if (foldRun(this.deps.readEvents(id))?.status === 'running') await this.deps.engine.whenDone?.(id)
      const events = this.deps.readEvents(id)
      const view = foldRun(events)
      if (view && view.status === 'interrupted') {
        const r = await this.deps.engine.resume(events)
        // One that cannot be picked up (no room yet, or nothing left to spend) waits and is built again, rather than failing.
        if (!r.ok) next = this.patch(next, t.key, t.status === 'running' ? { status: 'waiting', runId: undefined, groupOf: undefined, reason: undefined } : { landRunId: undefined })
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
    // A build that was cut off (out of time) still has its work and its session: carry on from there, not from zero.
    const lead = run.tasks.find((t) => t.key === (run.tasks.find((x) => x.key === key)?.groupOf ?? key))
    if (lead?.status === 'failed' && lead.runId && !lead.branch && (await this.pickUp(lead.runId, this.shareOf(run)))) {
      this.put({ ...this.patch(this.runs.get(projectId)!, lead.key, { status: 'running', reason: undefined, timeouts: 0, outOfMoney: undefined }), status: 'running', note: undefined })
      await this.pump(projectId)
      return
    }
    this.put(retryTask(this.runs.get(projectId)!, this.readTasks(run), key))
    await this.pump(projectId)
  }

  /** Continues a build that stopped partway, in the same run, branch and session. `moreUsd`: what it may spend from here, if money stopped it. False when it cannot be. */
  private async pickUp(runId: string, moreUsd = 0): Promise<boolean> {
    await this.deps.engine.whenDone?.(runId)
    const events = this.deps.readEvents(runId)
    const view = foldRun(events)
    if (!view) return false
    if (view.status === 'budget') return moreUsd >= MONEY.minTopUpUsd && (await this.deps.engine.resume(events, view.spentUsd + moreUsd)).ok
    return isResumable(view.status) && (await this.deps.engine.resume(events, view.spentUsd + moreUsd)).ok
  }

  /** What one more build may spend: an equal part of what is left, for each that is running and this one. A plan with no limit gives a task's usual amount. */
  private shareOf(run: PlanRunState): number {
    if (run.limitUsd <= 0) return MONEY.defaultRunLimitUsd
    const running = run.tasks.filter((t) => t.status === 'running' && isLead(t)).length
    return Math.max(0, run.limitUsd - spentOf(run)) / (running + 1)
  }

  /**
   * A run of the plan has used its part of the limit and has work left: more of what the plan has, without taking what
   * the other running builds were promised. Zero when there is nothing to give; the run then stops, and its work is kept.
   */
  moreMoney(runId: string, needUsd: number): number {
    const run = this.findRun(runId)?.run ?? this.findLook(runId)
    if (!run) return 0
    if (run.limitUsd <= 0) return needUsd
    const left = run.limitUsd - spentOf(run)
    const live = run.tasks.filter((t) => t.status === 'running' && isLead(t) && t.runId)
    const held = (id: string): number => {
      const v = foldRun(this.deps.readEvents(id))
      return v ? Math.max(0, v.ceilingUsd - v.spentUsd) : 0
    }
    // Another build's unspent part counts as taken, up to an equal share: one given the whole limit early does not starve the rest.
    const fair = left / Math.max(1, live.length)
    const taken = live.reduce((n, t) => n + (t.runId === runId ? 0 : Math.min(held(t.runId!), fair)), held(runId))
    return Math.max(0, Math.min(needUsd, left - taken))
  }

  /**
   * Changes what the whole plan may spend, whenever: building, stopped or out of money. More is there at once for
   * whatever needs it, and what had stopped for money carries on. Less holds from each agent's next step.
   */
  async setLimit(projectId: string, usd: number): Promise<{ ok: true } | { ok: false; error: string }> {
    const run = this.runs.get(projectId)
    if (!run) return { ok: false, error: 'This project has no plan run.' }
    if (!Number.isFinite(usd) || usd < MONEY.minRunLimitUsd) return { ok: false, error: 'Give a limit in dollars.' }
    const spent = spentOf(run)
    if (usd < spent) return { ok: false, error: `$${spent.toFixed(2)} is already spent, so the limit cannot be lower than that.` }
    const more = usd > run.limitUsd
    // What waits only for money is waiting no longer. A plan the person stopped stays stopped.
    this.put({ ...run, limitUsd: usd, ...(more && run.status === 'budget' ? { status: 'running' as const, needsMoney: false } : {}), tasks: more ? run.tasks.map((t) => (t.topUps ? { ...t, topUps: 0 } : t)) : run.tasks })
    if (!more) {
      const live = run.tasks.filter((t) => t.status === 'running' && isLead(t) && t.runId)
      for (const t of live) {
        const v = foldRun(this.deps.readEvents(t.runId!))
        const cap = v ? v.spentUsd + (usd - spent) / live.length : 0
        if (v && cap < v.ceilingUsd) this.deps.engine.setLimit?.(t.runId!, Math.max(MONEY.minRunLimitUsd, cap))
      }
    }
    await this.pump(projectId)
    return { ok: true }
  }

  /**
   * Work can land without the plan: by hand from the Board, or merged in a terminal. A task whose branch is already in
   * the base is done, whatever became of the plan's own try. `start` false: only note it, and leave building to the person.
   */
  async noticeLanded(projectId: string, start = true): Promise<void> {
    const project = this.deps.project(projectId)
    const run = this.runs.get(projectId)
    if (!project || !run) return
    const landed = await this.landedAnyway(project, run)
    if (!landed.size) return
    const settled = this.markLanded(projectId, landed)
    const status = overallStatus(settled)
    this.put({ ...settled, status: status === 'running' && !start ? 'interrupted' : status })
    if (start) await this.pump(projectId)
  }

  /** The failed tasks whose branch is in the base after all: shipped by hand, or while the app was closed. */
  private async landedAnyway(project: PlanProject, run: PlanRunState): Promise<Set<string>> {
    const landed = new Set<string>()
    if (!this.deps.isIn) return landed
    for (const t of run.tasks) {
      if (t.status !== 'failed' || !isLead(t) || !t.branch) continue
      if (await this.deps.isIn(project.path, run.base, t.branch).catch(() => false)) landed.add(t.key)
    }
    return landed
  }

  /** Marks them on the run as it is now, not as it was before git was asked: a task may have finished in between. */
  private markLanded(projectId: string, landed: ReadonlySet<string>): PlanRunState {
    const now = this.runs.get(projectId)!
    const tasks = now.tasks.map((t) => (landed.has(t.key) && t.status === 'failed' ? { ...t, status: 'landed' as const, landRunId: undefined, reason: undefined, outOfMoney: undefined } : t))
    return settle({ ...now, tasks }, this.readTasks(now))
  }

  /** What ran out of money goes on where it stopped, once there is some again: the limit was raised, or another task needed less. */
  private async topUp(projectId: string): Promise<void> {
    for (const t of this.runs.get(projectId)!.tasks) {
      const run = this.runs.get(projectId)!
      if (run.status !== 'running') return
      if (t.status !== 'failed' || !t.outOfMoney || !isLead(t)) continue
      const share = this.shareOf(run)
      if (share < 2 * MONEY.minTopUpUsd || (t.topUps ?? 0) >= MAX_TOP_UPS) continue
      const topUps = (t.topUps ?? 0) + 1
      if (!t.branch && t.runId && (await this.pickUp(t.runId, share))) this.put(this.patch(this.runs.get(projectId)!, t.key, { status: 'running', outOfMoney: undefined, reason: undefined, topUps }))
      else {
        const again = retryTask(this.runs.get(projectId)!, this.readTasks(run), t.key)
        this.put(this.patch(again, t.key, { topUps }))
      }
    }
  }

  /** Something the running agents told each other, for the plan to show. */
  addCrewNote(projectId: string, note: CrewNote): void {
    const run = this.runs.get(projectId)
    if (run) this.put({ ...run, crew: [...(run.crew ?? []), note].slice(-CREW_NOTES) })
  }

  /** The build ran out of time: carry it on by itself a couple of times, then leave it for Try again (which also carries on). */
  private carryOn(run: PlanRunState, task: TaskRun, e: Extract<RunEvent, { type: 'run.finished' }>): void {
    const times = (task.timeouts ?? 0) + 1
    const later = `${e.reason ?? 'It ran out of time.'} Try again carries on from there.`
    if (times > MAX_CARRY_ON) return this.put(this.patch(run, task.key, { status: 'failed', timeouts: times, reason: later }))
    this.put(this.patch(run, task.key, { timeouts: times, reason: 'Ran out of time. Carrying on where it stopped.' }))
    void this.pickUp(e.runId).then((ok) => {
      const now = this.runs.get(run.projectId)
      if (ok || !now || now.status === 'stopped') return
      if (now.tasks.find((t) => t.key === task.key)?.runId !== e.runId) return
      this.update(run.projectId, task.key, { status: 'failed', reason: later })
      void this.pump(run.projectId)
    })
  }

  /** Every run event passes through here. */
  onEvent(e: RunEvent): void {
    const look = this.findLook(e.runId)
    if (look) return this.onLookEvent(look, e)
    const goalLook = this.findGoalLook(e.runId)
    if (goalLook) return this.onGoalLookEvent(goalLook, e)
    const hit = this.findRun(e.runId)
    if (!hit) {
      // Landed by hand: it may be one of a plan's tasks.
      if (e.type === 'run.finished' && e.status === 'passed') for (const r of this.runs.values()) if (r.tasks.some((t) => t.status === 'failed' && t.branch)) void this.noticeLanded(r.projectId, r.status === 'running' || r.status === 'blocked')
      return
    }
    const { run, task, role } = hit
    if (e.type === 'node.finished' || e.type === 'gate.result') {
      const usd = e.costUsd ?? 0
      const tokens = e.tokens ?? 0
      const summary = e.type === 'node.finished' && e.nodeId === 'build' && role === 'build' && e.status === 'passed' ? e.summary : undefined
      const review = e.type === 'gate.result' && e.nodeId === 'review' && role === 'build' ? e.detail : undefined
      // The builder's guesses ride on its last message: kept apart, so later tasks are told only the handoff.
      const guesses = summary ? guessesIn(summary) : []
      const said = summary ? withoutGuesses(summary).slice(-500) : ''
      if (usd || tokens || summary || review)
        this.put(
          this.patch(run, task.key, {
            costUsd: task.costUsd + usd,
            tokens: task.tokens + tokens,
            ...(said ? { summary: said } : {}),
            ...(guesses.length || task.guesses ? { guesses: mergeGuesses(task.guesses, guesses) } : {}),
            ...(review ? { review } : {})
          })
        )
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
      const events = this.deps.readEvents(e.runId)
      const branch = e.branch ?? foldRun(events)?.branch
      run = this.learn(run, task, events)
      if (branch) this.put(this.patch(run, task.key, { status: 'landing', branch, reason: undefined }))
      else this.put(this.patch(run, task.key, { status: 'failed', reason: 'It finished without leaving a branch.' }))
      // Hands-off: what the builder guessed goes to the proxy, which answers what the person's picks decide.
      if (branch && answersFromPicks(run) && this.runs.get(run.projectId)?.tasks.find((t) => t.key === task.key)?.guesses?.some((g) => !g.answer)) this.deps.onGuesses?.(run.projectId, task.key)
    } else if (e.status === 'interrupted' && e.reason?.includes(RAN_OUT_OF_TIME)) {
      this.carryOn(run, task, e)
    } else if (e.status === 'interrupted') {
      this.put({ ...run, status: 'interrupted' })
    } else if (e.status === 'budget') {
      const v = foldRun(this.deps.readEvents(e.runId))
      // It had money left and still needed far more than its kind of task does: a person should look before more goes in.
      if (v && v.ceilingUsd - v.spentUsd > MONEY.minTopUpUsd) this.put(this.patch(run, task.key, { status: 'failed', reason: `Used $${v.spentUsd.toFixed(2)}, twice what a task like this gets, and is not done. Try again carries on where it stopped.` }))
      else this.put(this.patch(run, task.key, { status: 'failed', outOfMoney: true, reason: 'The plan’s limit is used up. Raise it and this carries on where it stopped.' }))
    } else {
      this.put(this.patch(run, task.key, { status: 'failed', reason: e.reason }))
    }
  }

  private landingFinished(run: PlanRunState, task: TaskRun, e: Extract<RunEvent, { type: 'run.finished' }>): void {
    const passed = e.status === 'passed'
    if (e.status === 'interrupted') return this.put({ ...run, status: 'interrupted' })
    if (passed) return this.put(this.patch(run, task.key, { status: 'landed', landRunId: undefined, reason: undefined }))
    // The base moved under it, which is what happens with several landing: try again on the new base.
    if (e.reason.includes(BASE_MOVED) && task.landAttempts < MAX_LAND_ATTEMPTS) {
      return this.put(this.patch(run, task.key, { landRunId: undefined, landAttempts: task.landAttempts + 1 }))
    }
    this.put(this.patch(run, task.key, { status: 'failed', landRunId: undefined, reason: e.reason, ...(e.status === 'budget' ? { outOfMoney: true } : {}) }))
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
    if (run.status === 'running') {
      const landed = await this.landedAnyway(project, run)
      if (landed.size) this.runs.set(projectId, this.markLanded(projectId, landed))
      await this.topUp(projectId)
      run = this.runs.get(projectId)!
    }

    let left = run.limitUsd - spentOf(run)
    run = { ...run, needsMoney: false }
    // Out of usage: what runs waits for the reset by itself, and nothing new is started into the same wall.
    const outUntil = this.deps.buildersOutUntil?.() ?? null
    if (outUntil !== null) this.later(projectId, Math.max(1000, outUntil - (this.deps.now?.() ?? Date.now())))
    else if (left > MIN_START_USD || run.limitUsd <= 0) {
      const ready = readyToStart(run, tasks)
      const byId = new Map(tasks.map((x) => [x.id, x]))
      const text = ready.length ? fs.readFileSync(path.join(project.path, run.planFile), 'utf8') : ''
      const dependents = dependentsOf(tasks)
      const web = looksLikeWebApp(project.path)
      // Which tasks go together, before any money is given out. A short chain, or tasks in one part of the app, are built
      // in one session: later ones reuse what the first one read and cached. The first usable version gets its own.
      const taken = new Set(ready.map((t) => t.id))
      const sessions: { t: TaskRun; plan: PlanTask; chain: string[] }[] = []
      for (const t of ready) {
        const plan = byId.get(t.id)
        if (!plan) continue
        const alone = process.env.AGENT_SHIP_GROUP_TASKS === '0' || kindOf(plan) === 'slice'
        const chain = alone ? [t.id] : smallEnough(text, chainFrom(run, tasks, t.id, undefined, [...taken])).filter((id, i) => i === 0 || kindOf(byId.get(id)!) !== 'slice')
        for (const id of chain) taken.add(id)
        sessions.push({ t, plan, chain })
      }
      // Whatever is left is shared by every task about to start, so sessions in parallel cannot together pass the limit
      // and none takes another's part.
      const share = left / (sessions.reduce((n, s) => n + s.chain.length, 0) + run.tasks.filter((t) => t.status === 'running' && isLead(t)).length || 1)
      for (const { t, plan, chain } of sessions) {
        const group = chain.map((id) => byId.get(id)!)
        const kind = heaviest(group.map(kindOf))
        const size = groupSize(group.map(sizeOf))
        // A task tried before starts where its last try ended up; one of a kind that needed more before starts there too.
        const tries = t.tries ?? 0
        const retried = tries ? route({ role: 'build', quality: run.quality, kind, size, attempt: tries + 1 }) : undefined
        const floor = retried ? learnFloor(run.floors?.[kind], retried) : run.floors?.[kind]
        const opts = { tasks: chain.length, quality: run.quality, kind, size, dependents: Math.max(...group.map((g) => dependents[g.id] ?? 0)), floor, ui: web || SEEN.has(kind) } as const
        const first = route({ role: 'build', quality: opts.quality, kind, size, dependents: opts.dependents, floor })
        // A chain spends the shares of all its tasks, never more than is left, and never starts with less than
        // tasks like it typically cost: a build that runs out halfway spends the money and lands nothing.
        const need = Math.max(minTaskUsd(kind, chain.length), startCostUsd(group, tasks, run))
        const limitUsd = run.limitUsd > 0 ? Math.min(left, Math.max(share * chain.length, need)) : undefined
        if (limitUsd !== undefined && limitUsd < need) {
          run = { ...run, needsMoney: true }
          this.runs.set(projectId, run)
          continue
        }
        if (limitUsd !== undefined) left -= limitUsd
        const r = await this.deps.engine.start({
          projectId,
          projectName: project.name,
          projectPath: project.path,
          flowSlug: PLAN_TASK_FLOW,
          blueprint: buildTaskBlueprint(opts),
          limitUsd,
          inputs: { plan: run.planFile, base: run.base, test: run.test, task: briefOf(text, group), handoff: (handoffFor(run, plan) || 'None: this task builds on nothing earlier.') + besideYou(run, sessions.filter((s) => s.t.key !== t.key)), ids: group.map((t) => t.id).join(',') }
        })
        run = this.runs.get(projectId)!
        if (r.ok) {
          run = this.patch(run, t.key, { status: 'running', runId: r.runId, reason: undefined, kind, model: (this.deps.modelLabel ?? describeRoute)(first), tries: tries + 1 })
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
    // Hands-on: a finished task waits for the person to land it.
    if (landing && holdsLanding(run) && !landing.landOk) {
      if (!landing.waitsForYou) this.put(this.patch(run, landing.key, { waitsForYou: true, reason: 'Built and reviewed. Land it when you have looked.' }))
    } else if (landing) await this.startLanding(project, run, landing)
    run = this.runs.get(projectId)!
    // A goal whose tasks just landed is checked first; the look at the whole result waits for it.
    if (run.status === 'running' && run.checkGoals && !run.goalLook && run.qa?.status !== 'running' && outUntil === null) {
      await this.startGoalLook(project, run, tasks)
      run = this.runs.get(projectId)!
    }
    if (run.status === 'running' && wantsQa(run) && !run.goalLook && outUntil === null) {
      await this.startLook(project, run)
      run = this.runs.get(projectId)!
    }

    run = settle(run, tasks)
    this.put({ ...run, status: overallStatus(run) })
  }

  /**
   * A task that passed only after climbing (a retry, a stronger model) teaches the run:
   * later tasks of its kind start at what finally worked.
   */
  private learn(run: PlanRunState, task: TaskRun, events: readonly RunEvent[]): PlanRunState {
    const last = [...events].reverse().find((x): x is Extract<RunEvent, { type: 'node.started' }> => x.type === 'node.started' && x.nodeId === 'build' && Boolean(x.model))
    if (!last?.model || !last.effort || !task.kind) return run
    const used = { model: last.model, effort: last.effort } as ModelPick
    run = this.patch(run, task.key, { model: (this.deps.modelLabel ?? describeRoute)(used) })
    if (last.attempt <= 1 && (task.tries ?? 1) <= 1) return run
    return { ...run, floors: { ...run.floors, [task.kind]: learnFloor(run.floors?.[task.kind], used) } }
  }

  /** Everything landed: use the product, score it, and queue what would make it better. */
  private async startLook(project: PlanProject, run: PlanRunState): Promise<void> {
    if (!this.deps.engine.hasRoom()) return this.later(project.id, RETRY_START_MS)
    const qa = run.qa!
    const previous = qa.round
      ? `Your last look, before the latest round of polish: ${qa.summary ?? ''} Scores then: works ${qa.scores?.works}, looks ${qa.scores?.looks}, feels ${qa.scores?.feels}. Check that round's tasks really landed well before judging again.`
      : ''
    const left = run.limitUsd > 0 ? run.limitUsd - spentOf(run) : undefined
    const r = await this.deps.engine.start({
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      flowSlug: PLAN_QA_FLOW,
      blueprint: buildQaBlueprint({ quality: run.quality, maxTasks: QA_MAX_TASKS }),
      limitUsd: left,
      inputs: { plan: run.planFile, previous, maxTasks: String(QA_MAX_TASKS), focus: '' }
    })
    run = this.runs.get(project.id)!
    if (r.ok) this.put({ ...run, qa: { ...run.qa!, round: run.qa!.round + 1, runId: r.runId, status: 'running' } })
    else if (r.error === ENGINE_FULL) this.later(project.id, RETRY_START_MS)
    else this.put({ ...run, qa: { ...run.qa!, status: 'failed', maxRounds: run.qa!.round }, note: `Could not try the result: ${r.error}` })
  }

  /**
   * With "check each goal as it lands" on: the first goal whose own tasks have all landed, and that has not been
   * checked since, is looked at on its own. The look only checks; fixes still come from the look at the end.
   */
  private async startGoalLook(project: PlanProject, run: PlanRunState, tasks: readonly PlanTask[]): Promise<void> {
    const read = (rel: string): string => {
      try {
        return fs.readFileSync(path.join(project.path, rel), 'utf8')
      } catch {
        return ''
      }
    }
    const left = run.limitUsd > 0 ? run.limitUsd - spentOf(run) : undefined
    if (left !== undefined && left < QA_MIN_USD) return
    const next = goalToCheck(goalsOf(read(OVERVIEW_FILE), read(DIRECTION_FILE)), tasks, run)
    if (!next) return
    if (!this.deps.engine.hasRoom()) return this.later(project.id, RETRY_START_MS)
    const all = [next.goal, ...(next.also ?? [])]
    // Hands-off: a goal that fails gets one fix, built with the plan, and is checked again once it lands.
    const fixable = fixesUntilPass(run) ? all.filter((g) => (run.fixTries?.[g] ?? 0) < FIX_LOOP_MAX) : []
    const maxTasks = Math.min(fixable.length, QA_MAX_TASKS)
    const tasksWord = maxTasks
      ? `For each of ${fixable.join(', ')} that fails, give one task that fixes it, with "goal" set to it; give no other tasks.`
      : 'Give no tasks.'
    const focus =
      all.length === 1
        ? `This look is about one goal only: ${next.goal}, whose tasks have just landed. Check that goal and no other, and put only it in "goals". ${tasksWord}`
        : `This look is about the goals the foundation delivers, which has just landed: ${all.join(', ')}. Check those goals and no other, and put only them in "goals". ${tasksWord}`
    const looked = { ...run.goalLooked, ...Object.fromEntries(all.map((g) => [g, next.sig])) }
    const r = await this.deps.engine.start({
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      flowSlug: PLAN_QA_FLOW,
      blueprint: buildQaBlueprint({ quality: run.quality, maxTasks }),
      // Several goals in one look get twice one goal's share: still less than a look for each.
      limitUsd: Math.min(left ?? Infinity, GOAL_LOOK_USD * (all.length > 1 ? 2 : 1)),
      inputs: {
        plan: run.planFile,
        previous: '',
        maxTasks: String(maxTasks),
        focus
      }
    })
    run = this.runs.get(project.id)!
    if (r.ok) this.put({ ...run, goalLook: { goal: next.goal, runId: r.runId, ...(next.also ? { also: next.also } : {}) }, goalLooked: looked })
    else if (r.error === ENGINE_FULL) this.later(project.id, RETRY_START_MS)
    // Could not start: not tried again until another of its tasks lands.
    else this.put({ ...run, goalLooked: looked })
  }

  private findGoalLook(runId: string): PlanRunState | null {
    for (const run of this.runs.values()) if (run.goalLook?.runId === runId) return run
    return null
  }

  private onGoalLookEvent(run: PlanRunState, e: RunEvent): void {
    const qa = run.qa ?? { round: 0, maxRounds: 0, status: 'idle' as const, spentUsd: 0, tokens: 0 }
    if (e.type === 'node.finished' || e.type === 'gate.result') {
      if (e.costUsd || e.tokens) this.put({ ...run, qa: { ...qa, spentUsd: qa.spentUsd + (e.costUsd ?? 0), tokens: qa.tokens + (e.tokens ?? 0) } })
      return
    }
    if (e.type !== 'run.finished') return
    const look = run.goalLook!
    const goals = [look.goal, ...(look.also ?? [])]
    const answer = e.status === 'passed' ? lookAnswer(this.deps.readEvents(e.runId)) : null
    const mine = Object.fromEntries(goals.filter((g) => answer?.checks[g]).map((g) => [g, answer!.checks[g]]))
    const landed = run.tasks.filter((t) => t.status === 'landed').map((t) => t.key)
    const next: PlanRunState = { ...run, goalLook: undefined, qa: recordChecks(qa, mine, landed, e.runId) }
    // Asked for by the person: it only checks. Nothing more is built or started.
    if (look.manual) {
      this.put(next.status === 'running' ? next : { ...next, note: e.status === 'passed' ? undefined : `Checking the goals did not finish: ${e.reason}` })
      return
    }
    // Hands-off: each goal that failed gets one fix (a few at most per goal), built with the plan; it is checked again once that lands.
    const fixes = fixesUntilPass(run)
      ? (answer?.tasks ?? []).filter((t, i, all) => t.goal && goals.includes(t.goal) && mine[t.goal]?.verdict === 'fail' && (run.fixTries?.[t.goal] ?? 0) < FIX_LOOP_MAX && all.findIndex((x) => x.goal === t.goal) === i)
      : []
    if (!fixes.length) {
      this.put(next)
      if (run.status !== 'stopped') void this.pump(run.projectId)
      return
    }
    const fixTries = { ...run.fixTries }
    for (const f of fixes) fixTries[f.goal!] = (fixTries[f.goal!] ?? 0) + 1
    this.put({ ...next, fixTries, status: next.status === 'finished' ? 'running' : next.status })
    const project = this.deps.project(run.projectId)
    if (!project) return
    void this.addFixes(project, this.runs.get(run.projectId)!, fixes, `Fix ${fixes.map((f) => f.goal).join(', ')}: its check failed`).then((error) => {
      const now = this.runs.get(run.projectId)!
      if (error) return this.put({ ...now, note: error })
      if (now.status !== 'stopped') void this.pump(run.projectId)
    })
  }

  private findLook(runId: string): PlanRunState | null {
    for (const run of this.runs.values()) if (run.qa?.runId === runId) return run
    return null
  }

  private onLookEvent(run: PlanRunState, e: RunEvent): void {
    const qa = run.qa!
    if (e.type === 'node.finished' || e.type === 'gate.result') {
      if (e.costUsd || e.tokens) this.put({ ...run, qa: { ...qa, spentUsd: qa.spentUsd + (e.costUsd ?? 0), tokens: qa.tokens + (e.tokens ?? 0) } })
      return
    }
    if (e.type !== 'run.finished' || run.status === 'stopped') return
    void this.lookFinished(run.projectId, e).then(() => this.pump(run.projectId))
  }

  /** Reads the look's answer; polish tasks go into the plan, committed, and are built like any other. */
  private async lookFinished(projectId: string, e: Extract<RunEvent, { type: 'run.finished' }>): Promise<void> {
    let run = this.runs.get(projectId)!
    const project = this.deps.project(projectId)
    if (e.status === 'interrupted') return this.put({ ...run, status: 'interrupted' })
    const answer = e.status === 'passed' ? lookAnswer(this.deps.readEvents(e.runId)) : null
    if (!project || !answer) {
      // One look that went wrong is not worth more money: the product stands as built.
      return this.put({ ...run, qa: { ...run.qa!, status: 'failed', runId: undefined, maxRounds: run.qa!.round }, note: `Trying the result out did not finish: ${e.reason}` })
    }
    // Each goal it checked, against the person's own words, with what had landed by then.
    run = { ...run, qa: recordChecks(run.qa!, answer.checks, run.tasks.filter((t) => t.status === 'landed').map((t) => t.key), e.runId) }
    this.runs.set(projectId, run)
    const verdict = qaVerdict(answer.scores, answer.verdict, answer.tasks.length)
    const fixes = answer.tasks.slice(0, QA_MAX_TASKS)
    const scored = { runId: undefined, verdict, scores: answer.scores, summary: answer.summary }
    // Suggest: the fixes wait for the person. Nothing joins the plan, and nothing more is spent, until they pick.
    if (afterBuildOf(run) === 'suggest' && fixes.length) return this.put({ ...run, qa: { ...run.qa!, ...scored, status: 'review', suggested: fixes } })
    const lastRound = run.qa!.round >= run.qa!.maxRounds
    if (verdict === 'polish' && !lastRound) {
      const error = await this.addFixes(project, run, fixes, `Polish round ${run.qa!.round}: ${fixes.length} tasks from trying the result`)
      run = this.runs.get(projectId)!
      if (error) return this.put({ ...run, qa: { ...run.qa!, status: 'failed', runId: undefined }, note: error })
    }
    run = this.runs.get(projectId)!
    this.put({ ...run, qa: { ...run.qa!, ...scored, status: 'done' } })
  }

  /**
   * The person's answer to a look's suggested fixes: the ones picked join the plan and are built; none picked, and
   * the plan is done as it stands. After the picked ones land, the result is tried out again while looks remain.
   */
  async reviewFixes(projectId: string, picks: readonly unknown[]): Promise<{ ok: boolean; error?: string }> {
    let run = this.runs.get(projectId)
    const project = this.deps.project(projectId)
    if (!run || !project || run.qa?.status !== 'review') return { ok: false, error: 'There are no suggested fixes waiting.' }
    const chosen = pickFixes(run.qa.suggested, picks)
    if (!chosen.length) {
      this.put({ ...run, qa: { ...run.qa, status: 'done', suggested: undefined, verdict: 'ship' } })
      return { ok: true }
    }
    const error = await this.addFixes(project, run, chosen, `Polish round ${run.qa.round}: ${chosen.length} of ${run.qa.suggested?.length ?? chosen.length} suggested fixes, picked by hand`)
    run = this.runs.get(projectId)!
    if (error) {
      this.put({ ...run, note: error })
      return { ok: false, error }
    }
    this.put({ ...run, status: 'running', note: undefined, qa: { ...run.qa!, status: 'done', suggested: undefined, verdict: 'polish' } })
    await this.pump(projectId)
    return { ok: true }
  }

  /** Writes fixes into the plan as one chain, marked with the try-out they came from, and commits it. Returns an error, or null. */
  private async addFixes(project: PlanProject, run: PlanRunState, fixes: readonly SuggestedFix[], message: string): Promise<string | null> {
    const file = path.join(project.path, run.planFile)
    let text: string
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      return `${run.planFile} could not be read.`
    }
    let prev: string | null = null
    // In a chain, so one round's polish is built in order and each sees the last.
    for (const t of fixes) {
      // The first of them follows what it fixes: the last built task of its goal.
      const last = prev ?? (t.goal ? parsePlan(text).filter((x) => x.done && x.covers?.includes(t.goal!)).at(-1)?.id : undefined)
      const added = addTask(text, t.title, t.doneWhen, last ? [last] : [], { detail: t.detail, inApp: t.inApp, ...polishLabel(t.kind, t.size), polishRound: run.qa?.round || 1, covers: t.goal ? [t.goal] : [] })
      text = added.text
      prev = added.id
    }
    fs.writeFileSync(file, text)
    const committed = await commitPaths(project.path, [run.planFile], message, this.exec)
    return committed.ok ? null : `Could not commit the polish tasks: ${committed.error}`
  }

  private async startLanding(project: PlanProject, run: PlanRunState, task: TaskRun): Promise<void> {
    if (!task.branch) return this.update(project.id, task.key, { status: 'failed', reason: 'Nothing to land.' })
    const r = await this.deps.engine.start({
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      flowSlug: LAND_FLOW,
      blueprint: buildLandBlueprint({ branch: task.branch, base: run.base, testCommand: run.test, resolveConflicts: true, message: landMessage(run, task), about: aboutTask(run, task) }),
      // Merging and testing are free; only conflicts and repairs cost, and they come out of the plan's limit.
      limitUsd: run.limitUsd > 0 ? Math.max(MONEY.minRunLimitUsd, run.limitUsd - spentOf(run)) : undefined,
      inputs: { branch: task.branch }
    })
    if (r.ok) this.update(project.id, task.key, { landRunId: r.runId })
    else if (r.error === ENGINE_FULL) this.later(project.id, RETRY_START_MS)
    else this.update(project.id, task.key, { status: 'failed', reason: r.error })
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

  private later(projectId: string, ms: number): void {
    if (this.deps.timers === false || this.timers.has(projectId)) return
    this.timers.set(
      projectId,
      setTimeout(() => {
        this.timers.delete(projectId)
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

  /** The project is forgotten: its plan run stops, and no record of it is kept. */
  forget(projectId: string): void {
    if (this.runs.get(projectId)) this.stop(projectId)
    this.runs.delete(projectId)
    this.clearTimer(projectId)
    fs.rmSync(this.file(projectId), { force: true })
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
        this.runs.set(s.projectId, withoutPullRequests(s.status === 'running' ? { ...s, status: 'interrupted' } : s))
      } catch {
        /* an unreadable record is skipped, not fatal */
      }
    }
  }
}

interface LookAnswer {
  verdict: 'ship' | 'polish'
  scores: QaScores
  summary: string
  tasks: { title: string; detail: string; doneWhen: string; inApp: string; kind: string; size: string; goal?: string }[]
  /** Each goal it checked against the person's own words. */
  checks: Record<string, GoalCheck>
}

const GOAL_ID = /^[MD]\d{1,3}$/

/** The most one look at a single goal may spend. */
const GOAL_LOOK_USD = 2
/** The most one check of every goal, asked for by the person, may cost. */
const CHECK_NOW_USD = 3

const score = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? Math.max(1, Math.min(10, Math.round(x))) : 0)
const text = (x: unknown): string => (typeof x === 'string' ? x.trim() : '')

/** The look's structured answer, from its run's events. Anything malformed is no answer: never a guess. */
export function lookAnswer(events: readonly RunEvent[]): LookAnswer | null {
  const done = [...events].reverse().find((e): e is Extract<RunEvent, { type: 'node.finished' }> => e.type === 'node.finished' && e.nodeId === 'qa' && e.status === 'passed')
  if (!done) return null
  let raw: unknown
  try {
    raw = JSON.parse(done.summary)
  } catch {
    return null
  }
  const o = raw as { verdict?: unknown; scores?: Record<string, unknown>; summary?: unknown; tasks?: unknown; goals?: unknown }
  const scores = { works: score(o.scores?.works), looks: score(o.scores?.looks), feels: score(o.scores?.feels) }
  if (!scores.works || !scores.looks || !scores.feels) return null
  const tasks = (Array.isArray(o.tasks) ? o.tasks : [])
    .map((t: Record<string, unknown>) => {
      const goal = text(t?.goal).toUpperCase()
      return { title: text(t?.title), detail: text(t?.detail), doneWhen: text(t?.doneWhen), inApp: text(t?.inApp), kind: text(t?.kind), size: text(t?.size), ...(GOAL_ID.test(goal) ? { goal } : {}) }
    })
    .filter((t) => t.title && t.doneWhen)
  const checks: Record<string, GoalCheck> = {}
  for (const g of Array.isArray(o.goals) ? o.goals.slice(0, 40) : []) {
    const id = text((g as Record<string, unknown>)?.id).toUpperCase()
    const verdict = (g as Record<string, unknown>)?.verdict
    if (!GOAL_ID.test(id) || (verdict !== 'pass' && verdict !== 'fail' && verdict !== 'unsure')) continue
    checks[id] = { verdict, saw: text((g as Record<string, unknown>)?.saw).slice(0, 300) }
  }
  return { verdict: o.verdict === 'ship' ? 'ship' : 'polish', scores, summary: text(o.summary), tasks, checks }
}
