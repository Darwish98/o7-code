// Shipped blueprints. "Supervisor" and "Land a branch" are the two behaviours
// the app once hard-coded (a fixed orchestrator card and a merge agent),
// re-expressed as data the engine runs.
import { PLAN_FILE, PLAN_RULES, templateForPrompt } from '../plan/planTemplate'
import { SCHEMA_VERSION } from './blueprint'
import { brief } from '../crew'
import type { ModelTier, Quality, TaskKind, TaskSize } from '../models/router'
import { FIXED_MODELS } from '../../../config/models'
import type { Blueprint, BlueprintEdge, BlueprintNode, RouteConfig } from './schema'
import { MONEY, ROUNDS } from '../../../config/limits'

const at = (col: number, row = 0): { x: number; y: number } => ({ x: col * 290, y: row * 170 })

const edge = (
  from: string,
  to: string,
  type: BlueprintEdge['type'] = 'artifact',
  condition: BlueprintEdge['condition'] = 'always'
): BlueprintEdge => ({ id: `${from}->${to}${condition === 'fail' ? ':fail' : ''}`, from, to, type, condition })

const trigger = (id = 'start', col = 0, row = 0): BlueprintNode => ({
  id,
  kind: 'trigger',
  label: 'Start',
  position: at(col, row),
  config: { type: 'manual' }
})

const withMinutes = (node: BlueprintNode, maxMinutes: number): BlueprintNode => ({ ...node, budget: { ...node.budget, maxMinutes } })

/** An agent that keeps working through the plan, item after item, in one session (see `continuePlan`). */
const keepsGoing = (node: BlueprintNode, plan: string, maxRounds = 8): BlueprintNode =>
  node.kind === 'agent' ? { ...node, config: { ...node.config, continuePlan: plan, maxRounds, rotateTokens: 400_000 } } : node

const agent = (
  id: string,
  label: string,
  prompt: string,
  col: number,
  opts: {
    row?: number
    worktree?: boolean
    edit?: boolean
    maxTokens?: number
    maxUsd?: number
    tools?: string[]
    /** Roles that only read and judge do not need the most capable model. */
    model?: 'default' | ModelTier
  } = {}
): BlueprintNode => ({
  id,
  kind: 'agent',
  label,
  position: at(col, opts.row ?? 0),
  budget:
    opts.maxTokens || opts.maxUsd ? { maxTokens: opts.maxTokens, maxUsd: opts.maxUsd } : undefined,
  config: {
    role: label,
    model: opts.model ?? 'default',
    prompt,
    worktree: opts.worktree ?? false,
    access: opts.edit ? 'edit' : 'read',
    tools: opts.tools ?? [],
    outputSchema: ''
  }
})

// --- the two behaviours the app already had --------------------------------

const SUPERVISOR: Blueprint = {
  schemaVersion: SCHEMA_VERSION,
  name: 'Supervisor',
  description:
    'One orchestrator agent that takes your brief and delegates it to sub-agents of its own.',
  version: 1,
  defaultBudget: { maxUsd: 3 },
  inputs: [{ name: 'brief', label: 'What should the orchestrator get done?', required: true }],
  nodes: [trigger(), agent('orchestrator', 'Orchestrator', '{{brief}}', 1, { edit: true })],
  edges: [edge('start', 'orchestrator', 'control')]
}

/**
 * What the builder may run: a normal shell in its own branch's directory. A list of allowed
 * commands bought nothing (`node` and `npm` already run anything) and denied ordinary work, a
 * heredoc, `&&`, a pipe, every time, since nothing can approve a prompt. What an agent must never
 * do (push, switch branches, rewrite history) is denied for every step by the adapter.
 */
const BUILDER_TOOLS = ['Bash']

/** Brief for the agent that resolves conflicts. It only runs when a merge
 *  actually conflicts; a clean merge never calls an agent. */
export const RESOLVER_PROMPT = brief('merger', 'resolve')

export const LAND_FLOW = '__land__'

export interface LandOptions {
  branch: string
  base: string
  /** Empty means "no tests": the Test step is left out and the result is unverified. */
  testCommand: string
  resolveConflicts: boolean
  /** When the MERGED result fails its tests, let an agent fix the code (or the
   *  tests, if the change legitimately altered what they check) and re-test,
   *  instead of stopping. Defaults to `resolveConflicts`: one consent for
   *  "an agent may edit the scratch copy". Needs tests to mean anything. */
  repairFailures?: boolean
  /** Dollars the conflict resolver, and each repair attempt, may spend (only used if needed). Absent: what each usually needs (config/limits.ts). */
  maxUsd?: number
  /** What the work is for, told to whoever has to settle conflicts with it. */
  about?: string
  /** The merge commit's message, instead of git's own. */
  message?: string
}

/** How many times a failing merged result is repaired before landing gives up. */
export const LAND_REPAIR_ATTEMPTS = ROUNDS.landRepairs

/** The brief for the agent that repairs a merged result whose tests fail. It
 *  works in the scratch copy, so nothing it does touches the base branch
 *  until the repaired result has passed the same tests again. It is the first
 *  place the tests ran, so it also has to tell a real failure from an
 *  environmental one (a timeout or a locked temp file on a loaded machine). */
function repairPrompt(base: string, tests: string): string {
  const firstStep = tests ? brief('merger', 'repair-run-tests', { tests }) : brief('merger', 'repair-no-tests')
  return brief('merger', 'repair', { base, firstStep })
    .split('\n')
    .filter((l, i, a) => !(l === '' && a[i - 1] === ''))
    .join('\n')
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/**
 * The pipeline that lands a finished branch: merge it into the base in a
 * scratch copy, test that merged result, and only then advance the base.
 * Nothing touches your checkout until the last step, and a failure at any
 * step leaves the base branch exactly as it was.
 *
 * The branch is deliberately not tested on its own first. What lands is the
 * merged result, so that is what has to pass; testing the branch as well ran
 * the same tree twice whenever the branch already sat on top of the base, and
 * left a failure there with no way to be repaired.
 */
export function buildLandBlueprint(o: LandOptions): Blueprint {
  const nodes: BlueprintNode[] = [trigger()]
  const edges: BlueprintEdge[] = []
  let prev = 'start'
  let col = 1
  const add = (node: BlueprintNode, type: BlueprintEdge['type'] = 'branch'): void => {
    nodes.push(node)
    edges.push(edge(prev, node.id, type))
    prev = node.id
  }
  const tests = o.testCommand.trim()
  const repair = Boolean(tests) && (o.repairFailures ?? o.resolveConflicts)
  const gate = (id: string, label: string, maxRetries?: number): BlueprintNode => ({
    id,
    kind: 'gate',
    label,
    position: at(col++),
    budget: { maxMinutes: 15, ...(maxRetries !== undefined ? { maxRetries } : {}) },
    config: { check: 'command', command: tests, steady: true, instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
  })

  add({
    id: 'merge',
    kind: 'merge',
    label: `Merge into ${clip(o.base, 24)}`,
    position: at(col++),
    budget: o.resolveConflicts ? { maxUsd: o.maxUsd ?? MONEY.mergeUsd } : undefined,
    config: { baseBranch: o.base, resolveConflicts: o.resolveConflicts, resolverPrompt: RESOLVER_PROMPT, ...(o.message ? { message: o.message } : {}), ...(o.about ? { about: o.about.slice(0, 4000) } : {}) }
  })
  if (tests) add(gate('verify', 'Test the merged result', repair ? LAND_REPAIR_ATTEMPTS : undefined))
  if (repair) {
    // verify --fail--> repair --> verify: the gate's own retry loop, working
    // in the merge's scratch copy. The base only moves after a pass.
    nodes.push({
      id: 'repair',
      kind: 'agent',
      label: 'Repair the merged result',
      position: at(col - 1, 1),
      budget: { maxUsd: o.maxUsd ?? MONEY.repairUsd },
      config: {
        role: 'Repair',
        model: 'default',
        prompt: repairPrompt(o.base, tests),
        worktree: false,
        access: 'edit',
        // A normal shell, like a builder's: what it may never do (push, switch branches) is refused for every step.
        tools: BUILDER_TOOLS,
        outputSchema: ''
      }
    })
    edges.push(edge('verify', 'repair', 'verdict', 'fail'), edge('repair', 'verify', 'branch'))
  }
  add({ id: 'land', kind: 'land', label: `Land on ${clip(o.base, 24)}`, position: at(col++), config: { baseBranch: o.base } })

  return {
    schemaVersion: SCHEMA_VERSION,
    name: `Land ${clip(o.branch, 48)}`,
    description: 'Merges a branch in a scratch copy, tests the result (an agent repairs a failing one, up to a cap), then advances the base branch.',
    version: 1,
    defaultBudget: { maxUsd: o.maxUsd ?? 1 },
    inputs: [{ name: 'branch', label: 'Branch to land', required: true }],
    nodes,
    edges
  }
}

const LAND_PATTERN: Blueprint = {
  ...buildLandBlueprint({ branch: '<branch>', base: 'main', testCommand: 'npm test', resolveConflicts: true }),
  name: 'Land a branch',
  description: 'Merge a branch into main in a scratch copy, test the result, then advance main. Set the branch as the run input.'
}

// --- patterns that exercise the rest of the model --------------------------

const PIPELINE: Blueprint = {
  schemaVersion: SCHEMA_VERSION,
  name: 'Plan → build → test → review',
  description: 'A builder works in its own branch until the tests pass, then a reviewer signs off.',
  version: 1,
  defaultBudget: { maxTokens: 400_000, maxUsd: 1 },
  inputs: [{ name: 'task', label: 'What should be built?', required: true }],
  nodes: [
    trigger(),
    agent('plan', 'Planner', 'Write a short, concrete implementation plan for: {{task}}', 1, {
      model: FIXED_MODELS.reader,
      maxTokens: 150_000,
      maxUsd: 0.5
    }),
    agent('build', 'Builder', 'Implement this plan in the repository:\n\n{{plan.result}}', 2, {
      worktree: true,
      edit: true,
      maxTokens: 600_000,
      maxUsd: 1
    }),
    {
      id: 'tests',
      kind: 'gate',
      label: 'Tests pass',
      position: at(3),
      budget: { maxRetries: 3 },
      config: { check: 'command', command: 'npm test', instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
    },
    agent(
      'review',
      'Reviewer',
      'Review the change on this branch for correctness and risk. Summarise your verdict.\n\nThe builder said:\n{{build.result}}',
      4,
      { model: FIXED_MODELS.reader, maxTokens: 200_000, maxUsd: 0.5 }
    )
  ],
  edges: [
    edge('start', 'plan', 'control'),
    edge('plan', 'build'),
    edge('build', 'tests', 'branch'),
    edge('tests', 'review', 'verdict', 'pass'),
    edge('tests', 'build', 'verdict', 'fail')
  ]
}

const TOURNAMENT: Blueprint = {
  schemaVersion: SCHEMA_VERSION,
  name: 'Best-of-N tournament',
  description:
    'N agents solve the same task in separate branches, each held to your tests. A judge picks the best passing one; it is merged, re-tested, and landed.',
  version: 1,
  defaultBudget: { maxTokens: 300_000, maxUsd: 1 },
  inputs: [{ name: 'task', label: 'Task every contender attempts', required: true }],
  nodes: [
    trigger(),
    {
      id: 'spread',
      kind: 'fanout',
      label: 'Spread',
      position: at(1),
      config: { count: 3 }
    },
    agent(
      'contender',
      'Contender',
      '{{task}}\n\nYou are contender {{copy}} of {{copies}}, working alone in your own branch. Take the approach you think is best.',
      2,
      { worktree: true, edit: true, maxTokens: 300_000, maxUsd: 0.5 }
    ),
    {
      id: 'tests',
      kind: 'gate',
      label: 'Tests pass',
      position: at(3),
      budget: { maxRetries: 1 },
      config: { check: 'command', command: 'npm test', instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
    },
    {
      id: 'pick',
      kind: 'join',
      label: 'Judge picks the best',
      position: at(4),
      budget: { maxUsd: 0.3 },
      config: {
        strategy: 'best',
        quorum: 2,
        criteria: 'Correctness first, then the smallest change that fully does the job, then clarity.'
      }
    },
    {
      id: 'merge',
      kind: 'merge',
      label: 'Merge the winner',
      position: at(5),
      config: { baseBranch: 'main', resolveConflicts: true, resolverPrompt: '' }
    },
    {
      id: 'verify',
      kind: 'gate',
      label: 'Tests on the merge',
      position: at(6),
      config: { check: 'command', command: 'npm test', instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
    },
    {
      id: 'land',
      kind: 'land',
      label: 'Land it',
      position: at(7),
      config: { baseBranch: 'main' }
    }
  ],
  edges: [
    edge('start', 'spread', 'control'),
    edge('spread', 'contender'),
    edge('contender', 'tests', 'branch'),
    edge('tests', 'pick', 'verdict', 'pass'),
    edge('tests', 'contender', 'verdict', 'fail'),
    edge('pick', 'merge', 'branch'),
    edge('merge', 'verify', 'branch'),
    edge('verify', 'land', 'branch', 'pass')
  ]
}

export { DESIGN_FILE, LEGACY_PLAN_FILE, OVERVIEW_FILE, PLAN_FILE, PLANNING_DIR } from '../plan/planTemplate'

/** Brief for the builder. It does one task at a time, completely; the ENGINE asks the same session for the
 *  next one, so a session is a run of tasks with one context, not a model deciding when to stop. The skills
 *  it names come from the toolkit (`agents/toolkit`, the "brain" in code), loaded into this step. */
const AUTOPILOT_BUILD_PROMPT = brief('builder', 'autopilot')

/** Brief for the reviewer: a fresh, read-only agent that judges the builder's branch. Self-grading skews
 *  positive; this is the separate evaluator. Its "no" is a repair of the builder's own session. */
const AUTOPILOT_REVIEW_PROMPT = brief('reviewer', 'autopilot')

/** Brief for the loop's own stopping condition: an honest, structured yes/no
 *  the retry loop already built for gates is driven by. */
const AUTOPILOT_CHECK_PROMPT = brief('checker')

/** Bumped when the shipped Autopilot changes shape. v2: the merged result is tested and repaired before landing.
 *  v3: progress is read from the plan's tick-boxes (no agent call per item) and each item gets a fresh session.
 *  v4: the builder may run the tests itself, ticks an item when it is built and tested (not when it has "verified" it,
 *  which it could not), and converts a plan without tick-boxes on its first pass.
 *  v5: the base branch and the test command are inputs ({{base}}, {{test}}), filled in per project, not `main` and `npm test`.
 *  v6: long working sessions over a stretch of the plan (not one small item per pass), a builder that can run the project's own
 *  toolchain, and no separate repair agent (a failing merged result goes back to the builder).
 *  v7: the engine keeps ONE builder session going item after item (not one item per pass), rotating the context when it grows,
 *  and the run stops when sessions stop completing items, not at a fixed pass count.
 *  v8: the brain (skills, a test guard) and Context7 for the builder, at most 3 tasks a session, a question gate
 *  (the builder can ask; the run waits for the answer) and an independent reviewer before anything merges.
 *  v9: a failed test run is run once more before it counts, and conflicts get room in proportion to their size. */
export const AUTOPILOT_VERSION = 9

/** The most sessions one Autopilot run starts. The real guards are the person's spending limit and the stall stop (two sessions that finish nothing). */
const AUTOPILOT_MAX_PASSES = ROUNDS.autopilotPasses

/** A plan task's builder also looks things up and fetches free assets a look needs. */
const TASK_BUILDER_TOOLS = [...BUILDER_TOOLS, 'WebSearch', 'WebFetch']

/** Looking around without changing anything: what a reviewer reaches for before it judges. */
const READ_COMMANDS = ['Bash(ls*)', 'Bash(pwd)', 'Bash(cat *)', 'Bash(head *)', 'Bash(tail *)', 'Bash(grep *)', 'Bash(rg *)', 'Bash(wc *)', 'Bash(where *)', 'Bash(which *)']

/** What the reviewer may run: reading the branch, its history and diff, nothing that changes anything. */
const REVIEWER_TOOLS = ['Bash(git diff*)', 'Bash(git log*)', 'Bash(git show*)', 'Bash(git status*)', ...READ_COMMANDS]

/** A plan task's reviewer may also start the app and run the tests, to look at what a person would see. */
const TASK_REVIEWER_TOOLS = [...REVIEWER_TOOLS, 'Bash(curl *)', 'Bash(npm run *)', 'Bash(npm start*)', 'Bash(npm test*)', 'Bash(npx *)', 'Bash(pnpm *)', 'Bash(yarn *)', 'Bash(node *)', 'Bash({{test}})']

/** Agent Ship's brain and current library docs, for a step that builds. */
const withBrain = (n: BlueprintNode): BlueprintNode => (n.kind === 'agent' ? { ...n, config: { ...n.config, brain: true, mcp: ['docs'] } } : n)

const AUTOPILOT: Blueprint = {
  schemaVersion: SCHEMA_VERSION,
  name: 'Autopilot',
  description:
    'Works through a plan, task by task: a builder with Agent Ship’s brain (learn from mistakes, look in the browser) and current library docs works in its own branch; the tests run; an independent reviewer checks the work against each task; then it is merged, tested again and landed. It repeats until every task is ticked, and an agent checks the plan really is done. Your spending limit and a stall stop are the safety nets.',
  version: AUTOPILOT_VERSION,
  defaultBudget: { maxUsd: 1 },
  inputs: [
    { name: 'plan', label: `Plan file (a path in the repo, e.g. ${PLAN_FILE})`, required: true },
    { name: 'base', label: 'Branch to land on (filled in from the repo)', required: true },
    { name: 'test', label: 'Test command (detected from the repo; edit it if wrong)', required: true }
  ],
  nodes: [
    trigger(),
    withBrain(keepsGoing(withMinutes(agent('build', 'Builder', AUTOPILOT_BUILD_PROMPT, 1, { worktree: true, edit: true, maxTokens: 6_000_000, maxUsd: 5, tools: BUILDER_TOOLS }), 45), '{{plan}}', 3)),
    {
      // The builder gets fast feedback in its own session. A pass that ran no
      // tests is not a pass (requireTests), or the gate verifies nothing.
      id: 'tests', kind: 'gate', label: 'Tests pass', position: at(2), budget: { maxMinutes: 15, maxRetries: 3 },
      config: { check: 'command', command: '{{test}}', requireTests: true, steady: true, instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
    },
    {
      // The separate evaluator: a fresh, read-only agent reads the diff against the ticked tasks and the
      // project's lessons. "No" is a repair of the builder's own session, not a fresh start.
      id: 'review', kind: 'gate', label: 'Independent review', position: at(2.5), budget: { maxRetries: 3, maxUsd: 0.6 },
      config: { check: 'agent', repairOnFail: true, command: '', instructions: '', agentPrompt: AUTOPILOT_REVIEW_PROMPT, agentModel: FIXED_MODELS.reader, agentTools: REVIEWER_TOOLS }
    },
    { id: 'merge', kind: 'merge', label: 'Merge into the base branch', position: at(3), budget: { maxUsd: MONEY.mergeUsd }, config: { baseBranch: '{{base}}', resolveConflicts: true, resolverPrompt: RESOLVER_PROMPT } },
    {
      // What lands is the merged result, so that is what is tested (skipped when it is
      // exactly the tree that just passed). A failure goes back to the builder.
      // The base branch only moves after this passes.
      id: 'verify', kind: 'gate', label: 'Test the merged result', position: at(4), budget: { maxMinutes: 15, maxRetries: LAND_REPAIR_ATTEMPTS },
      config: { check: 'command', command: '{{test}}', requireTests: true, steady: true, instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
    },
    { id: 'land', kind: 'land', label: 'Land on the base branch', position: at(5), config: { baseBranch: '{{base}}' } },
    {
      // The loop primitive: this gate's `fail` edge is "not done yet, go
      // around again"; its retry cap is the run's hard stop regardless of
      // what the agent decides, so a confused judge can never run forever.
      // Progress is counted from the plan's tick-boxes: free and instant, instead of
      // an agent call after every item. Its retry cap is the most items one run does.
      id: 'progress', kind: 'gate', label: 'Items left in the plan?', position: at(6), budget: { maxRetries: AUTOPILOT_MAX_PASSES },
      config: { check: 'plan', planFile: '{{plan}}', command: '', instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
    },
    {
      // Only asked once the checklist says everything is done: an independent look at
      // whether it really is. The builder ticking its own box is not proof.
      id: 'plancheck', kind: 'gate', label: 'Plan fully done?', position: at(7), budget: { maxRetries: 3, maxUsd: 0.3 },
      config: { check: 'agent', command: '', instructions: '', agentPrompt: AUTOPILOT_CHECK_PROMPT, agentModel: FIXED_MODELS.reader, agentTools: [] }
    }
  ],
  edges: [
    edge('start', 'build', 'control'),
    edge('build', 'tests', 'branch'),
    edge('tests', 'review', 'verdict', 'pass'),
    edge('tests', 'build', 'verdict', 'fail'),
    edge('review', 'merge', 'verdict', 'pass'),
    edge('review', 'build', 'verdict', 'fail'),
    edge('merge', 'verify', 'branch'),
    edge('verify', 'land', 'verdict', 'pass'),
    edge('verify', 'build', 'verdict', 'fail'),
    edge('land', 'progress', 'branch'),
    edge('progress', 'plancheck', 'verdict', 'pass'),
    edge('progress', 'build', 'verdict', 'fail'),
    edge('plancheck', 'build', 'verdict', 'fail')
  ]
}

export const PATTERNS: readonly Blueprint[] = [SUPERVISOR, LAND_PATTERN, PIPELINE, TOURNAMENT, AUTOPILOT]

export const PLAN_FLOW = '__plan__'

/** The flow of one task of an approved plan. Landing is separate, one at a time, so parallel tasks never race for the base branch. */
export const PLAN_TASK_FLOW = '__plantask__'

/** The same for every task, and free of anything that varies, so it stays one cached prefix across all of them. */
const TASK_BUILD_SYSTEM = brief('builder', 'task-system')

const TASK_BUILD_PROMPT = brief('builder', 'task')

const TASK_REVIEW_PROMPT = brief('reviewer', 'task')

/** How a plan task is built and checked: the router's inputs, and whether a person sees the result. */
export interface TaskBuildOptions {
  /** Tasks in a chain built in one session. */
  tasks?: number
  quality?: Quality
  kind?: TaskKind
  size?: TaskSize
  /** Tasks that wait on this one. */
  dependents?: number
  /** The least this project has needed for this kind of task. */
  floor?: RouteConfig['floor']
  /** Something a person sees: the builder and the reviewer get a browser. */
  ui?: boolean
}

/** Dollars and minutes a builder may use, by how much rides on the task. Caps, not targets: the run's limit still rules. */
const TASK_CAPS: Record<TaskKind, { usd: number; minutes: number }> = {
  slice: { usd: 12, minutes: 90 },
  core: { usd: 6, minutes: 60 },
  integration: { usd: 6, minutes: 60 },
  ui: { usd: 6, minutes: 60 },
  polish: { usd: 6, minutes: 60 },
  feature: { usd: 4, minutes: 45 },
  mechanical: { usd: 2, minutes: 30 }
}

/**
 * The least a plan task is started with: a quarter of what one of its kind may spend. Less, and the
 * builder only loads its context before the limit stops it, which spends money and builds nothing.
 */
export const minTaskUsd = (kind: TaskKind, tasks = 1): number => (TASK_CAPS[kind].usd / 4) * tasks

/**
 * One plan task, built and checked: a fresh session gets its own task, what already exists, and the
 * product's direction. The router picks each step's model and effort from the task's kind; a retry
 * climbs. It ends with a branch that passed; the plan scheduler lands those one at a time.
 */
export function buildTaskBlueprint(o: TaskBuildOptions = {}): Blueprint {
  // A chain built in one session gets the limits of its tasks together, not of one of them.
  const n = Math.max(1, o.tasks ?? 1)
  const kind = o.kind ?? 'feature'
  const caps = TASK_CAPS[kind]
  const routeOf = (role: 'build' | 'review'): RouteConfig => ({ role, quality: o.quality, kind, size: o.size, dependents: o.dependents, ...(role === 'build' && o.floor ? { floor: o.floor } : {}) })
  const build = withMinutes(agent('build', 'Builder', TASK_BUILD_PROMPT, 1, { worktree: true, edit: true, maxTokens: 8_000_000 * n, maxUsd: caps.usd * n, tools: TASK_BUILDER_TOOLS }), caps.minutes * n)
  if (build.kind === 'agent') {
    build.config = { ...build.config, system: TASK_BUILD_SYSTEM, leanTools: true, brain: true, mcp: o.ui ? ['docs', 'browser'] : ['docs'], route: routeOf('build'), tick: { plan: '{{plan}}', ids: '{{ids}}' } }
  }
  const heavy = kind !== 'feature' && kind !== 'mechanical'
  return {
    schemaVersion: SCHEMA_VERSION,
    name: 'Plan task',
    description: 'One task of an approved plan: a builder in its own branch, the tests, and an independent reviewer.',
    version: 1,
    defaultBudget: { maxUsd: 1 },
    inputs: [
      { name: 'plan', label: 'Plan file', required: true },
      { name: 'base', label: 'Base branch', required: true },
      { name: 'test', label: 'Test command', required: true },
      { name: 'task', label: 'Task', required: true },
      { name: 'handoff', label: 'Earlier tasks', required: false },
      { name: 'ids', label: 'Task numbers', required: false }
    ],
    nodes: [
      trigger(),
      build,
      {
        // The newest base is merged in first, so the tests answer for what will really land.
        id: 'tests', kind: 'gate', label: 'Tests pass', position: at(2), budget: { maxMinutes: 15, maxRetries: 3 },
        config: { check: 'command', command: '{{test}}', requireTests: true, steady: true, freshBase: '{{base}}', instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
      },
      {
        id: 'review', kind: 'gate', label: 'Independent review', position: at(2.5), budget: { maxRetries: 3, maxUsd: (heavy ? 1.5 : 0.8) * n, maxMinutes: 20 },
        config: {
          check: 'agent', repairOnFail: true, command: '', instructions: '', agentPrompt: TASK_REVIEW_PROMPT, agentModel: FIXED_MODELS.reader,
          agentTools: TASK_REVIEWER_TOOLS, agentRoute: routeOf('review'),
          // Agent Ship starts the app for the reviewer: Codex's read-only sandbox cannot run Vite itself.
          ...(o.ui ? { agentMcp: ['browser' as const], agentServe: true } : {})
        }
      }
    ],
    edges: [
      edge('start', 'build', 'control'),
      edge('build', 'tests', 'branch'),
      edge('tests', 'review', 'verdict', 'pass'),
      edge('tests', 'build', 'verdict', 'fail'),
      edge('review', 'build', 'verdict', 'fail')
    ]
  }
}

/** Looking at the finished product, and saying what would make it something people love. */
export const PLAN_QA_FLOW = '__planqa__'

/** Flows Agent Ship runs itself (landing, planning, plan tasks, trying out): there is no flow file to open or edit. */
export const isBuiltInFlow = (slug: string): boolean => slug.startsWith('__')

const QA_PROMPT = brief('tester')

const QA_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['ship', 'polish'] },
    scores: {
      type: 'object',
      properties: { works: { type: 'integer', minimum: 1, maximum: 10 }, looks: { type: 'integer', minimum: 1, maximum: 10 }, feels: { type: 'integer', minimum: 1, maximum: 10 } },
      required: ['works', 'looks', 'feels']
    },
    summary: { type: 'string' },
    tasks: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          detail: { type: 'string' },
          doneWhen: { type: 'string' },
          inApp: { type: 'string' },
          kind: { type: 'string', enum: ['polish', 'ui', 'feature', 'integration', 'mechanical'] },
          size: { type: 'string', enum: ['S', 'M'] },
          goal: { type: 'string' }
        },
        required: ['title', 'detail', 'doneWhen', 'inApp', 'kind', 'size', 'goal']
      }
    },
    goals: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          verdict: { type: 'string', enum: ['pass', 'fail', 'unsure'] },
          saw: { type: 'string' }
        },
        required: ['id', 'verdict', 'saw']
      }
    }
  },
  required: ['verdict', 'scores', 'summary', 'tasks', 'goals']
})

/** What a look at the product may run: the app itself, never anything that changes the project. */
const QA_TOOLS = ['Bash(npm run *)', 'Bash(npm start*)', 'Bash(npx *)', 'Bash(pnpm *)', 'Bash(yarn *)', 'Bash(node *)', 'Bash(curl *)', 'Bash(git log*)', 'Bash(git diff*)', ...READ_COMMANDS]

/**
 * One look at the finished product, on the base branch everything landed on: it reads
 * nothing but the project, uses the app in a browser, and answers with scores and polish
 * tasks. The plan scheduler adds those to the plan and builds them like any other.
 */
export function buildQaBlueprint(o: { quality?: Quality; maxTasks: number }): Blueprint {
  const look = withMinutes(agent('qa', 'Try it out', QA_PROMPT, 1, { maxTokens: 6_000_000, maxUsd: o.quality === 'best' ? 8 : 4, tools: QA_TOOLS }), 45)
  if (look.kind === 'agent') {
    // Agent Ship starts the app for it: a look works the same whether the agent may run servers (Claude) or not (Codex).
    look.config = { ...look.config, outputSchema: QA_SCHEMA, brain: true, mcp: ['browser'], serve: true, route: { role: 'qa', quality: o.quality } }
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    name: 'Try the result',
    description: 'Uses the finished product like a demanding user, scores it, and says what to polish next.',
    version: 1,
    defaultBudget: { maxUsd: 4 },
    inputs: [
      { name: 'plan', label: 'Plan file', required: true },
      { name: 'previous', label: 'Earlier looks', required: false },
      { name: 'maxTasks', label: 'Most tasks', required: true },
      { name: 'focus', label: 'One goal only', required: false }
    ],
    nodes: [trigger(), look],
    edges: [edge('start', 'qa', 'control')]
  }
}

/**
 * A one-agent flow that turns a rough idea into a detailed plan and saves it
 * into the repository, so the Board's Autopilot switch has something to
 * point at. Writes directly to the live checkout (no worktree) - the same
 * choice Supervisor already makes for an agent that is meant to touch the
 * project broadly, and here the "broad" touch is exactly one new file.
 */
export function buildPlanBlueprint(): Blueprint {
  const prompt = brief('planner', 'write', { template: templateForPrompt(), rules: PLAN_RULES })
  // The plan decides what the builders can make: the router gives it the strongest planning setup.
  const write = withMinutes(agent('write', 'Planner', prompt, 1, { edit: true, maxTokens: 2_000_000, maxUsd: 4, tools: ['WebSearch', 'WebFetch'] }), 30)
  if (write.kind === 'agent') write.config = { ...write.config, route: { role: 'planner' } }
  return {
    schemaVersion: SCHEMA_VERSION,
    name: 'Write a plan',
    description: `Expands an idea into a plan (or summarises one that already exists) and saves it to ${PLAN_FILE}.`,
    version: 1,
    defaultBudget: { maxUsd: 4 },
    inputs: [{ name: 'idea', label: 'The idea', required: true }],
    nodes: [trigger(), write],
    edges: [edge('start', 'write', 'control')]
  }
}


/** A fresh copy the user can edit without touching the shipped one. */
export function fromPattern(pattern: Blueprint): Blueprint {
  return JSON.parse(JSON.stringify(pattern)) as Blueprint
}

export function emptyBlueprint(name = 'New flow'): Blueprint {
  return {
    schemaVersion: SCHEMA_VERSION,
    name,
    description: '',
    version: 1,
    defaultBudget: {},
    inputs: [],
    nodes: [trigger()],
    edges: []
  }
}
