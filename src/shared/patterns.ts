// Shipped blueprints. "Supervisor" and "Land a branch" are the two behaviours
// the app once hard-coded (a fixed orchestrator card and a merge agent),
// re-expressed as data the engine runs.
import { DESIGN_FILE, DIRECTION_FILE, OVERVIEW_FILE, PLAN_FILE, PLAN_RULES, PLANNING_DIR, templateForPrompt } from './planTemplate'
import { SCHEMA_VERSION } from './blueprint'
import type { ModelTier, Quality, TaskKind, TaskSize } from './router'
import { FIXED_MODELS } from '../../config/models'
import type { Blueprint, BlueprintEdge, BlueprintNode, RouteConfig } from './schema'
import { ROUNDS } from '../../config/limits'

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

/** Brief for the agent that resolves conflicts. It only runs when a merge
 *  actually conflicts; a clean merge never calls an agent. */
export const RESOLVER_PROMPT = [
  'A git merge of "{{branch}}" into "{{baseBranch}}" stopped with conflicts.',
  'You are in a scratch copy of the repository with the merge in progress.',
  '',
  'Conflicted files:',
  '{{conflicts}}',
  '',
  'Resolve every conflict so the intent of BOTH sides survives. Never resolve by',
  "blindly taking one side, and never delete another change's work to make a",
  'conflict go away. Remove all conflict markers, then `git add` the resolved files.',
  'Do NOT commit, push, rebase, or switch branches; the caller finishes the merge.',
  'If a file cannot be resolved safely, leave it conflicted and say why.'
].join('\n')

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
  /** Dollars the conflict resolver, and each repair attempt, may spend (only used if needed). */
  maxUsd?: number
  /** Stop once the merged result has passed, leaving the base branch alone: a pull request will land it. */
  proveOnly?: boolean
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
  return [
    `The branch "{{branch}}" has been merged into a scratch copy of "${base}" (your working directory;`,
    `nothing is committed to "${base}" yet) and the tests FAIL on the merged result.`,
    '',
    tests ? `First run \`${tests}\` yourself and look at what fails. Then decide which of these is true:` : 'Look at what fails, then decide which of these is true:',
    '0. Nothing is wrong with the code or the tests. The failure was environmental: a timeout on a slow machine,',
    '   a locked or half-deleted temp file (EPERM, EBUSY), a port already in use. If the tests pass when you run them',
    '   again, or the failing assertion is only about elapsed time, change NOTHING and say so.',
    '1. The code is wrong. The failing test describes behaviour that should still hold. Fix the code.',
    '2. The test is out of date. The change intentionally altered what the test asserts. Update the test.',
    '',
    'To decide between 1 and 2, find out what the change was for: `git diff HEAD^1 HEAD` shows what the branch',
    `changed against "${base}"; \`git log\` shows its commits. Read the project's intent too: planning/PLAN.md (or a`,
    'root PLAN.md) and any other markdown under planning/ or docs/, if they exist.',
    '',
    'Rules:',
    '- Prefer fixing the code whenever the test reflects behaviour the plan still wants.',
    '- Update a test only when the change deliberately changed what it checks, and keep it as strict as it was.',
    '- Never delete a test, skip it, loosen an assertion, or special-case the test to make it pass.',
    '- Make the smallest change that makes the tests honestly pass. Do not refactor anything else.',
    '- Do not commit, push, rebase or switch branches; the caller commits your edits.',
    '',
    'Reply with one short paragraph: which tests failed, whether you changed the code, the tests, or nothing, and why.'
  ]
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
    config: { check: 'command', command: tests, instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
  })

  add({
    id: 'merge',
    kind: 'merge',
    label: `Merge into ${clip(o.base, 24)}`,
    position: at(col++),
    budget: o.resolveConflicts ? { maxUsd: o.maxUsd ?? 1 } : undefined,
    config: { baseBranch: o.base, resolveConflicts: o.resolveConflicts, resolverPrompt: RESOLVER_PROMPT, ...(o.message ? { message: o.message } : {}) }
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
      budget: { maxUsd: o.maxUsd ?? 1 },
      config: {
        role: 'Repair',
        model: 'default',
        prompt: repairPrompt(o.base, tests),
        worktree: false,
        access: 'edit',
        tools: ['Bash(git diff *)', 'Bash(git log *)', 'Bash(git show *)', 'Bash(git status *)', `Bash(${tests})`],
        outputSchema: ''
      }
    })
    edges.push(edge('verify', 'repair', 'verdict', 'fail'), edge('repair', 'verify', 'branch'))
  }
  if (!o.proveOnly) add({ id: 'land', kind: 'land', label: `Land on ${clip(o.base, 24)}`, position: at(col++), config: { baseBranch: o.base } })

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

export { DESIGN_FILE, LEGACY_PLAN_FILE, OVERVIEW_FILE, PLAN_FILE, PLANNING_DIR } from './planTemplate'

/** Brief for the builder. It does one task at a time, completely; the ENGINE asks the same session for the
 *  next one, so a session is a run of tasks with one context, not a model deciding when to stop. The skills
 *  it names come from Agent Ship's brain (`brain/`), loaded into this step. */
const AUTOPILOT_BUILD_PROMPT = [
  'You are building the project described by the plan at {{plan}}, in your own branch. First read the plan,',
  'planning/LESSONS.md if it exists (rules this project learned from its mistakes: follow them), and look at',
  'the repository and recent commits to see what is already done.',
  '',
  'Work on the FIRST task that is not ticked yet, and do it properly, using your skills: spec-first (turn its',
  '"Done when" line into a failing test, then build), verify-before-done (run `{{test}}` and the task\'s own',
  '`Check:` command if it has one, and read the output, before you tick it), debug-systematically when',
  'something fails, current-docs before using a library API this repository does not already use, and',
  'check-in-browser for anything a user sees. When the task is built and verified, tick it in the plan',
  '(change its `- [ ]` to `- [x]`, nothing else) and reply in two sentences saying what you verified and how.',
  'You will be asked to continue with the next task straight away, so do not start on it yourself.',
  '',
  'If you fixed a mistake this project could make again, add one rule to planning/LESSONS.md',
  '(learn-from-mistakes). If you cannot go on without a decision only a person can make, stop cleanly and',
  'end your reply with one line that starts `QUESTION:` (ask-when-stuck); do not tick the task. The person',
  'supervising this run will answer, and you will continue in this same session.',
  '',
  'Commands: you have a normal shell in your own branch (install, build, test, scripts, pipes, `&&`).',
  'Keep what comes back small: when a test or build prints a lot, read the end of it first (for example',
  '`{{test}} 2>&1 | tail -40`) and the whole of it only when something fails. `git push`, switching',
  'branches and rewriting history are refused, and nothing can approve a refused command. If you are',
  'unsure a package or version exists, look it up (for npm: `npm view <package> versions`) instead of',
  'guessing. Your work is committed for you.',
  '',
  'How your work is checked afterwards: `{{test}}` runs on your branch and FAILS if no tests run at all;',
  'then an independent reviewer reads your diff against each ticked task\'s "Done when" and LESSONS.md, and',
  'sends back what it does not accept; then the merged result is tested again before it lands. So the',
  'project needs a working test setup and real tests for what you built. Declare every package you import',
  'in package.json; the engine installs from it. Never edit the test script or switch tests off: such edits',
  'are refused.',
  '',
  'If the plan has no tick-boxes yet, first rewrite EVERY item as `- [ ] N. ...` (keeping its text exactly),',
  'ticking the ones already done.',
  'If every item is already ticked but a check below says something is missing, build what it reports, and',
  'un-tick (or add) the matching item so the plan tells the truth.'
].join('\n')

/** Brief for the reviewer: a fresh, read-only agent that judges the builder's branch. Self-grading skews
 *  positive; this is the separate evaluator. Its "no" is a repair of the builder's own session. */
const AUTOPILOT_REVIEW_PROMPT = [
  'You are the reviewer. Another agent just worked on this branch. You did not write it and you change',
  'nothing: judge only what is on disk.',
  '',
  '1. The tasks: in {{plan}}, the tasks ticked on this branch (`git diff {{base}}...HEAD -- {{plan}}`). Read',
  '   each one\'s "Done when" line. Read planning/LESSONS.md if it exists.',
  '2. The change: `git diff {{base}}...HEAD --stat`, then the diff itself (`git diff {{base}}...HEAD`).',
  '3. Accept only if, for every ticked task: the change does what its "Done when" says; there are tests that',
  '   would fail without the change; no test was weakened, skipped or deleted; no rule in LESSONS.md is broken;',
  '   and nothing is dangerous (secrets in code, destructive commands, swallowed errors).',
  '   Real changes but nothing ticked: judge them against the first unticked task. Nothing changed: accept.',
  '',
  'Reply with JSON {"done": boolean, "reason": string}. done = true when there are no blockers. When false,',
  'reason lists each blocker with its file and what to do, briefly. Do not praise and do not restate the diff.'
].join('\n')

/** Brief for the loop's own stopping condition: an honest, structured yes/no
 *  the retry loop already built for gates is driven by. */
const AUTOPILOT_CHECK_PROMPT = [
  'Read the plan at {{plan}} and compare it against the current state of the',
  'repository (recent commits, existing files, what the builder just said:',
  '{{build.result}}).',
  '',
  'Has EVERY item in the plan now been fully implemented and landed (meeting',
  'its "Done when" line where it has one)? Do not',
  'guess - look. Reply with JSON: {"done": boolean, "reason": "one or two',
  'sentences saying what, if anything, is still missing"}.'
].join('\n')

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
 *  (the builder can ask; the run waits for the answer) and an independent reviewer before anything merges. */
export const AUTOPILOT_VERSION = 8

/** The most sessions one Autopilot run starts. The real guards are the person's spending limit and the stall stop (two sessions that finish nothing). */
const AUTOPILOT_MAX_PASSES = ROUNDS.autopilotPasses

/**
 * What the builder may run: a normal shell in its own branch's directory. A list of allowed
 * commands bought nothing (`node` and `npm` already run anything) and denied ordinary work, a
 * heredoc, `&&`, a pipe, every time, since nothing can approve a prompt. What an agent must never
 * do (push, switch branches, rewrite history) is denied for every step by the adapter.
 */
const BUILDER_TOOLS = ['Bash']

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
    'Works through a plan, task by task: a builder with Agent Ship’s brain (test first, verify before done, ask when stuck, learn from mistakes) and current library docs works in its own branch; it may stop to ask you a question; the tests run; an independent reviewer checks the work against each task; then it is merged, tested again and landed. It repeats until every task is ticked, and an agent checks the plan really is done. Your spending limit and a stall stop are the safety nets.',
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
      // Free unless the builder ended with QUESTION: then the run waits for a person, and the
      // answer goes back to the same builder session. Its cap is how many questions one run may ask.
      id: 'ask', kind: 'gate', label: 'If the builder asks', position: at(1.5), budget: { maxRetries: 6 },
      config: { check: 'human', askOnly: true, command: '', instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
    },
    {
      // The builder gets fast feedback in its own session. A pass that ran no
      // tests is not a pass (requireTests), or the gate verifies nothing.
      id: 'tests', kind: 'gate', label: 'Tests pass', position: at(2), budget: { maxRetries: 3 },
      config: { check: 'command', command: '{{test}}', requireTests: true, instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
    },
    {
      // The separate evaluator: a fresh, read-only agent reads the diff against the ticked tasks and the
      // project's lessons. "No" is a repair of the builder's own session, not a fresh start.
      id: 'review', kind: 'gate', label: 'Independent review', position: at(2.5), budget: { maxRetries: 3, maxUsd: 0.6 },
      config: { check: 'agent', repairOnFail: true, command: '', instructions: '', agentPrompt: AUTOPILOT_REVIEW_PROMPT, agentModel: FIXED_MODELS.reader, agentTools: REVIEWER_TOOLS }
    },
    { id: 'merge', kind: 'merge', label: 'Merge into the base branch', position: at(3), budget: { maxUsd: 1 }, config: { baseBranch: '{{base}}', resolveConflicts: true, resolverPrompt: RESOLVER_PROMPT } },
    {
      // What lands is the merged result, so that is what is tested (skipped when it is
      // exactly the tree that just passed). A failure goes back to the builder.
      // The base branch only moves after this passes.
      id: 'verify', kind: 'gate', label: 'Test the merged result', position: at(4), budget: { maxMinutes: 15, maxRetries: LAND_REPAIR_ATTEMPTS },
      config: { check: 'command', command: '{{test}}', requireTests: true, instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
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
    edge('build', 'ask', 'branch'),
    edge('ask', 'tests', 'verdict', 'pass'),
    edge('ask', 'build', 'verdict', 'fail'),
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
const TASK_BUILD_SYSTEM = [
  "You are a senior engineer with a designer's eye, building one task of a larger plan (or a short chain of them, in",
  'order) in your own branch. Other agents build other tasks at the same time: keep your changes to what your task',
  'needs, and do not restructure code that other tasks own.',
  '',
  'Know the product before you touch it. Read planning/OVERVIEW.md (what this is and for whom), planning/DIRECTION.md',
  'if it exists (the concept, look and feel everything must match), planning/LESSONS.md if it exists (rules this',
  'project learned from its mistakes: follow them), and planning/DESIGN.md when your task depends on how the pieces',
  'fit. "Earlier work" in your prompt says what already exists.',
  '',
  'The bar is a person using it, not the tests. Tests are the floor: turn the "Done when" line into a failing test',
  'first, then build until it passes. Then make the result good. Anything a person sees should look deliberate and',
  'match DIRECTION.md, respond to what they do, and make it obvious what to do next. When the task has an "In the',
  'app" line, that is what a person must be able to do and see. Do not stop at the literal minimum when a small,',
  'in-scope touch makes it clearly better, and never hand over something you would be embarrassed to show.',
  '',
  'See it before you call it done. For anything a person sees: start the app with its dev command using the Bash',
  "tool's run_in_background option (never `&`), open it with the browser tools, do what the \"In the app\" line says,",
  'take a screenshot and look at it critically: layout, contrast, scale, motion, and whether a newcomer would know',
  'what to do. Read the console for errors. Fix what is wrong and look again. When you are done, stop the server',
  'with TaskStop: your session cannot end while it runs.',
  '',
  'Use what helps. Your skills: spec-first, verify-before-done, debug-systematically, current-docs, check-in-browser,',
  'and for what people see, design-taste, make-it-feel-good and free-assets. Web search, for techniques and',
  'references. Subagents, for research that would otherwise fill your context. Free assets whose licence allows it',
  '(CC0 textures, HDRIs, models and sounds, open fonts) are welcome when DIRECTION.md asks for a look code alone will',
  "not reach: put them in the project's assets folder and record each source and licence in ASSETS.md.",
  '',
  'When a task is built and verified, tick it in the plan file (change its `- [ ]` to `- [x]`, nothing else in that',
  'file) before starting the next one you were given. End with a handoff of at most five sentences: what you built and',
  'where it lives, how to use or extend it, and what you verified and how (what you saw in the browser, too). Later',
  'tasks are told exactly this. If you fixed a mistake this project could make again, add one rule to',
  'planning/LESSONS.md.',
  '',
  'Decisions the plan left open: when you had to decide something a person will notice in the product (what it does,',
  'what it shows, how it behaves; not code structure or naming) and planning/OVERVIEW.md, planning/DIRECTION.md and',
  'your task do not settle it, build on your best choice and add one line per decision after your handoff, at most',
  'three: `GUESS: <the decision, in product words>: <what you built> | <a real alternative> | <another>`. For example',
  '`GUESS: Shared lists are: read-only | editable by anyone with the link`. A decision the Assumptions in OVERVIEW.md',
  'already settle is not a guess. No open decisions: no GUESS lines. A guess never stops you.',
  '',
  'If you cannot go on without a decision only a person can make, stop cleanly and end your reply with one line',
  'that starts `QUESTION:`; do not tick the task. The answer comes back to this same session.',
  '',
  "Commands: you have a normal shell in your own branch (install, build, test, scripts, pipes, `&&`). Keep what",
  'comes back small, because everything a command prints stays in your context for the rest of the session: when a',
  'test or build prints a lot, read the end of it first (add `2>&1 | tail -40` to the command) and the whole of it only when',
  'something fails; search files instead of printing them. `git push`, switching branches and rewriting history are',
  'refused. If you are unsure a package or version exists, look it up instead of guessing. Your work is committed',
  'for you.',
  '',
  'How your work is checked afterwards: the test command runs on your branch and FAILS if no tests run at all; an',
  'independent reviewer reads your diff and, for anything a person sees, opens it in a browser; the merged result is',
  'tested again before it lands. Declare every package you import. Never edit the test script or switch tests off:',
  'such edits are refused.'
].join('\n')

const TASK_BUILD_PROMPT = [
  'The plan file is {{plan}}. The test command is `{{test}}`.',
  '',
  'Earlier work (what already exists; the tasks yours needs come first):',
  '{{handoff}}',
  '',
  'YOUR TASK, OR TASKS IN ORDER:',
  '{{task}}'
].join('\n')

const TASK_REVIEW_PROMPT = [
  'You are the reviewer. Another agent just built this on this branch. You did not write it and you change nothing:',
  'judge only what is on disk and what the app does.',
  '',
  'The task, or tasks in order:',
  '{{task}}',
  '',
  'The tests already passed on this branch. Read planning/OVERVIEW.md, and planning/DIRECTION.md and',
  'planning/LESSONS.md if they exist. Look at `git diff {{base}}...HEAD --stat`, then the diff itself.',
  '',
  "If the change is something a person sees and you have browser tools, look at it. {{running}} Do what the task's",
  '"In the app" line says, and take a screenshot. If you started a server yourself, stop it with TaskStop before you answer.',
  '',
  'Reject when: it does not do what "Done when" and "In the app" say; no test would fail without the change; a test',
  'was weakened, skipped or deleted; a rule in LESSONS.md is broken; it is dangerous (secrets in code, destructive',
  'commands, swallowed errors); or, in the browser, it is broken, logs errors, is confusing to use, or clearly clashes',
  'with DIRECTION.md. Nothing changed at all: reject. Do not reject over taste alone when it is in line with the',
  'direction.',
  '',
  'Reply with JSON {"done": boolean, "reason": string}. done = true when there are no blockers. When false, reason',
  'lists each blocker with its file and what to do, briefly. Do not praise and do not restate the diff.'
].join('\n')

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
        id: 'ask', kind: 'gate', label: 'If the builder asks', position: at(1.5), budget: { maxRetries: 6 },
        config: { check: 'human', askOnly: true, command: '', instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
      },
      {
        id: 'tests', kind: 'gate', label: 'Tests pass', position: at(2), budget: { maxRetries: 3 },
        config: { check: 'command', command: '{{test}}', requireTests: true, instructions: '', agentPrompt: '', agentModel: 'default', agentTools: [] }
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
      edge('build', 'ask', 'branch'),
      edge('ask', 'tests', 'verdict', 'pass'),
      edge('ask', 'build', 'verdict', 'fail'),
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

const QA_PROMPT = [
  'You are the toughest fair critic this product will meet: a QA lead and a creative director in one. Every task in',
  'the plan has been built and landed. Use the real thing and say what stands between it and something people love.',
  '',
  'Read planning/OVERVIEW.md (the promise), planning/DIRECTION.md if it exists (the concept, look and feel), and',
  '{{plan}} (what was built).',
  '{{previous}}',
  '',
  'Then use it. {{running}} Go through it as a first-time user would: the first minute, every must-have in OVERVIEW.md,',
  'and the signature moments in DIRECTION.md. Take screenshots and look at them hard. Read the console. If it does',
  'not start at all, that is the first thing to fix. If you started a server yourself, stop it with TaskStop before you answer.',
  '',
  'Score three things from 1 to 10 as a demanding user would, not as the author:',
  '- works: everything promised works, with no errors, dead ends or confusing steps;',
  '- looks: deliberate and consistent with DIRECTION.md, nothing generic, placeholder or unfinished;',
  '- feels: responsive and satisfying, with the moments people will remember.',
  'Ask yourself: what feels generic? What is the one thing a person will remember? What would a great studio add?',
  '',
  '"ship" only when every score is 8 or more and nothing important is missing. Otherwise "polish", with at most',
  '{{maxTasks}} tasks, the most valuable first: fix what is broken, then the first minute, then the signature',
  'moments, then finish. Each task is small enough for one agent in one session and concrete (name the screen, file',
  'or behaviour), with a "doneWhen" a test can check and an "inApp" saying what a person will see. Give each a kind',
  '(polish, ui, feature, integration, or mechanical for a rote fix) and a size (S or M: anything bigger is two tasks).',
  'Give each task the goal it fixes in "goal": a must-have (M1, M2 …) or a signature moment (D1 …), or "none".',
  '',
  "Then check each goal in the person's own words: the must-haves in planning/OVERVIEW.md are M1, M2 … in their",
  'order, the signature moments in planning/DIRECTION.md are D1, D2 … Leave out any marked (dropped). For each, in',
  '"goals": "pass" only when you did it in the running app and it held, exactly as written; "fail" when it did not;',
  '"unsure" when you could not try it. "saw" is one plain sentence of what you saw, for the person.',
  'A goal holds only where the whole product must work: if "Done when" in OVERVIEW.md names a phone width, keyboard',
  'alone, reduced motion or the like, try each goal there too, and fail it if it breaks there, saying where in "saw".',
  '{{focus}}',
  '',
  'Reply only with the JSON the schema asks for. "summary" is three sentences at most, for the person who asked for',
  'this product: how it is now, and what the next round would change.'
].join('\n')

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
 * into the repository, so the Floor's Autopilot switch has something to
 * point at. Writes directly to the live checkout (no worktree) - the same
 * choice Supervisor already makes for an agent that is meant to touch the
 * project broadly, and here the "broad" touch is exactly one new file.
 */
export function buildPlanBlueprint(): Blueprint {
  const prompt = [
    `First, check whether ${PLANNING_DIR}/ already holds real planning documents`,
    `(Glob for ${PLANNING_DIR}/*.md and read what is there). If it does, read them`,
    `and write ${PLAN_FILE} as a distilled, actionable summary of what they already`,
    'say - do not overwrite or contradict them, and do not invent a new idea when',
    'one is already recorded.',
    '',
    'Otherwise, this is a new project with nothing written down yet. From the idea',
    'below, write the standard planning package, using the Write tool. These are',
    'the files and the sections each one has:',
    '',
    templateForPrompt(),
    '',
    'Keep every document proportional to the idea - a small idea gets short',
    `documents, not padding. Skip ${DESIGN_FILE} only if the idea is too small to`,
    'have a "design" (e.g. a single script). Be specific in the plan: name real',
    'files, commands and behaviour, not vague goals.',
    '',
    `Think like a creative director as well as an engineer. ${DIRECTION_FILE} says what`,
    'makes this one worth using: a concept with a hook, the signature moments people',
    'will remember, a look (palette in hex, type, lighting and materials, real',
    'references), a feel, and the first minute. Make it bold and specific: every',
    'builder reads it before touching anything. Free, properly licensed assets',
    '(CC0 textures, HDRIs, models, sounds, open fonts) are available to the builders.',
    '',
    PLAN_RULES,
    '',
    'Write each item as `- [ ] N. **Title.**` with its lines indented under it, and a',
    'blank line between items.',
    '',
    'If the idea is ambiguous, record the assumption you made under Assumptions in',
    `${OVERVIEW_FILE} rather than leaving it open.`,
    '',
    'The idea:',
    '{{idea}}',
    '',
    'When you are done, reply with a one-line confirmation of which files you wrote.'
  ].join('\n')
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
