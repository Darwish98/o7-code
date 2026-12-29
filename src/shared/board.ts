// The Board's brain. Pure: plain data in, ranked work items out, so the rules
// for "what needs a human" can be tested without a window.
import { tally, type PlanRunState, type TaskRun } from './plan/planRun'
import { LAND_FLOW, PLAN_QA_FLOW, PLAN_TASK_FLOW } from './flows/patterns'
import { isActive, type NodeState, type RunView } from './flows/runs'

export type Lane = 'needs' | 'planned' | 'running' | 'ready' | 'done'
export const LANES: readonly Lane[] = ['needs', 'planned', 'running', 'ready', 'done']

/** A branch older than this is probably somebody's abandoned experiment. */
export const STALE_BRANCH_MS = 14 * 24 * 60 * 60 * 1000
/** How long after a landing a session is still told as the one Agent Ship landed. Done itself keeps everything. */
export const DONE_WINDOW_MS = 24 * 60 * 60 * 1000

export interface SessionLite {
  sessionId: string
  name: string
  role: string
  task: string
  status: string
  projectId: string
  live: boolean
  /** Actually mid-turn. A live session that is idle is open, but its work is finished for now. */
  working: boolean
  needsInput: boolean
  /** What a blocked session is waiting on ("permission prompt", "input needed"...). */
  waitingFor: string
  lastActive: number
  cwd: string
  /** Uncommitted files and unmerged commits in this session's checkout. */
  dirtyFiles: number
  aheadCommits: number
  /** When we noticed that work it held was committed by you, not by a landing (see useHandledByHand). */
  handledAt?: number
  branch: string
  contextTokens: number
  contextLimit: number
  pid?: number
}

export interface BranchLite {
  projectId: string
  branch: string
  ahead: number
  lastCommitAt: number
  subject: string
}

export interface BoardInput {
  now: number
  runs: RunView[]
  sessions: SessionLite[]
  branches: BranchLite[]
  /** Failed runs the user has already looked at and dismissed. */
  acknowledged: ReadonlySet<string>
  /** Approved plans. Their tasks are on the board from the start, even before any agent runs. */
  plans?: readonly PlanRunState[]
  /** The projects on the Board. When given, work in any other (a project the person removed) is not shown. */
  projects?: ReadonlySet<string>
}

export type Verification =
  | { state: 'verified'; by: string }
  | { state: 'failed'; by: string }
  | { state: 'unverified' }

export type StageId = 'build' | 'test' | 'merge' | 'land'
/** `manual`: it happened, but by your hand and outside Agent Ship. Not the same as passed. */
export type StageState = NodeState | 'skipped' | 'manual' | 'paused'

/** One step of a task's life. A task is often several real sessions and runs
 *  (the author, its gate, the landing run); the four stages tell them as one
 *  story, and clicking a stage leads to the real thing behind it. */
export interface PipelineStage {
  id: StageId
  label: string
  state: StageState
  /** One line saying what this stage is or did. */
  note: string
}

export const STAGE_LABEL: Record<StageId, string> = { build: 'Build', test: 'Test', merge: 'Merge', land: 'Ship' }

/** One thing a task is made of. A task is a card; these are what is inside it. */
export interface TaskPart {
  kind: 'session' | 'flow' | 'branch' | 'landing'
  label: string
}

export interface WorkItem {
  /** Stable across refreshes, so selection survives a poll. */
  id: string
  /** What the card's main action works on: the part that decided its lane. The
   *  other parts (see `parts`) ride along on the same card. */
  kind: 'run' | 'session' | 'branch' | 'plan'
  lane: Lane
  projectId: string
  title: string
  subtitle: string
  updatedAt: number
  /** Why this is in "Needs you". Empty for other lanes. */
  reasons: string[]
  /** Higher sorts first within a lane. */
  priority: number
  run?: RunView
  session?: SessionLite
  branch?: BranchLite
  verification?: Verification
  /** Build → Test → Merge → Land, for every kind of task. */
  pipeline: PipelineStage[]
  /** Everything this task is made of: its session(s), flow, branch and landing. */
  parts: TaskPart[]
  /** The run that is landing (or tried to land) this branch. */
  landRun?: RunView
  /** A task of an approved plan that has no run yet, or needs a person without one. */
  planTask?: TaskRun
  /** Sessions or runs that produced this branch. */
  authors: string[]
  /** The real sessions behind `authors`, so a stage can open them. */
  authorSessions: SessionLite[]
  /** A look at the running app: the goals it checks (none when it tries the whole result out), and how they came out once it is done. */
  look?: { goals: string[]; result?: { total: number; pass: number; fail: number } }
  stale?: boolean
}

export interface BoardModel {
  items: WorkItem[]
  byLane: Record<Lane, WorkItem[]>
  /** Sessions too old to show; surfaced as a count so nothing silently vanishes. */
  spendTodayUsd: number
  attentionByProject: Map<string, number>
}

const startOfDay = (t: number): number => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Did a gate in this run prove the work? Only a passed gate counts; a run
 *  with no gate at all is honestly "unverified". */
/** A gate that checks the work (a command, a person). A gate that only decides whether to go round again (an agent asked "is the plan done?", the plan's tick-boxes) says nothing about whether the work is right, and its "failure" is progress, not a problem. */
/** A question gate (askOnly) only relays a question, and an independent reviewer (agent with repairOnFail) is a check of the work like a test is. */
const isTestGate = (n: RunView['blueprint']['nodes'][number]): boolean =>
  n.kind === 'gate' &&
  (n.config.check === 'command' || (n.config.check === 'human' && !n.config.askOnly) || (n.config.check === 'agent' && Boolean(n.config.repairOnFail)))

export function verificationOf(run: RunView): Verification {
  const gates = run.blueprint.nodes.filter(isTestGate)
  const failed = gates.find((g) => run.nodes[g.id]?.state === 'failed')
  if (run.status !== 'passed' && failed) return { state: 'failed', by: failed.label || 'gate' }
  // A run that stopped because a step failed (the builder could not commit, it
  // ran out of money) did not produce verified work either, and its branch must
  // not read as merely "unverified", which looks like nobody has looked yet.
  if (run.status === 'failed' || run.status === 'budget') {
    const broke = run.blueprint.nodes.find((n) => n.kind !== 'trigger' && (n.kind !== 'gate' || isTestGate(n)) && run.nodes[n.id]?.state === 'failed')
    if (broke) return { state: 'failed', by: broke.label || broke.kind }
  }
  if (!gates.length) return { state: 'unverified' }
  const allPassed = gates.every((g) => run.nodes[g.id]?.state === 'passed')
  if (run.status === 'passed' && allPassed) {
    return { state: 'verified', by: gates.map((g) => g.label || 'gate').join(', ') }
  }
  return { state: 'unverified' }
}

/** What a run was asked to do, in the person's own words (its first line), or
 *  '' when it was given none. A card is titled by this, not by the playbook. */
export function askedOf(run: RunView): string {
  const asked = (run.inputs.task ?? run.inputs.brief ?? run.inputs.idea ?? '').trim().split(/\r?\n/)[0].trim()
  return asked.length > 100 ? `${asked.slice(0, 99)}…` : asked
}

const stage = (id: StageId, state: StageState, note: string): PipelineStage => ({ id, label: STAGE_LABEL[id], state, note })

/**
 * Collapses several node states into the one a stage shows. Only steps that
 * have actually run count: a stage with two gates reads "passed" once the first
 * has passed, and lights up again if the second then fails, instead of flickering
 * back to "running" the moment the first passes.
 */
function aggregate(states: NodeState[]): NodeState {
  if (states.includes('failed')) return 'failed'
  if (states.includes('awaiting')) return 'awaiting'
  if (states.includes('running')) return 'running'
  if (states.includes('passed')) return 'passed'
  return 'idle'
}

/** The pipeline of a flow run: each node feeds the stage its kind belongs to. */
export function pipelineForRun(run: RunView): PipelineStage[] {
  const groups: Record<StageId, { states: NodeState[]; names: string[] }> = {
    build: { states: [], names: [] },
    test: { states: [], names: [] },
    merge: { states: [], names: [] },
    land: { states: [], names: [] }
  }
  for (const n of run.blueprint.nodes) {
    // In a landing run the only agent is the one repairing a failing merge, which is part of testing.
    const id: StageId | null = n.kind === 'agent' ? (run.flowSlug === LAND_FLOW ? 'test' : 'build') : isTestGate(n) ? 'test' : n.kind === 'merge' ? 'merge' : n.kind === 'land' ? 'land' : null
    if (!id) continue
    groups[id].states.push(run.nodes[n.id]?.state ?? 'idle')
    groups[id].names.push(n.label || n.kind)
  }
  return (['build', 'test', 'merge', 'land'] as StageId[]).map((id) => {
    const g = groups[id]
    // A landing run starts from finished work: building happened before it.
    if (id === 'build' && run.flowSlug === LAND_FLOW) return stage('build', 'passed', 'Built before landing.')
    if (g.names.length === 0) return stage(id, 'skipped', 'Not part of this flow.')
    const state = aggregate(g.states)
    // A paused run did not fail: the step it was on is paused, and picks up where it stopped.
    if (run.status === 'interrupted' && (state === 'failed' || state === 'running')) return stage(id, 'paused', `${g.names.join(', ')}: paused. Its work is kept.`)
    return stage(id, state, g.names.join(', '))
  })
}

/** Uncommitted files and unmerged commits: work that exists but has not left the session. */
export function pendingWork(s: Pick<SessionLite, 'dirtyFiles' | 'aheadCommits'>): string {
  const parts: string[] = []
  if (s.dirtyFiles > 0) parts.push(`${s.dirtyFiles} uncommitted file${s.dirtyFiles === 1 ? '' : 's'}`)
  if (s.aheadCommits > 0) parts.push(`${s.aheadCommits} unmerged commit${s.aheadCommits === 1 ? '' : 's'}`)
  return parts.join(', ')
}

/**
 * The pipeline of a session working outside any flow. Build is only "running"
 * while it is actually mid-turn: an open session that has finished its
 * response has finished building, and whatever it left behind (uncommitted
 * files, unmerged commits) is what the later stages are waiting for.
 */
export function pipelineForSession(s: SessionLite): PipelineStage[] {
  if (s.live && s.needsInput) return [stage('build', 'awaiting', 'Waiting for your input.'), stage('test', 'idle', ''), stage('merge', 'idle', ''), stage('land', 'idle', '')]
  if (s.live && s.working) {
    return [stage('build', 'running', 'Working now.'), stage('test', 'idle', 'Nothing to test until it finishes.'), stage('merge', 'idle', ''), stage('land', 'idle', '')]
  }
  const done = s.live ? 'Finished its turn and is waiting for your next prompt.' : 'Finished.'
  const pending = pendingWork(s)
  if (!pending && s.handledAt !== undefined) {
    return [
      stage('build', 'passed', done),
      stage('test', 'skipped', 'No test was run through Agent Ship.'),
      stage('merge', 'manual', 'You committed and merged this yourself, outside Agent Ship.'),
      stage('land', 'manual', 'It is in your code now, put there by hand.')
    ]
  }
  if (!pending) {
    return [
      stage('build', 'passed', done),
      stage('test', 'skipped', 'No changes to test.'),
      stage('merge', 'skipped', 'Nothing to merge.'),
      stage('land', 'skipped', 'Nothing to ship.')
    ]
  }
  return [
    stage('build', 'passed', done),
    stage('test', 'idle', `${pending}. Commit them to a branch and they can be tested and shipped.`),
    stage('merge', 'idle', 'Waiting for a commit.'),
    stage('land', 'idle', 'Waiting for a commit.')
  ]
}

/**
 * The pipeline of finished work on a branch. Build is done by definition; Test
 * is what a gate said (in the run that built it, or in the landing run); Merge
 * and Land light up as the landing run reaches them.
 */
export function pipelineForBranch(verification: Verification, authors: string[], landRun?: RunView): PipelineStage[] {
  const build = stage('build', 'passed', authors.length ? `By ${authors.join(', ')}.` : 'Work is on the branch.')
  if (!landRun) {
    const test =
      verification.state === 'verified'
        ? stage('test', 'passed', `A gate passed: ${verification.by}.`)
        : verification.state === 'failed'
          ? stage('test', 'failed', `The gate "${verification.by}" failed on this branch.`)
          : stage('test', 'idle', 'Nothing has tested this yet. Shipping tests the merged result.')
    return [build, test, stage('merge', 'idle', 'Merges into the base in a scratch copy.'), stage('land', 'idle', 'Moves the base only after the merged result passes.')]
  }
  const land = pipelineForRun(landRun)
  const at = (id: StageId): PipelineStage => land.find((s) => s.id === id)!
  const test = at('test')
  return [
    build,
    test.state === 'skipped' ? stage('test', 'skipped', 'No test command was set. Landing without tests.') : test,
    at('merge'),
    at('land')
  ]
}

/**
 * The tasks of a plan that nothing else on the board shows: waiting, blocked, or
 * failed before it had a run. Once a task has a run, branch or landing, that card is
 * the task, so it is never on the board twice.
 */
function planItems(plan: PlanRunState): WorkItem[] {
  if (plan.status === 'finished') return []
  return plan.tasks.flatMap((t, i): WorkItem[] => {
    // A grouped task is on its group's card already.
    if (t.groupOf) return []
    const attention = t.status === 'failed' && !t.runId
    if (t.status !== 'waiting' && t.status !== 'blocked' && !attention) return []
    return [
      {
        id: `plan:${plan.projectId}:${t.key}`,
        kind: 'plan',
        lane: attention ? 'needs' : 'planned',
        projectId: plan.projectId,
        title: t.title,
        subtitle: `Task ${t.id}`,
        updatedAt: plan.startedAt,
        reasons: attention ? [t.reason ?? 'Needs you'] : [],
        // In plan order: the next to start sits at the top.
        priority: attention ? 70 : -i,
        pipeline: [],
        parts: [],
        authors: [],
        authorSessions: [],
        planTask: t
      }
    ]
  })
}

/** A look's card title: what it is checking, then what it checked. */
function lookTitle(goals: number, live: boolean): string {
  if (!goals) return live ? 'Trying it out' : 'Tried it out'
  return `${live ? 'Checking' : 'Checked'} ${goals} goal${goals === 1 ? '' : 's'}`
}

/**
 * How each finished look came out: the count kept when it finished, or, for a look from before counts were kept,
 * the plan's latest checks of its goals, which only the newest look of a project can claim.
 */
function withLookResults(items: WorkItem[], plans: readonly PlanRunState[]): WorkItem[] {
  const newest = new Map<string, number>()
  for (const it of items) if (it.look && it.run?.status === 'passed') newest.set(it.projectId, Math.max(newest.get(it.projectId) ?? 0, it.updatedAt))
  return items.map((it) => {
    if (!it.look || it.run?.status !== 'passed') return it
    const plan = plans.find((p) => p.projectId === it.projectId)
    const kept = plan?.qa?.looks?.find((l) => l.runId === it.run!.runId)
    const result = kept
      ? { total: kept.total, pass: kept.pass, fail: kept.fail }
      : newest.get(it.projectId) === it.updatedAt && plan?.qa?.checks && it.look.goals.length
        ? tally(plan.qa.checks, it.look.goals)
        : undefined
    return result?.total ? { ...it, look: { ...it.look, result } } : it
  })
}

function runItem(run: RunView, acknowledged: ReadonlySet<string>): WorkItem {
  const nameOf = (id?: string): string => {
    const n = run.blueprint.nodes.find((x) => x.id === id)
    return n?.label || n?.kind || ''
  }
  // A look at the running app has no build, test, merge or land: it says which goals it checks instead.
  const look = run.flowSlug === PLAN_QA_FLOW ? { goals: [...new Set((run.inputs.focus ?? '').match(/\b[MD]\d{1,3}\b/g) ?? [])] } : undefined
  const base = {
    id: `run:${run.runId}`,
    kind: 'run' as const,
    projectId: run.projectId,
    title: look ? lookTitle(look.goals.length, run.status === 'running' || run.status === 'awaiting') : askedOf(run) || run.blueprint.name,
    updatedAt: run.endedAt ?? run.startedAt,
    run,
    ...(look ? { look } : {}),
    pipeline: look ? [] : pipelineForRun(run),
    parts: [] as TaskPart[],
    authors: [] as string[],
    authorSessions: [] as SessionLite[]
  }

  if (run.status === 'awaiting') {
    const gate = run.blueprint.nodes.find((n) => n.id === run.currentNodeId)
    const detail = run.nodes[run.currentNodeId ?? '']?.detail
    // A builder's question is not an approval: it needs an answer.
    if (gate?.kind === 'gate' && gate.config.askOnly) {
      return { ...base, lane: 'needs', subtitle: 'Has a question for you', reasons: [`Question: ${detail || 'the builder asked something'}`], priority: 100 }
    }
    return { ...base, lane: 'needs', subtitle: `Waiting at ${gate?.label || 'a gate'}`, reasons: [`Approval needed: ${detail || 'review and approve to continue'}`], priority: 100 }
  }
  if (run.status === 'running') {
    return { ...base, lane: 'running', subtitle: look ? 'Using your app' : run.currentNodeId ? `Step: ${nameOf(run.currentNodeId)}` : 'Starting', reasons: [], priority: 50 }
  }
  const trouble = run.status === 'failed' || run.status === 'budget' || run.status === 'interrupted'
  if (trouble && !acknowledged.has(run.runId)) {
    const priority = run.status === 'budget' ? 90 : run.status === 'failed' ? 80 : 40
    const label = run.status === 'budget' ? 'Hit its budget' : run.status === 'interrupted' ? 'Interrupted' : 'Failed'
    return { ...base, lane: 'needs', subtitle: label, reasons: [`${label}: ${run.reason}`], priority }
  }
  return { ...base, lane: 'done', subtitle: run.status === 'passed' ? (run.flowSlug === LAND_FLOW ? 'Shipped' : 'Finished') : run.status === 'cancelled' ? 'Stopped' : run.reason, reasons: [], priority: 0 }
}

export function deriveBoard(input: BoardInput): BoardModel {
  const on = (projectId: string): boolean => !input.projects || input.projects.has(projectId)
  if (input.projects) input = { ...input, runs: input.runs.filter((r) => on(r.projectId)), sessions: input.sessions.filter((x) => on(x.projectId)), branches: input.branches.filter((b) => on(b.projectId)), plans: input.plans?.filter((p) => on(p.projectId)) }
  const { now, runs, sessions, branches, acknowledged } = input
  const items: WorkItem[] = []

  const runSessionIds = new Set<string>()
  for (const r of runs) for (const n of Object.values(r.nodes)) if (n.sessionId) runSessionIds.add(n.sessionId)

  // Which run produced which branch, so a branch can say how it was verified.
  const runByBranch = new Map<string, RunView>()
  for (const r of [...runs].sort((a, b) => a.startedAt - b.startedAt)) {
    for (const n of Object.values(r.nodes)) if (n.branch) runByBranch.set(`${r.projectId}:${n.branch}`, r)
  }
  const branchByKey = new Map(branches.map((b) => [`${b.projectId}:${b.branch}`, b]))
  const branchKeys = new Set(branchByKey.keys())

  // The latest attempt to land each branch. It is not a task of its own: it is
  // the Merge and Land stages of the branch's task.
  const landByBranch = new Map<string, RunView>()
  for (const r of [...runs].sort((a, b) => a.startedAt - b.startedAt)) {
    if (r.flowSlug === LAND_FLOW) landByBranch.set(`${r.projectId}:${r.inputs.branch ?? ''}`, r)
  }
  /** The landing run to show on a branch card, if it is about this state of the branch. */
  const landFor = (key: string): RunView | undefined => {
    const r = landByBranch.get(key)
    const b = branchByKey.get(key)
    if (!r || !b) return undefined
    // A run older than the branch's newest commit says nothing about it.
    return isActive(r.status) || r.startedAt >= b.lastCommitAt ? r : undefined
  }

  // Each plan task's current build run. Any earlier try is history once the task has moved on
  // (stopped, tried again, or waiting for more money): the task's own card says where it stands.
  const planProjects = new Set((input.plans ?? []).map((p) => p.projectId))
  const currentTries = new Set((input.plans ?? []).flatMap((p) => p.tasks.flatMap((t) => (t.runId ? [t.runId] : []))))

  /** A run's own landing, when it landed: shown on that run's card. */
  const landedBy = new Map<string, RunView>()
  for (const run of runs) {
    const isLand = run.flowSlug === LAND_FLOW
    // A plan task is one card from start to landed: a try that was stopped, failed or ran out is not a
    // card of its own once the task has moved on (waiting again, or on its next try).
    if (run.flowSlug === PLAN_TASK_FLOW && !isActive(run.status) && planProjects.has(run.projectId) && !currentTries.has(run.runId)) continue
    // Trying the result out is picked up again on Continue; a look stopped by a pause is not a result.
    if (run.flowSlug === PLAN_QA_FLOW && run.status === 'cancelled' && planProjects.has(run.projectId)) continue
    // Testing a merge for a pull request moved nothing. GitHub lands it; the task's own card tells that story.
    if (isLand && run.status === 'passed' && !run.blueprint.nodes.some((n) => n.kind === 'land')) continue
    if (isLand) {
      const key = `${run.projectId}:${run.inputs.branch ?? ''}`
      if (landFor(key) === run) continue // shown on the branch card
      // An old attempt at a branch that has moved on is history, not a to-do.
      if (branchKeys.has(key)) continue
      // Likewise one that a later attempt at the same branch replaced: a red
      // card for a landing that has since succeeded is noise, not a to-do.
      if (landByBranch.get(key) !== run) continue
      // A finished landing of work a run built is the end of that run's task, not a task of its own:
      // it goes on that run's card, so one piece of work is one card.
      const built = runByBranch.get(key)
      if (run.status === 'passed' && built && built.flowSlug !== LAND_FLOW && built !== run) {
        landedBy.set(built.runId, run)
        continue
      }
    }
    let item = runItem(run, acknowledged)
    // A plan task paused mid-build is not in trouble: it waits in Planned, and Continue picks it up where it stopped.
    if (run.flowSlug === PLAN_TASK_FLOW && run.status === 'interrupted' && currentTries.has(run.runId)) {
      item = { ...item, lane: 'planned', subtitle: 'Paused', reasons: [], priority: 10 }
    }
    // A finished run whose branch is still unmerged is represented by that
    // branch in "Ready to land", not twice.
    if (!isLand && item.lane === 'done' && run.status === 'passed' && run.branch && branchKeys.has(`${run.projectId}:${run.branch}`)) continue
    items.push(item)
  }
  // Each landed run carries its landing: Build and Test from the run, Merge and Land from the landing.
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const landing = it.run && landedBy.get(it.run.runId)
    if (!landing) continue
    const [build, test] = it.pipeline
    const landed = pipelineForRun(landing)
    items[i] = { ...it, landRun: landing, pipeline: [build, test, landed[2], landed[3]], updatedAt: Math.max(it.updatedAt, landing.endedAt ?? landing.startedAt) }
  }

  if (input.plans?.length) items.splice(0, items.length, ...withLookResults(items, input.plans))
  for (const plan of input.plans ?? []) items.push(...planItems(plan))

  const sessionsOf = new Map<string, SessionLite[]>()
  for (const s of sessions) {
    if (!s.branch) continue
    const key = `${s.projectId}:${s.branch}`
    sessionsOf.set(key, [...(sessionsOf.get(key) ?? []), s])
  }

  for (const b of branches) {
    const key = `${b.projectId}:${b.branch}`
    const run = runByBranch.get(key)
    // A plan task's branch is the task only once its build has passed: while it builds or is paused, its run
    // card is the task, and the branch of a try it moved on from is not work to land.
    if (run && run.flowSlug === PLAN_TASK_FLOW && planProjects.has(run.projectId) && (!currentTries.has(run.runId) || run.status !== 'passed')) continue
    const authorSessions = sessionsOf.get(key) ?? []
    const authors = [...(run ? [`${run.blueprint.name} run`] : []), ...authorSessions.map((s) => s.name)]
    const landRun = landFor(key)
    let verification: Verification = run ? verificationOf(run) : { state: 'unverified' }
    // The landing run's own test steps are the freshest word on this branch.
    if (landRun) {
      const failedGate = landRun.blueprint.nodes.find((n) => n.kind === 'gate' && landRun.nodes[n.id]?.state === 'failed')
      if (failedGate) verification = { state: 'failed', by: failedGate.label || 'gate' }
    }

    let lane: Lane = 'ready'
    let reasons: string[] = []
    let subtitle = b.subject
    // Trying to ship it counts as working on it: a dismissed conflict is not folded away with old work.
    const touched = Math.max(b.lastCommitAt, landRun?.endedAt ?? landRun?.startedAt ?? 0)
    // Proven work first, then recency.
    let priority = (verification.state === 'verified' ? 10 : 0) + (verification.state === 'failed' ? -5 : 0)
    if (landRun) {
      if (landRun.status === 'awaiting') {
        lane = 'needs'
        priority = 100
        reasons = [`Approval needed while shipping: ${landRun.nodes[landRun.currentNodeId ?? '']?.detail || 'review and approve'}`]
      } else if (isActive(landRun.status)) {
        lane = 'running'
        priority = 60
        const step = landRun.blueprint.nodes.find((n) => n.id === landRun.currentNodeId)
        subtitle = step ? `Shipping: ${step.label || step.kind}` : 'Shipping'
      } else if (landRun.status !== 'passed' && landRun.status !== 'cancelled') {
        reasons = [`Shipping stopped: ${landRun.reason}`]
        // Dismissed, it no longer asks for attention, but it is still work that did not ship: it says so and offers another try.
        if (!acknowledged.has(landRun.runId)) {
          lane = 'needs'
          priority = landRun.status === 'budget' ? 90 : 85
        }
      }
    }
    items.push({
      id: `branch:${key}`,
      kind: 'branch',
      lane,
      projectId: b.projectId,
      // The task a run built it for reads better than `agentship/1a2b3c4d-build`.
      title: (run && askedOf(run)) || b.branch,
      subtitle,
      updatedAt: landRun && isActive(landRun.status) ? landRun.startedAt : touched,
      reasons,
      priority,
      branch: b,
      run,
      verification,
      pipeline: pipelineForBranch(verification, authors, landRun),
      parts: [],
      landRun,
      authors,
      authorSessions,
      stale: lane === 'ready' && now - touched > STALE_BRANCH_MS
    })
  }

  // Several sessions can share one checkout, and its uncommitted files are
  // not all theirs. Attribute pending work to the session that was active in
  // it most recently (the best guess available), not to all of them.
  const owner = new Map<string, SessionLite>()
  for (const s of sessions) {
    if (s.dirtyFiles === 0 && s.aheadCommits === 0) continue
    const cur = owner.get(s.cwd)
    if (!cur || s.lastActive > cur.lastActive) owner.set(s.cwd, s)
  }

  // A landing started from a session's uncommitted work remembers which checkout
  // it came from, so the session's own card can show that landing's pipeline.
  const normPath = (p: string): string => p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
  const checkoutLands = runs
    .filter((r) => r.flowSlug === LAND_FLOW && r.inputs.checkout)
    .sort((a, b) => a.startedAt - b.startedAt)
  // A branch landed from its own card has no session or checkout on record, only
  // the branch name. A session that worked on that branch is still the one it was for.
  const branchLands = runs.filter((r) => r.flowSlug === LAND_FLOW && r.inputs.branch).sort((a, b) => a.startedAt - b.startedAt)
  const landOf = (s: SessionLite): RunView | undefined => {
    const w = normPath(s.cwd)
    let found: RunView | undefined
    for (const r of checkoutLands) {
      if (r.projectId !== s.projectId) continue
      // Tied to the session that asked for it. Sessions sharing a folder are not
      // all credited with one landing.
      if (r.inputs.session) {
        if (r.inputs.session === s.sessionId) found = r
        continue
      }
      const c = normPath(r.inputs.checkout)
      if (w === c || w.startsWith(`${c}/`) || c.startsWith(`${w}/`)) found = r
    }
    if (!found && s.branch) {
      for (const r of branchLands) if (r.projectId === s.projectId && r.inputs.branch === s.branch) found = r
    }
    return found
  }

  for (const raw of sessions) {
    const owns = owner.get(raw.cwd)?.sessionId === raw.sessionId
    const s: SessionLite = owns ? raw : { ...raw, dirtyFiles: 0, aheadCommits: 0 }
    if (runSessionIds.has(s.sessionId)) continue // shown inside its run
    const landing = landOf(s)
    const landingActive = Boolean(landing && isActive(landing.status))
    // Landed through Agent Ship recently: its real pipeline, not a guess.
    // ...unless you have committed something by hand since (a newer observation wins).
    const landedHere =
      landing &&
      landing.status === 'passed' &&
      !pendingWork(s) &&
      now - (landing.endedAt ?? landing.startedAt) <= DONE_WINDOW_MS &&
      !(s.handledAt !== undefined && s.handledAt > (landing.endedAt ?? landing.startedAt))
    const base = {
      id: `session:${s.sessionId}`,
      kind: 'session' as const,
      projectId: s.projectId,
      // What it is working on reads better than the agent's nickname; the nickname stays underneath.
      title: s.task.trim() || s.name,
      subtitle: landedHere ? 'Tested, merged and shipped by Agent Ship' : s.task.trim() ? s.name : '',
      updatedAt: s.lastActive,
      session: s,
      pipeline: landedHere ? pipelineForBranch({ state: 'unverified' }, [s.name], landing) : pipelineForSession(s),
      landRun: landedHere ? landing : undefined,
      parts: [] as TaskPart[],
      authors: [] as string[],
      authorSessions: [] as SessionLite[]
    }
    if (s.live && s.needsInput) {
      items.push({ ...base, lane: 'needs', reasons: [s.waitingFor ? `Waiting for you: ${s.waitingFor}` : 'Waiting for your input'], priority: 70 })
    } else if (s.live && s.working) {
      items.push({ ...base, lane: 'running', reasons: [], priority: 30 })
    } else if (s.branch && branchKeys.has(`${s.projectId}:${s.branch}`)) {
      // Its work is the branch card.
    } else if (pendingWork(s) && landingActive) {
      // Being landed right now: the branch card shows that, so do not show it twice.
    } else if (pendingWork(s)) {
      // Finished its turn, but what it made has not been committed or landed.
      // That is the next thing to do, so it belongs with finished work. It goes
      // last: it cannot be landed until it is committed.
      items.push({ ...base, lane: 'ready', subtitle: pendingWork(s), reasons: [], priority: -2 })
    } else {
      // Finished work stays on the board, however old: Done is the record of what was done.
      items.push({ ...base, lane: 'done', reasons: [], priority: 0 })
    }
  }

  // One piece of work is one card. A session, the flow that ran it, the branch
  // it produced and the attempt to land it are parts of the same task.
  const runBranchKey = (r: RunView): string | undefined => {
    for (const n of Object.values(r.nodes)) if (n.branch && branchKeys.has(`${r.projectId}:${n.branch}`)) return `${r.projectId}:${n.branch}`
    return r.branch && branchKeys.has(`${r.projectId}:${r.branch}`) ? `${r.projectId}:${r.branch}` : undefined
  }
  const groupOf = (it: WorkItem): string => {
    if (it.kind === 'branch' && it.branch) return `branch:${it.projectId}:${it.branch.branch}`
    if (it.kind === 'session' && it.session) {
      if (it.session.branch && branchKeys.has(`${it.projectId}:${it.session.branch}`)) return `branch:${it.projectId}:${it.session.branch}`
      if (it.landRun) return `land:${it.landRun.runId}`
    }
    if (it.kind === 'run' && it.run) {
      if (it.run.flowSlug === LAND_FLOW) return `land:${it.run.runId}`
      const bk = runBranchKey(it.run)
      if (bk) return `branch:${bk}`
    }
    return it.id
  }
  const groups = new Map<string, WorkItem[]>()
  for (const it of items) {
    const k = groupOf(it)
    groups.set(k, [...(groups.get(k) ?? []), it])
  }
  const tasks = [...groups.entries()].map(([key, members]) => (members.length === 1 ? members[0] : combineTask(key, members)))
  for (const t of tasks) t.parts = partsOf(t)

  const byLane: Record<Lane, WorkItem[]> = { needs: [], planned: [], running: [], ready: [], done: [] }
  for (const it of tasks) byLane[it.lane].push(it)
  // Work in progress keeps its place: sorted by its last step, the cards would swap under the pointer at every step.
  for (const lane of LANES) byLane[lane].sort((a, b) => b.priority - a.priority || (lane === 'running' ? a.id.localeCompare(b.id) : b.updatedAt - a.updatedAt))

  const attentionByProject = new Map<string, number>()
  for (const it of byLane.needs) attentionByProject.set(it.projectId, (attentionByProject.get(it.projectId) ?? 0) + 1)

  const today = startOfDay(now)
  const spendTodayUsd = runs.filter((r) => r.startedAt >= today || isActive(r.status)).reduce((sum, r) => sum + r.spentUsd, 0)

  return { items: tasks, byLane, spendTodayUsd, attentionByProject }
}

const LANE_RANK: Record<Lane, number> = { needs: 3, running: 2, ready: 1, planned: 0, done: 0 }
/** Which part a card is "about" when parts are equally urgent: landing a branch
 *  beats a session, which beats the flow that happened to produce it. */
const KIND_RANK: Record<WorkItem['kind'], number> = { branch: 3, session: 2, run: 1, plan: 0 }

/**
 * Folds the items that belong to one task into a single card. The part that is
 * most urgent decides the lane and what the card's buttons do (a failed flow
 * outranks its branch being ready; a session still working outranks its branch
 * being landable). The id is the task's, so selecting it survives its parts
 * changing hands.
 */
function combineTask(key: string, members: WorkItem[]): WorkItem {
  const ranked = [...members].sort((a, b) => LANE_RANK[b.lane] - LANE_RANK[a.lane] || KIND_RANK[b.kind] - KIND_RANK[a.kind] || b.priority - a.priority)
  const base = ranked[0]
  const same = ranked.filter((m) => m.lane === base.lane)
  const first = <T,>(pick: (m: WorkItem) => T | undefined): T | undefined => {
    for (const m of ranked) {
      const v = pick(m)
      if (v !== undefined) return v
    }
    return undefined
  }
  const sessionPart = ranked.find((m) => m.session)?.session
  const authorSessions = [...new Map(ranked.flatMap((m) => m.authorSessions).map((s) => [s.sessionId, s])).values()]
  return {
    ...base,
    id: key,
    // A session's own name is the most human title; otherwise the lead part's.
    title: sessionPart?.name ?? base.title,
    reasons: same.flatMap((m) => m.reasons),
    priority: Math.max(...same.map((m) => m.priority)),
    updatedAt: Math.max(...members.map((m) => m.updatedAt)),
    session: sessionPart,
    run: first((m) => m.run && m.run.flowSlug !== LAND_FLOW ? m.run : undefined) ?? base.run,
    branch: first((m) => m.branch),
    landRun: first((m) => m.landRun),
    verification: first((m) => m.verification),
    authorSessions,
    authors: [...new Set(ranked.flatMap((m) => m.authors))],
    stale: base.stale && members.every((m) => m.lane === 'ready')
  }
}

/** The parts to list on a card, from what the item actually holds. */
function partsOf(it: WorkItem): TaskPart[] {
  const parts: TaskPart[] = []
  const seen = new Set<string>()
  for (const s of [...(it.session ? [it.session] : []), ...it.authorSessions]) {
    if (seen.has(s.sessionId)) continue
    seen.add(s.sessionId)
    parts.push({ kind: 'session', label: s.name })
  }
  if (it.run && it.run.flowSlug !== LAND_FLOW) parts.push({ kind: 'flow', label: it.run.blueprint.name })
  if (it.branch) parts.push({ kind: 'branch', label: it.branch.branch })
  const landing = it.landRun ?? (it.run && it.run.flowSlug === LAND_FLOW ? it.run : undefined)
  if (landing) parts.push({ kind: 'landing', label: landing.status === 'passed' ? 'Shipped' : isActive(landing.status) ? 'Shipping' : 'Shipping attempt' })
  return parts
}

/** What we remember about a session's checkout while it held uncommitted work. */
export interface PendingEpisode {
  head: string
  dirty: number
  ahead: number
  /** When this episode of pending work FIRST appeared. It does not move while the work is still there. */
  since: number
}

/**
 * The work a session held is gone from its checkout. Who took it?
 *
 *  - `landing`: a landing Agent Ship ran for this very session, or for the
 *    branch it was working on, finished after the episode began, so that
 *    landing is what removed it.
 *  - `hand`: it was committed or merged by you (HEAD moved, or unmerged commits
 *    are gone) and no such landing explains it.
 *  - `none`: nothing we can say happened (e.g. the files were just discarded).
 *
 * The anchor is when the episode began, NOT the last time we happened to see
 * the work: git state is polled, so a stale poll right after a landing can
 * "see" the work again after it has ended.
 */
export function whoClearedIt(
  episode: PendingEpisode,
  nowHead: string,
  runs: readonly RunView[],
  sessionId: string,
  branch = ''
): 'landing' | 'hand' | 'none' {
  const gone = (episode.dirty > 0 && episode.head !== nowHead) || episode.ahead > 0
  if (!gone) return 'none'
  const landed = runs.some(
    (r) => r.flowSlug === LAND_FLOW && (r.inputs.session === sessionId || (branch !== '' && r.inputs.branch === branch)) && (r.endedAt ?? r.startedAt) >= episode.since
  )
  return landed ? 'landing' : 'hand'
}

/** Where a session's working/blocked verdict came from, so it can be audited. */
export type ActivityBasis = 'cli-blocked' | 'cli-state' | 'cli-status' | 'hook-activity' | 'no-signal'

export interface ActivityInput {
  /** `status` from `claude agents --json`: busy | waiting | idle (only while the process is alive). */
  status?: string
  /** `state`: working | blocked | done | failed | stopped (present for background sessions). */
  state?: string
  /** Present with status "waiting": permission prompt, input needed, sandbox request... */
  waitingFor?: string
  /** The newest hook event for this session, and its name. */
  lastHookAt?: number
  lastHookEvent?: string
  now: number
}

export interface Activity {
  working: boolean
  needsInput: boolean
  waitingFor: string
  basis: ActivityBasis
}

/** The CLI is polled every ~10s, so a tool that ran this recently outranks a stale "idle". */
export const HOOK_FRESH_MS = 5_000
/** With no usable word from the CLI, hook activity this recent still means it is doing something. */
export const HOOK_RECENT_MS = 60_000

/**
 * Is a live session actually mid-turn, or blocked on a person? Reads what
 * Claude Code says (documented values only) and, where it says nothing usable,
 * falls back to evidence (recent hook events), never to a blanket guess:
 * assuming "working" is what once left finished sessions stuck in Build.
 */
export function sessionActivity(i: ActivityInput): Activity {
  const state = (i.state ?? '').trim().toLowerCase()
  const status = (i.status ?? '').trim().toLowerCase()
  const waitingFor = (i.waitingFor ?? '').trim()

  // 1. Waiting on a person. A tool hook fires just before a permission prompt,
  //    so this has to be decided before "a tool ran a moment ago".
  if (state === 'blocked') return { working: false, needsInput: true, waitingFor, basis: 'cli-blocked' }
  if (status === 'waiting' && waitingFor) return { working: false, needsInput: true, waitingFor, basis: 'cli-blocked' }

  // 2. A tool ran moments ago: the process poll may simply not have caught up.
  const hookIsTool = i.lastHookAt !== undefined && i.lastHookEvent !== 'Stop'
  if (hookIsTool && i.now - (i.lastHookAt as number) < HOOK_FRESH_MS) {
    return { working: true, needsInput: false, waitingFor: '', basis: 'hook-activity' }
  }

  // 3. The session state, then 4. the process status.
  if (state === 'working') return { working: true, needsInput: false, waitingFor: '', basis: 'cli-state' }
  if (state === 'done' || state === 'failed' || state === 'stopped') return { working: false, needsInput: false, waitingFor: '', basis: 'cli-state' }
  if (status === 'busy') return { working: true, needsInput: false, waitingFor: '', basis: 'cli-status' }
  if (status === 'idle' || status === 'waiting') return { working: false, needsInput: false, waitingFor: '', basis: 'cli-status' }

  // 5. Nothing usable (missing, or a value this build does not know): only evidence counts.
  const recent = hookIsTool && i.now - (i.lastHookAt as number) < HOOK_RECENT_MS
  return { working: recent, needsInput: false, waitingFor: '', basis: recent ? 'hook-activity' : 'no-signal' }
}

/**
 * A scratch copy Agent Ship made for one run (`<userData>/worktrees/6a2a9da5-build`, `…-merge`, `…-src`), or a
 * folder inside one. Agents work there, so Claude Code keeps sessions for it, but it is not a project of its own.
 */
export const isScratchCheckout = (p: string): boolean => /[\\/]worktrees[\\/][0-9a-f]{8}-[\w.-]+(?:[\\/]|$)/i.test(p)

