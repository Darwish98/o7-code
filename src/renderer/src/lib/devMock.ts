// Dev-only stand-in for the preload bridge, so the renderer can be opened in
// a plain browser (no Electron, no Claude Code) while working on the UI.
// Guarded by import.meta.env.DEV at the call site, so it never ships.
import { mockStudio } from './mockStudio'
import type {
  AgentEvent,
  AgentShipApi,
  GitState,
  Project,
  SessionSummary,
  Settings
} from '../../../preload'
import { slugify, usdCeiling } from '../../../shared/flows/blueprint'
import { cliNews } from '../../../shared/models/cliNews'
import { applyTurn, compilePackage, editSection, emptySections, readinessOf, reviseAssumptions, type AssumptionChange, type InterviewOption, type InterviewState } from '../../../shared/plan/interview'
import { parseMind, type SessionControlState } from '../../../shared/live/mind'
import { PLAN_TEMPLATE } from '../../../shared/plan/planTemplate'
import { blastRadius, parseKnobs, setKnob } from '../../../shared/plan/knobs'
import { addMustHave, dropGoal, goalOf, goalsOf, markKept } from '../../../shared/plan/goals'
import { guessesIn, settleGuess } from '../../../shared/plan/guesses'
import { answersFromPicks, fixesUntilPass, holdsLanding } from '../../../shared/plan/mode'
import { addTask, parsePlan, sequentialNeeds, untickAll } from '../../../shared/plan/planGraph'
import { modeSettings } from '../../../shared/plan/mode'
import { initialRun, recordChecks, overallStatus, pickFixes, readyToStart, retryTask, settle, spentOf, syncPlan, wantsQa, type PlanRunState, type SuggestedFix, type TaskRun } from '../../../shared/plan/planRun'
import { buildLandBlueprint, buildPlanBlueprint, fromPattern, LAND_FLOW, PATTERNS, PLAN_FLOW } from '../../../shared/flows/patterns'
import type { RunEvent } from '../../../shared/flows/runs'
import type { UsageWait } from '../../../shared/models/usageLimit'
import { parseBlueprint, type Blueprint } from '../../../shared/flows/schema'
import { DEFAULT_MODEL_SETTINGS, type ModelSettings } from '../../../shared/models/providers'
import type { UpdateState } from '../../../shared/release'

/** The mock's privacy switches: all on, as a fresh install has them. */
const mockPrivacy = { updateChecks: true, docsLookups: true, liveHook: true }

/** The mock's updates: a newer release waits, as it would on GitHub. */
let mockUpdate: UpdateState = { current: '0.2.0', status: 'idle', auto: false }
const updateListeners = new Set<(s: UpdateState) => void>()
const putUpdate = (patch: Partial<UpdateState>): UpdateState => {
  mockUpdate = { ...mockUpdate, ...patch }
  for (const fn of updateListeners) fn(mockUpdate)
  return mockUpdate
}

/** The mock's Settings, Models. */
let mockModels: ModelSettings = { ...DEFAULT_MODEL_SETTINGS, jobs: { review: 'openai' } }
let mockConfig: Record<string, number | string> = {}

const projects: Project[] = [
  { id: 'p1', name: 'frontend-app', path: 'C:/dev/frontend-app' },
  { id: 'p2', name: 'api-server', path: 'C:/dev/api-server' },
  { id: 'p3', name: 'infra-tools', path: 'C:/dev/infra-tools' }
]

const now = Date.now()

const sessions: SessionSummary[] = [
  {
    sessionId: 's-nova',
    cwd: 'C:/dev/frontend-app',
    gitBranch: 'feat/dashboard-redesign',
    title: 'Dashboard redesign',
    lastPrompt: 'Restyle the dashboard cards',
    model: 'claude-opus-5',
    entrypoint: 'claude-desktop',
    updatedAt: now - 40_000,
    contextTokens: 180_000,
    contextLimit: 1_000_000,
    billedTokens: 0,
    isSidechain: false
  },
  {
    sessionId: 's-vega',
    cwd: 'C:/dev/frontend-app',
    gitBranch: 'main',
    title: 'Bug triage',
    lastPrompt: 'Look at the failing snapshot tests',
    model: 'claude-sonnet-5',
    entrypoint: 'cli',
    updatedAt: now - 3 * 60 * 60 * 1000,
    contextTokens: 910_000,
    contextLimit: 1_000_000,
    billedTokens: 0,
    isSidechain: false
  },
  {
    sessionId: 's-atlas',
    cwd: 'C:/dev/api-server',
    gitBranch: 'feat/auth-middleware',
    title: 'Auth middleware',
    lastPrompt: 'Add refresh-token rotation',
    model: 'claude-opus-5',
    entrypoint: 'claude-desktop',
    updatedAt: now - 90_000,
    contextTokens: 420_000,
    contextLimit: 1_000_000,
    billedTokens: 0,
    isSidechain: false
  },
  {
    sessionId: 's-echo',
    cwd: 'C:/dev/api-server',
    gitBranch: 'test/regression-suite',
    title: 'QA regression suite',
    lastPrompt: 'Write regression tests for the login flow',
    model: 'claude-sonnet-5',
    entrypoint: 'cli',
    updatedAt: now - 26 * 60 * 60 * 1000,
    contextTokens: 640_000,
    contextLimit: 1_000_000,
    billedTokens: 0,
    isSidechain: false
  },
  {
    sessionId: 's-juno',
    cwd: 'C:/dev/infra-tools',
    gitBranch: 'ops/ci-pipeline',
    title: 'DevOps: CI pipeline',
    lastPrompt: 'Fix the flaky deploy step',
    model: 'claude-opus-5',
    entrypoint: 'claude-desktop',
    updatedAt: now - 20 * 60 * 1000,
    contextTokens: 95_000,
    contextLimit: 1_000_000,
    billedTokens: 0,
    isSidechain: false
  }
]

const gitStates: Record<string, GitState> = {
  'C:/dev/frontend-app': {
    isRepo: true,
    head: 'a1b2c3d',
    branch: 'feat/dashboard-redesign',
    baseBranch: 'main',
    ahead: 3,
    dirtyFiles: 2,
    hasUnmergedWork: true
  },
  'C:/dev/api-server': {
    isRepo: true,
    head: 'a1b2c3d',
    branch: 'feat/auth-middleware',
    baseBranch: 'main',
    ahead: 5,
    dirtyFiles: 0,
    hasUnmergedWork: true
  },
  'C:/dev/infra-tools': {
    isRepo: true,
    head: 'a1b2c3d',
    branch: 'ops/ci-pipeline',
    baseBranch: 'main',
    ahead: 0,
    dirtyFiles: 0,
    hasUnmergedWork: false
  }
}

const MOCK_SCRIPT: { message: string; options?: InterviewOption[]; sections: { key: string; content: string }[]; assumptions?: string[] }[] = [
  // As long as a real first question: three concepts, each with its moments and its look.
  {
    message:
      "The repository is empty, so we are starting fresh. Every server you named already answers a health address, so the first version can be honest about what is up without installing anything on them.\n\nFirst decision: the concept. Here are three different takes. I'd pick **Night Watch**. Which one feels like yours?\n\nSources: [Health check patterns](https://learn.microsoft.com/azure/architecture/patterns/health-endpoint-monitoring) · [systemd restart](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html)",
    options: [
      { label: 'Night Watch', detail: 'A calm wall of lights, one per server, that you can read from across the room. Memorable moments: a healthy server breathes slowly, a failing one turns amber and rises to the top by itself. Restarting is a key you hold for two seconds, so it can never happen by accident. Look and feel: a deep ink background with warm signal colours, large type and almost no chrome, like the bridge of a ship at night.', recommended: true, preview: { kind: 'palette', colors: ['#0f1419', '#1d2730', '#e8b04a', '#5fb98a', '#f1ede4'] } },
      { label: 'The Logbook', detail: 'Every server keeps a diary, and the page reads like one. Memorable moments: each morning opens with "All quiet" or the one thing that was not, and every restart asks for a sentence on why, which becomes the history. Look and feel: an editorial page with serif headings, ruled lines and one red for trouble. It feels like a record someone cared to write.', recommended: false, preview: { kind: 'flow', steps: ['Open the day', 'Read what happened', 'Restart, and say why', 'It joins the record'] } },
      { label: 'Control Room', detail: 'Everything at once for someone who lives in it all day. Memorable moments: type a server name anywhere to jump to it, and undo a restart within ten seconds. Look and feel: dense and precise, monospaced numbers, thin lines, keyboard first.', recommended: false, preview: { kind: 'layout', blocks: [{ x: 0, y: 0, w: 3, h: 8, label: 'Servers' }, { x: 3, y: 0, w: 9, h: 5, label: 'Health' }, { x: 3, y: 5, w: 9, h: 3, label: 'Log' }] } }
    ],
    sections: [{ key: 'overview/goal', content: 'See which servers are healthy, and restart one safely.' }, { key: 'overview/users', content: 'One operator, and whoever is on call.' }],
    assumptions: ['A4 Where it runs: this computer | a shared server']
  },
  {
    message: 'How should the main screen be laid out?',
    options: [
      { label: 'Sidebar and list', detail: 'Branches on the left, details on the right', recommended: true, preview: { kind: 'layout', blocks: [{ x: 0, y: 0, w: 4, h: 8, label: 'Branches' }, { x: 4, y: 0, w: 8, h: 8, label: 'Details' }] } },
      { label: 'One table', detail: 'Everything in one sortable table', recommended: false, preview: { kind: 'layout', blocks: [{ x: 0, y: 0, w: 12, h: 2, label: 'Filters' }, { x: 0, y: 2, w: 12, h: 6, label: 'Table' }] } },
      { label: 'Cards', detail: 'One card per branch', recommended: false, preview: { kind: 'layout', blocks: [{ x: 0, y: 0, w: 6, h: 4, label: 'Card' }, { x: 6, y: 0, w: 6, h: 4, label: 'Card' }, { x: 0, y: 4, w: 6, h: 4, label: 'Card' }, { x: 6, y: 4, w: 6, h: 4, label: 'Card' }] } }
    ],
    sections: [{ key: 'overview/goal', content: 'Find branches that are safe to delete.' }]
  },
  {
    message: 'Which look fits it best?',
    options: [
      { label: 'Warm paper', detail: 'Calm and readable', recommended: true, preview: { kind: 'palette', colors: ['#f5f0e8', '#e5dbcc', '#24201c', '#c75608'] } },
      { label: 'Night mode', detail: 'Easy on the eyes', recommended: false, preview: { kind: 'palette', colors: ['#141312', '#2d2a26', '#f2e6d6', '#6aa8ea'] } }
    ],
    sections: []
  },
  {
    message: 'What should happen when you delete a branch?',
    options: [
      { label: 'Ask first', detail: 'One confirmation each time', recommended: true, preview: { kind: 'flow', steps: ['Pick a branch', 'Confirm', 'Deleted'] } },
      { label: 'Undo instead', detail: 'Deleted at once, undo for 30 seconds', recommended: false, preview: { kind: 'flow', steps: ['Pick a branch', 'Deleted', 'Undo?'] } }
    ],
    sections: []
  },
  { message: 'I looked through the repo. Who is this for: just you, or other developers too?', options: [{ label: 'Just me', detail: 'No accounts, no sharing', recommended: true }, { label: 'Other developers', detail: 'Needs docs and a stable interface', recommended: false }], sections: [{ key: 'overview/goal', content: 'Find branches that are safe to delete.' }] },
  { message: 'What does "safe to delete" mean? Give me a real example of a branch you would delete and one you would not.', sections: [{ key: 'overview/users', content: 'A solo developer.' }], assumptions: ['Runs locally, no network'] },
  {
    message: 'That is enough for me to write the plan. I assumed a few things: settle the ones you care about.',
    sections: [],
    assumptions: ['A1 Branches: local only | local and remote', 'A2 Deleting: ask each time | undo for 30 seconds', 'A3 Look: warm paper | night mode | follow the system', 'Merged means merged into main']
  }
]
// --- the plan map, simulated: a task fails on purpose, so blocking can be seen -----

const mockPlans: Record<string, string> = {
  p1: `# Dashboard - Plan

- [ ] 1. **First dashboard.** Cards for the key metrics from sample data, laid out for desktop and phone.
      Done when: \`npm test\` passes with a test that renders every card.
      Covers: M1, M2, M3, M4
      Rests on: A1, A2
      Kind: slice · Size: M
      Needs: none

- [ ] 2. **Card design.** Restyle the cards from one set of design tokens.
      Done when: a snapshot test of a card passes in both themes.
      Covers: M1
      Rests on: A1
      Needs: 1

- [ ] 3. **Phone layout.** One column under 900px, with the most important card first.
      Done when: a layout test passes at both widths.
      Covers: M2
      Rests on: A2
      Needs: 1

- [ ] 4. **Live numbers.** Fill the cards from GET /metrics.
      Done when: an API test covers an empty account, and a card shows real data.
      Covers: M3
      Rests on: A3
      Needs: 1

- [ ] 5. **Count up.** Numbers count up when they change.
      Done when: a test sees the number animate to its new value.
      Covers: D1
      Rests on: none
      Kind: polish · Size: S
      Needs: 4

- [ ] 6. **Docs.** Describe the dashboard in the README.
      Done when: the README has a Dashboard section.
      Covers: none
      Rests on: none
      Needs: 1
`,
  p2: `# Auth - Plan

- [ ] Add login form
- [ ] Add session cookie
- [ ] Add logout
`
}
/** What the sample plan rests on: its must-haves and knobs, and its signature moments. */
const mockDocs: Record<string, { overview: string; direction: string }> = {
  p1: {
    overview: `# Dashboard - Overview

## Goal

See how your business is doing before your coffee is ready.

## Must-haves

1. **Key metrics at a glance:** revenue, signups and churn, each on its own card, readable in a second without scrolling.
2. Works on a phone.
3. The numbers are live.
4. **It remembers:** after a reload the dashboard is as you left it, with the same range and theme.

## Assumptions

- ✓ A1 Theme: follow the system | light | dark
- A2 Layout: two columns | one column
- A3 Data: live API | sample data (sample data needs A2 = one column)
`,
    direction: `## Signature moments

- Numbers count up when they change.
`
  }
}
const mockRuns = new Map<string, PlanRunState>()
const mockUsageWait: UsageWait | null = /[?&]limit\b/.test(window.location.search)
  ? { until: Date.now() + 95 * 60_000, since: Date.now() - 35 * 60_000, message: "You've hit your session limit · resets 12:20pm (Europe/Stockholm)" }
  : null
const mockUsageListeners = new Set<(w: UsageWait | null) => void>()
const mockPlanListeners = new Set<(s: PlanRunState) => void>()
const emitPlan = (s: PlanRunState): void => {
  mockRuns.set(s.projectId, s)
  for (const cb of mockPlanListeners) cb(s)
}

/** What the mock look at the result suggests. */
const MOCK_FIXES: SuggestedFix[] = [
  { title: 'Friendlier empty state', detail: 'The empty list says nothing; show what to do first.', doneWhen: 'An empty list shows one line and an Add button', inApp: 'Open with no items', kind: 'ui', size: 'S' },
  { title: 'Phone layout', detail: 'Cards overflow below 400px.', doneWhen: 'No sideways scroll at 375px', inApp: 'Narrow the window', kind: 'ui', size: 'S' },
  { title: 'Undo after delete', detail: 'Deleting is instant and final.', doneWhen: 'A toast offers Undo for 5 seconds', inApp: 'Delete an item', kind: 'feature', size: 'M' }
]

/** What the mock builders could not find in the plan, as their last message would say it. */
const MOCK_GUESSES: Record<string, string> = {
  'Card design': 'GUESS: Each card shows: the number and a 7-day trend | the number only',
  'Live numbers': 'GUESS: Numbers refresh: every 5 seconds | every minute | when you click refresh\nGUESS: While offline the cards show: the last numbers, greyed | a "no connection" message'
}

function simulatePlan(projectId: string): void {
  const tick = (): void => {
    let r = mockRuns.get(projectId)
    if (!r || r.status === 'stopped') return
    const tasks = parsePlan(mockPlans[projectId] ?? '')
    const set = (key: string, patch: Partial<TaskRun>): void => {
      r = settle({ ...r!, tasks: r!.tasks.map((t) => (t.key === key ? { ...t, ...patch } : t)) }, tasks)
    }
    // Hands-on: a finished task waits for the person to land it.
    for (const t of r.tasks.filter((x) => x.status === 'landing'))
      set(t.key, holdsLanding(r) && !t.landOk ? { waitsForYou: true, reason: 'Built and reviewed. Land it when you have looked.' } : { status: 'landed', costUsd: t.costUsd + 0.02, waitsForYou: false })
    for (const t of r.tasks.filter((x) => x.status === 'running')) {
      if (t.title === 'Card component' && !t.costUsd) set(t.key, { status: 'failed', reason: 'Tests never passed: the snapshot differs in dark mode.', runId: undefined, costUsd: t.costUsd + 0.14, tokens: t.tokens + 9000 })
      else {
        // Hands-off: the proxy answers what the person's picks decide; here, how often live numbers refresh.
        const guesses = guessesIn(MOCK_GUESSES[t.title] ?? '').map((g) =>
          answersFromPicks(r!) && g.decision === 'Numbers refresh' ? { ...g, answer: 'kept' as const, knob: 'A9', by: 'picks' as const, cite: 'OVERVIEW, Must-haves: "The numbers are live."' } : g
        )
        set(t.key, { status: 'landing', branch: `agentship/${t.key}`, costUsd: t.costUsd + 0.15, tokens: t.tokens + 12000, summary: 'Built it, and the tests prove it.', ...(guesses.length ? { guesses } : {}) })
      }
    }
    for (const t of readyToStart(r, tasks)) set(t.key, { status: 'running', runId: `mock-${t.key}` })
    const busy = r!.tasks.filter((t) => t.status === 'running').map((t) => t.id)
    if (busy.length > 1) {
      const said = (r!.crew ?? []).length % 2
      r = { ...r!, crew: [...(r!.crew ?? []), said ? { at: Date.now(), kind: 'said' as const, from: busy[0], to: busy.slice(1), text: 'the card now takes a "tone" prop, src/Card.tsx' } : { at: Date.now(), kind: 'overlap' as const, from: busy[0], to: busy.slice(1), text: 'src/App.tsx' }] }
    }
    // Everything landed: a look at the result, which then suggests fixes for the person to pick.
    if (r.qa?.status === 'running') {
      // It checks each goal it can see in the app, in the person's words; taste is left to the person.
      const goals = goalsOf(mockDocs[projectId]?.overview ?? '', '').filter((g) => !g.dropped)
      const checks = Object.fromEntries(goals.map((g, i) => [g.id, i === 1 ? { verdict: 'fail' as const, saw: 'At 375px the cards overflow sideways.' } : { verdict: 'pass' as const, saw: `Checked: ${g.text.toLowerCase()}` }]))
      const qa = recordChecks(r.qa, checks, r.tasks.filter((t) => t.status === 'landed').map((t) => t.key))
      // Hands-off: the failed goal got a fix, and passed once it landed (shown as one fix, passed first time, on M1).
      if (fixesUntilPass(r)) r = { ...r, fixTries: { M1: 1, M2: 1 } }
      r = { ...r, qa: { ...qa, status: 'review', runId: undefined, verdict: 'polish', scores: { works: 8, looks: 6, feels: 7 }, summary: 'Works end to end; the empty state and the mobile layout feel unfinished.', suggested: MOCK_FIXES, spentUsd: qa.spentUsd + 1.2 } }
    }
    else if (wantsQa(r)) r = { ...r, qa: { ...r.qa!, status: 'running', round: r.qa!.round + 1 } }
    r = { ...r!, status: overallStatus(r!) }
    emitPlan(r)
    if (r.status === 'running') setTimeout(tick, 1800)
  }
  setTimeout(tick, 400)
}

const mockPlanAddListeners = new Set<(a: { projectId: string; line: string }) => void>()
const mockActivityListeners = new Set<(a: { id: string; line: string }) => void>()
/** What a mock interview turn says it is doing, a line every half second, as the real one streams. */
async function mockThinking(): Promise<void> {
  for (const line of ['Thinking it over', 'Searching the web for “cozy weather sandbox toys”', 'Reading OVERVIEW.md', 'Writing it up']) {
    for (const cb of mockActivityListeners) cb({ id: 'demo', line })
    await new Promise((r) => setTimeout(r, 650))
  }
}

const mockInterview = {
  state: null as InterviewState | null,
  turn(i: number): InterviewState {
    const st = this.state!
    const t = MOCK_SCRIPT[Math.min(i, MOCK_SCRIPT.length - 1)]
    const done = i >= MOCK_SCRIPT.length - 1
    const filled = done ? PLAN_TEMPLATE.flatMap((d) => d.sections.filter((x) => x.required).map((x) => ({ key: `${d.id}/${x.id}`, content: `Settled ${x.title.toLowerCase()}.` }))) : t.sections
    const merged = applyTurn(st.sections, st.assumptions, { message: t.message, options: t.options ?? [], sections: filled.map((x) => ({ ...x, status: done ? 'ready' : 'partial' })), assumptions: t.assumptions ?? [] }, st.settled)
    this.state = { ...st, ...merged, turns: i + 1, spentUsd: st.spentUsd + 0.04, ...readinessOf(merged.sections), messages: [...st.messages, { role: 'agent', text: t.message, options: t.options }] }
    this.state.status = this.state.buildable ? 'ready' : 'asking'
    return this.state
  },
  async start(projectId: string, idea: string): Promise<InterviewState> {
    await mockThinking()
    const sections = emptySections()
    this.state = { id: 'demo', projectId, status: 'asking', choices: [], messages: idea.trim() ? [{ role: 'user', text: idea.trim() }] : [], sections, assumptions: [], spentUsd: 0, capUsd: 1.5, turns: 0, maxTurns: 14, ...readinessOf(sections) }
    return this.turn(0)
  },
  async answer(text: string): Promise<InterviewState> {
    await mockThinking()
    this.state = { ...this.state!, messages: [...this.state!.messages, { role: 'user', text }] }
    return this.turn(this.state.turns)
  },
  async finish(): Promise<InterviewState> {
    await mockThinking()
    this.state = { ...this.turn(MOCK_SCRIPT.length - 1), planned: true }
    return this.state
  },
  async settle(changes: AssumptionChange[]): Promise<InterviewState> {
    const st = this.state!
    const r = reviseAssumptions(st, changes)
    this.state = { ...st, assumptions: r.assumptions, settled: r.settled, choices: r.choices }
    if (!r.said.length) return this.state
    await mockThinking()
    const said = r.said.length === 1 ? r.said[0] : `Changed ${r.said.length} assumptions:\n${r.said.map((x) => `- ${x}`).join('\n')}`
    const message = `Updated the plan: ${r.said.length} item${r.said.length === 1 ? '' : 's'} now build${r.said.length === 1 ? 's' : ''} what you chose.`
    this.state = { ...this.state, spentUsd: this.state.spentUsd + 0.05, turns: this.state.turns + 1, messages: [...this.state.messages, { role: 'user', text: said }, { role: 'agent', text: message }] }
    return this.state
  },
  edit(key: string, text: string): InterviewState {
    this.state = { ...this.state!, sections: editSection(this.state!.sections, key, text) ?? this.state!.sections }
    return this.state
  }
}

// --- the Live tab: a transcript that grows while you watch -----------------------

type Step =
  | { say: string }
  | { think: string }
  | { todos: [string, 'pending' | 'in_progress' | 'completed'][] }
  | { tool: string; input: Record<string, unknown>; fail?: string; diff?: [number, number] }

const NOVA_SCRIPT: Step[] = [
  { think: '' },
  { say: "I'll start by reading the current dashboard and the design tokens." },
  { todos: [['Read the dashboard and the tokens', 'in_progress'], ['Restyle the Card component', 'pending'], ['Update the Dashboard grid', 'pending'], ['Test the new layout', 'pending']] },
  { tool: 'Read', input: { file_path: 'C:/dev/frontend-app/src/components/Dashboard.tsx' } },
  { tool: 'Read', input: { file_path: 'C:/dev/frontend-app/src/styles/tokens.css' } },
  { think: 'The cards hard-code their colours. Switching them to the token variables keeps dark mode working without a second stylesheet.' },
  { tool: 'Edit', input: { file_path: 'C:/dev/frontend-app/src/components/Card.tsx' }, diff: [18, 7] },
  { todos: [['Read the dashboard and the tokens', 'completed'], ['Restyle the Card component', 'completed'], ['Update the Dashboard grid', 'in_progress'], ['Test the new layout', 'pending']] },
  { tool: 'Edit', input: { file_path: 'C:/dev/frontend-app/src/components/Dashboard.tsx' }, diff: [9, 3] },
  { tool: 'Bash', input: { command: 'npm test' }, fail: 'FAIL src/components/Dashboard.test.tsx: expected 3 columns, received 2' },
  { think: '' },
  { say: 'One test still expects the old three-column grid. The new design uses two columns below 900px, so the test is out of date, not the code.' },
  { tool: 'Edit', input: { file_path: 'C:/dev/frontend-app/src/components/Dashboard.test.tsx' }, diff: [4, 2] },
  { tool: 'Bash', input: { command: 'npm test' } },
  { todos: [['Read the dashboard and the tokens', 'completed'], ['Restyle the Card component', 'completed'], ['Update the Dashboard grid', 'completed'], ['Test the new layout', 'completed']] },
  { say: 'Done: the cards use the design tokens, the grid is two columns on narrow screens, and all 42 tests pass.' }
]

const shortScript = (task: string): Step[] => [
  { say: `Looking at what "${task}" needs first.` },
  { tool: 'Grep', input: { pattern: task.split(' ').slice(-1)[0] ?? 'TODO' } },
  { tool: 'Read', input: { file_path: 'src/index.ts' } },
  { think: '' },
  { tool: 'Edit', input: { file_path: 'src/index.ts' }, diff: [6, 1] },
  { tool: 'Bash', input: { command: 'npm test' } }
]

/** Transcript lines for the first `n` steps of a script, shaped like Claude Code's own. */
function transcriptOf(prompt: string, script: Step[], n: number, t0: number): string[] {
  const lines: string[] = [JSON.stringify({ type: 'user', uuid: 'u0', timestamp: new Date(t0).toISOString(), message: { role: 'user', content: prompt } })]
  script.slice(0, n).forEach((s, i) => {
    const at = new Date(t0 + (i + 1) * 3000).toISOString()
    const uuid = `a${i}`
    const usage = { input_tokens: 40, cache_read_input_tokens: 60_000 + i * 4_000, output_tokens: 300 }
    const assistant = (content: unknown[]): string => JSON.stringify({ type: 'assistant', uuid, timestamp: at, message: { model: 'claude-opus-5', role: 'assistant', content, usage } })
    if ('say' in s) lines.push(assistant([{ type: 'text', text: s.say }]))
    else if ('think' in s) lines.push(assistant([{ type: 'thinking', thinking: s.think }]))
    else if ('todos' in s) lines.push(assistant([{ type: 'tool_use', id: `t${i}`, name: 'TodoWrite', input: { todos: s.todos.map(([content, status]) => ({ content, status })) } }]))
    else {
      lines.push(assistant([{ type: 'tool_use', id: `t${i}`, name: s.tool, input: s.input }]))
      const patch = s.diff ? [{ lines: [...Array(s.diff[0]).fill('+x'), ...Array(s.diff[1]).fill('-y')] }] : undefined
      lines.push(
        JSON.stringify({
          type: 'user',
          uuid: `r${i}`,
          timestamp: at,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, is_error: Boolean(s.fail), content: s.fail ?? 'ok' }] },
          toolUseResult: patch ? { structuredPatch: patch } : {}
        })
      )
    }
  })
  return lines
}

let settings: Settings = { weeklyTokenBudget: 50_000_000 }
let hiddenIds: string[] = []
let hiddenProjectPaths: string[] = []
type MockSignIn = Awaited<ReturnType<Window['agentShip']['signInState']>>
let mockSignIn: MockSignIn = { needed: location.search.includes('signedout'), login: { phase: 'idle', url: null, wantsCode: false, error: '' } }
const signInSubs = new Set<(s: MockSignIn) => void>()
const setMockSignIn = (p: Partial<MockSignIn>): void => {
  mockSignIn = { ...mockSignIn, ...p }
  signInSubs.forEach((f) => f(mockSignIn))
}

export function installDevMock(): void {
  const listeners: ((e: AgentEvent) => void)[] = []

  const emit = (partial: Partial<AgentEvent>): void => {
    const event: AgentEvent = {
      sessionId: 's-nova',
      agentId: '',
      agentName: 'nova',
      role: 'Frontend engineer',
      task: 'Restyle the dashboard',
      project: 'frontend-app',
      projectPath: 'C:/dev/frontend-app',
      hookEvent: 'PreToolUse',
      toolName: 'Edit',
      toolTarget: '',
      status: '',
      subagentDoneId: '',
      timestamp: Date.now(),
      ...partial
    }
    for (const l of listeners) l(event)
  }

  // In-memory stand-in for <repo>/.agentship/flows, validated by the same
  // schema the real store uses.
  const flowStore = new Map<string, { blueprint: Blueprint; hash: string }>()
  const flowKey = (projectId: string, slug: string): string => `${projectId}/${slug}`
  let hashCounter = 0

  // Runs: seeded history plus a live one that progresses on a timer.
  const runLog = new Map<string, RunEvent[]>()
  const runListeners: ((e: RunEvent) => void)[] = []
  const gateResolvers = new Map<string, (approve: boolean) => void>()
  const pushRun = (e: RunEvent): void => {
    runLog.set(e.runId, [...(runLog.get(e.runId) ?? []), e])
    for (const l of runListeners) l(e)
  }
  let runSeq = 0
  const newRunId = (): string => `00000000-0000-4000-8000-${String(++runSeq).padStart(12, '0')}`

  // A landing that walks its steps. The first one of a branch named "regression" stops in a conflict, so that can be seen.
  let conflicted = false
  const simulateLand = (project: Project, bp: Blueprint, branch: string): string => {
    const runId = newRunId()
    pushRun({ type: 'run.started', at: Date.now(), runId, projectId: project.id, projectName: project.name, projectPath: project.path, flowSlug: LAND_FLOW, blueprint: bp, inputs: { branch }, ceilingUsd: usdCeiling(bp) ?? 0 })
    const ids = bp.nodes.filter((n) => n.kind !== 'trigger').map((n) => n.id)
    let i = 0
    const step = (): void => {
      const id = ids[i]
      if (!id) {
        pushRun({ type: 'run.finished', at: Date.now(), runId, status: 'passed', reason: 'Finished every step.', branch })
        return
      }
      const n = bp.nodes.find((x) => x.id === id)!
      pushRun({ type: 'node.started', at: Date.now(), runId, nodeId: id, attempt: 1, cwd: '/w' })
      setTimeout(() => {
        if (n.kind === 'merge' && branch.includes('regression') && !conflicted) {
          conflicted = true
          const reason = `${branch} still conflicts with main in src/App.tsx. What was settled is kept.`
          pushRun({ type: 'node.finished', at: Date.now(), runId, nodeId: id, attempt: 1, status: 'failed', costUsd: 0.6, tokens: 90_000, summary: reason })
          pushRun({ type: 'run.finished', at: Date.now(), runId, status: 'failed', reason, branch })
          return
        }
        if (n.kind === 'gate') pushRun({ type: 'gate.result', at: Date.now(), runId, nodeId: id, attempt: 1, pass: true, by: 'command', detail: 'exit 0\n24 passed' })
        else pushRun({ type: 'node.finished', at: Date.now(), runId, nodeId: id, attempt: 1, status: 'passed', costUsd: 0, tokens: 0, summary: n.kind === 'merge' ? `Merged ${branch} into a scratch copy of main with no conflicts.` : 'main is now at 4f2a9c1.' })
        i++
        step()
      }, 1800)
    }
    step()
    return runId
  }

  const simulateRun = (project: Project, slug: string, bp: Blueprint, inputs: Record<string, string>, hold = false): string => {
    const runId = newRunId()
    const t0 = Date.now()
    pushRun({ type: 'run.started', at: t0, runId, projectId: project.id, projectName: project.name, projectPath: project.path, flowSlug: slug, blueprint: bp, inputs, ceilingUsd: usdCeiling(bp) ?? 0 })
    const steps = bp.nodes.filter((n) => n.kind === 'agent' || n.kind === 'gate')
    let i = 0
    const tick = (): void => {
      const n = steps[i]
      if (!n) {
        pushRun({ type: 'run.finished', at: Date.now(), runId, status: 'passed', reason: 'Finished every step.', branch: 'agentship/sim-build' })
        return
      }
      pushRun({ type: 'node.started', at: Date.now(), runId, nodeId: n.id, attempt: 1, cwd: '/w', branch: n.kind === 'agent' && n.config.worktree ? 'agentship/sim-build' : undefined, sessionId: `sim-${runId}-${n.id}` })
      setTimeout(() => {
        if (n.kind === 'gate') {
          if (hold && n.config.check !== 'command') return
          pushRun({ type: 'gate.result', at: Date.now(), runId, nodeId: n.id, attempt: 1, pass: true, by: 'command', detail: 'exit 0\n12 tests passed' })
        } else {
          pushRun({ type: 'node.finished', at: Date.now(), runId, nodeId: n.id, attempt: 1, status: 'passed', costUsd: 0.21, tokens: 41_000, summary: `${n.label} finished.`, branch: n.config.worktree ? 'agentship/sim-build' : undefined })
        }
        i++
        tick()
      }, 2500)
    }
    tick()
    return runId
  }

  const prs: { projectId: string; branch: string; url: string; number: number; at: number }[] = []

  // Live: nova takes a step every few seconds, unless it is paused before a tool call.
  const t0 = Date.now() - 20_000
  let novaStep = 4
  // Its own copy: a refused step is taken out, as it never ran.
  const nova = [...NOVA_SCRIPT]
  const control = new Map<string, SessionControlState>()
  const controlListeners: ((s: SessionControlState[]) => void)[] = []
  const pushControl = (): void => {
    const list = [...control.values()].map((s) => ({ ...s, queued: [...s.queued], pending: [...s.pending] }))
    for (const l of controlListeners) l(list)
  }
  const ctl = (id: string): SessionControlState => {
    let s = control.get(id)
    if (!s) control.set(id, (s = { sessionId: id, paused: false, queued: [], stopping: false, pending: [] }))
    return s
  }
  const tidy = (id: string): void => {
    const s = control.get(id)
    if (s && !s.paused && !s.queued.length && !s.stopping && !s.pending.length) control.delete(id)
  }
  setInterval(() => {
    // Other sessions "take" a step too, which is when their notes are delivered.
    for (const [id, s] of control) if (id !== 's-nova' && s.queued.length) (s.queued = [], tidy(id), pushControl())
    if (novaStep >= nova.length) return
    const s = control.get('s-nova')
    const next = nova[novaStep]
    if (s?.stopping) {
      s.stopping = false
      novaStep = nova.length
      tidy('s-nova')
      pushControl()
      return
    }
    if (s?.paused && 'tool' in next) {
      if (!s.pending.length) {
        s.pending = [{ tool: next.tool, target: String(next.input.file_path ?? next.input.command ?? ''), since: Date.now() }]
        pushControl()
      }
      return
    }
    if (s?.queued.length) {
      s.queued = []
      tidy('s-nova')
      pushControl()
    }
    novaStep++
    emit({ sessionId: 's-nova', agentName: 'nova', toolName: 'tool' in next ? next.tool : '', toolTarget: 'tool' in next ? String(next.input.file_path ?? next.input.command ?? '') : '', hookEvent: 'PostToolUse' })
  }, 3500)

  const api: AgentShipApi = {
    readMind: async (sessionId) => {
      if (sessionId === 's-nova') return parseMind(transcriptOf('Restyle the dashboard cards to match the new design system, with tests.', nova, novaStep, t0), sessionId)
      const s = sessions.find((x) => x.sessionId === sessionId)
      if (s) return parseMind(transcriptOf(s.lastPrompt, shortScript(s.lastPrompt), 6, s.updatedAt - 60_000), sessionId)
      if (sessionId.startsWith('sim-')) {
        const v = parseMind(transcriptOf('Build the change and run the tests.', shortScript('the change'), 4, Date.now() - 30_000), sessionId)
        // ?codex shows the engine's steps as Codex's: watched and stopped, not steered.
        return new URLSearchParams(location.search).has('codex') ? { ...v, agent: 'codex' as const } : v
      }
      return parseMind([], sessionId)
    },
    controlState: async () => [...control.values()],
    controlSession: async (id, action) => {
      const s = ctl(id)
      switch (action.kind) {
        case 'note':
          s.queued.push(action.text)
          break
        case 'pause':
          s.paused = true
          break
        case 'resume':
          s.paused = false
          s.pending = []
          if (action.note) s.queued.push(action.note)
          break
        case 'allow':
        case 'deny':
          if (!s.pending.length) return false
          s.pending = []
          // Allowed, it runs; refused, it never happens. Either way the next step comes up.
          if (id === 's-nova') {
            if (action.kind === 'allow') novaStep++
            else nova.splice(novaStep, 1)
          }
          break
        case 'stop':
          s.paused = false
          s.pending = []
          s.stopping = true
          break
      }
      tidy(id)
      pushControl()
      return true
    },
    onControlState: (cb) => {
      controlListeners.push(cb)
      return () => controlListeners.splice(controlListeners.indexOf(cb), 1)
    },
    onAgentEvent: (cb) => {
      listeners.push(cb)
      return () => listeners.splice(listeners.indexOf(cb), 1)
    },
    listProjects: async () => projects,
    addProject: async () => projects,
    listHiddenProjects: async () => hiddenProjectPaths,
    hideProjectPath: async (p) => {
      hiddenProjectPaths = [...new Set([...hiddenProjectPaths, p])]
      return hiddenProjectPaths
    },
    removeProject: async (id) => {
      const gone = projects.find((p) => p.id === id)
      if (gone) {
        hiddenProjectPaths = [...new Set([...hiddenProjectPaths, gone.path])]
        projects.splice(projects.indexOf(gone), 1)
      }
      return [...projects]
    },
    forgetProject: async (id, p) => {
      const gone = projects.find((x) => x.id === id)
      if (gone) projects.splice(projects.indexOf(gone), 1)
      hiddenProjectPaths = [...new Set([...hiddenProjectPaths, p])]
      mockRuns.delete(id)
      return { runs: 0, copies: 0 }
    },
    getSettings: async () => settings,
    setSettings: async (patch) => (settings = { ...settings, ...patch }),
    listSessions: async () => sessions,
    listRunning: async () => [
      {
        pid: 1234,
        cwd: 'C:/dev/frontend-app',
        kind: 'interactive',
        sessionId: 's-nova',
        name: 'nova',
        startedAt: now - 600_000
      }
    ],
    getHidden: async () => hiddenIds,
    setHidden: async (ids) => (hiddenIds = ids),
    openSession: async () => ({ ok: true }),
    stopAgent: async () => ({ ok: true }),
    weeklyUsage: async () => ({ weeklyTokens: 31_400_000, since: now - 7 * 864e5 }),
    gitState: async (cwd) =>
      gitStates[cwd] ?? {
        isRepo: false,
        branch: '',
        head: '',
        baseBranch: '',
        ahead: 0,
        dirtyFiles: 0,
        hasUnmergedWork: false
      },
    unmergedBranches: async (cwd) => {
      const ago = (h: number): number => now - h * 3_600_000
      if (cwd === 'C:/dev/frontend-app') {
        return [
          { branch: 'agentship/a1b2c3d4-build', ahead: 3, lastCommitAt: ago(2), subject: 'agentship: Builder (Plan → build → test → review)' },
          { branch: 'feat/dashboard-redesign', ahead: 3, lastCommitAt: ago(30), subject: 'Restyle dashboard cards' }
        ]
      }
      if (cwd === 'C:/dev/api-server') {
        return [
          { branch: 'feat/auth-middleware', ahead: 5, lastCommitAt: ago(5), subject: 'Add refresh-token rotation' },
          { branch: 'test/regression-suite', ahead: 1, lastCommitAt: ago(24 * 20), subject: 'Login regression tests' }
        ]
      }
      return []
    },
    branchSummary: async () => ({ files: 7, added: 212, removed: 34 }),
    workPlan: async (_projectId, cwd) => ({
      ok: true,
      checkout: cwd,
      currentBranch: 'main',
      baseBranch: 'main',
      files: 11,
      mode: 'on-base',
      testCommand: 'npm test',
      testSource: 'package.json "test" script'
    }),
    landWork: async (projectId, _cwd, _sessionId, base, testCommand, resolveConflicts) => {
      const project = projects.find((x) => x.id === projectId)!
      return { ok: true, runId: simulateLand(project, buildLandBlueprint({ branch: 'agentship/work-demo', base, testCommand, resolveConflicts }), 'agentship/work-demo') }
    },
    landPlan: async () => ({
      ok: true,
      baseBranch: 'main',
      testCommand: 'npm test',
      testSource: 'package.json "test" script',
      baseCheckedOutAt: 'C:/dev/frontend-app',
      baseHasUncommittedChanges: false
    }),
    landBranch: async (projectId, branch, base, testCommand, resolveConflicts) => {
      const project = projects.find((x) => x.id === projectId)!
      return { ok: true, runId: simulateLand(project, buildLandBlueprint({ branch, base, testCommand, resolveConflicts }), branch) }
    },
    prReady: async () => ({ ok: true, remote: 'git@github.com:acme/frontend-app.git' }),
    openPr: async (projectId, branch) => {
      const pr = { projectId, branch, url: `https://github.com/acme/frontend-app/pull/${41 + prs.length}`, number: 41 + prs.length, at: Date.now() }
      prs.push(pr)
      return { ok: true, url: pr.url, number: pr.number, existed: false }
    },
    listPrs: async () => [...prs],
    checkPlan: async (projectId) => (mockPlans[projectId] ? { exists: true, file: 'planning/PLAN.md' } : { exists: false, file: null }),
    projectState: async (projectId) => ({ inRepo: true, hasCommit: true, empty: !mockPlans[projectId] && projectId === 'p3', plan: mockPlans[projectId] ? 'planning/PLAN.md' : null }),
    ...mockStudio,
    launchLook: async (projectId) => ({ web: projectId !== 'p3', title: 'Vite + React', description: '', picture: false, icon: true, readme: projectId === 'p1', remote: projectId === 'p1', link: '', keys: [] }),
    readPlan: async (projectId) => (mockPlans[projectId] ? { file: 'planning/PLAN.md', text: mockPlans[projectId] } : null),
    writePlan: async (projectId, text) => {
      mockPlans[projectId] = text
      return { ok: true }
    },
    inferPlanNeeds: async (_projectId, text, again) => {
      await new Promise((r) => setTimeout(r, 700))
      const tasks = parsePlan(text)
      if (!again) return { needs: sequentialNeeds(tasks), areas: {}, inferred: true, costUsd: 0.002 }
      return { needs: Object.fromEntries(tasks.map((t, i) => [t.id, i ? [tasks[0].id] : []])), areas: Object.fromEntries(tasks.map((t, i) => [t.id, [i ? `part ${i % 3}` : 'all']])), inferred: true, costUsd: 0.004 }
    },
    // `?limit` in the preview's address shows the app waiting out a usage limit, an hour and a half to go.
    usageWait: async () => mockUsageWait,
    setWindowTheme: async () => undefined,
    windowAct: async () => undefined,
    onSay: () => () => undefined,
    setAppMuted: async () => undefined,
    onAppAudible: () => () => undefined,
    // Voice: in the browser preview the model comes straight from Hugging Face (the app reads it from disk).
    voiceStatus: async (live: boolean) => (localStorage.getItem('mock.voice') ? { state: 'ready' as const } : { state: 'missing' as const, mb: live ? 112 : 80 }),
    downloadVoice: async () => {
      localStorage.setItem('mock.voice', '1')
      return { ok: true as const }
    },
    cancelVoice: async () => undefined,
    voiceFile: async (name: string) => {
      const [model, ...file] = name.split('/')
      const repo = model === 'moonshine-tiny' ? 'moonshine-tiny-ONNX' : model
      // A local copy (a dev server path in `mock.voiceBase`) lets voice be tried without the app.
      const base = localStorage.getItem('mock.voiceBase')
      const r = await fetch(base ? `${base}${name}` : `https://huggingface.co/onnx-community/${repo}/resolve/main/${file.join('/')}`)
      return r.ok ? new Uint8Array(await r.arrayBuffer()) : null
    },
    removeVoice: async () => localStorage.removeItem('mock.voice'),
    onVoiceProgress: () => () => undefined,
    planUsage: async () => ({ fiveHour: { used: mockUsageWait ? 1 : 0.42, resetsAt: Date.now() + 2.2 * 3_600_000, status: mockUsageWait ? 'rejected' : 'allowed' }, sevenDay: { used: 0.33, resetsAt: Date.now() + 3.4 * 86_400_000, status: 'allowed' }, at: Date.now() - 4 * 60_000 }),
    onPlanUsage: () => () => undefined,
    onUsageWait: (cb) => {
      mockUsageListeners.add(cb)
      return () => mockUsageListeners.delete(cb)
    },
    listPlanRuns: async () => [...mockRuns.values()],
    onPlanState: (cb) => {
      mockPlanListeners.add(cb)
      return () => mockPlanListeners.delete(cb)
    },
    startPlanRun: async (a) => {
      const tasks = parsePlan(mockPlans[a.projectId] ?? '')
      const state = initialRun(tasks, { projectId: a.projectId, planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', parallel: 3, limitUsd: a.limitUsd, quality: a.quality, ...(({ afterBuild, checkGoals }) => ({ afterBuild, checkGoals }))(modeSettings(a.mode ?? 'guided')), mode: a.mode }, Date.now())
      mockRuns.set(a.projectId, state)
      simulatePlan(a.projectId)
      return { ok: true, state }
    },
    reviewFixes: async (projectId, picks) => {
      const r = mockRuns.get(projectId)
      if (!r || r.qa?.status !== 'review') return { ok: false, error: 'There are no suggested fixes waiting.' }
      const chosen = pickFixes(r.qa.suggested, picks)
      if (!chosen.length) {
        emitPlan({ ...r, status: 'finished', qa: { ...r.qa, status: 'done', suggested: undefined, verdict: 'ship' } })
        return { ok: true }
      }
      let text = mockPlans[projectId] ?? ''
      let prev: string | null = null
      for (const f of chosen) {
        const added = addTask(text, f.title, f.doneWhen, prev ? [prev] : [], { detail: f.detail, kind: f.kind, size: f.size, polishRound: r.qa.round })
        text = added.text
        prev = added.id
      }
      mockPlans[projectId] = text
      const next = syncPlan({ ...r, status: 'running', qa: { ...r.qa, status: 'done', suggested: undefined, verdict: 'polish' } }, parsePlan(text))
      emitPlan(next)
      simulatePlan(projectId)
      return { ok: true }
    },
    checkGoalsNow: async (projectId) => {
      const r = mockRuns.get(projectId)
      if (!r) return { ok: false, error: 'This project has no plan run.' }
      if (r.status === 'running' || r.status === 'blocked') return { ok: false, error: 'The plan is still building: its goals are checked as it goes, or at the end.' }
      const goals = goalsOf(mockDocs[projectId]?.overview ?? '', '').filter((g) => !g.dropped)
      emitPlan({ ...r, goalLook: { goal: goals[0]?.id ?? 'M1', runId: 'mock-check', also: goals.slice(1).map((g) => g.id), manual: true } })
      setTimeout(() => {
        const now = mockRuns.get(projectId)!
        const checks = Object.fromEntries(goals.map((g, i) => [g.id, i === 1 ? { verdict: 'fail' as const, saw: 'At 375px a card with two lines of text spills onto the next row.' } : { verdict: 'pass' as const, saw: `Checked: ${g.text.toLowerCase()}` }]))
        const qa = recordChecks(now.qa ?? { round: 0, maxRounds: 0, status: 'idle', spentUsd: 0, tokens: 0 }, checks, now.tasks.filter((t) => t.status === 'landed').map((t) => t.key))
        emitPlan({ ...now, goalLook: undefined, qa: { ...qa, spentUsd: qa.spentUsd + 0.9 } })
      }, 1500)
      return { ok: true }
    },
    approveLanding: async (projectId, key) => {
      const r = mockRuns.get(projectId)
      if (!r) return false
      emitPlan({ ...r, tasks: r.tasks.map((t) => (t.key === key ? { ...t, landOk: true, waitsForYou: false, reason: undefined } : t)) })
      simulatePlan(projectId)
      return true
    },
    stopPlanRun: async (projectId) => {
      const r = mockRuns.get(projectId)
      if (r) emitPlan({ ...r, status: 'stopped' })
    },
    resumePlanRun: async (projectId, limitUsd) => {
      const r = mockRuns.get(projectId)
      if (r) emitPlan({ ...r, status: 'running', needsMoney: false, limitUsd: limitUsd && limitUsd > r.limitUsd ? limitUsd : r.limitUsd })
      simulatePlan(projectId)
    },
    setPlanLimit: async (projectId, limitUsd) => {
      const r = mockRuns.get(projectId)
      if (!r) return { ok: false, error: 'This project has no plan run.' }
      if (limitUsd < spentOf(r)) return { ok: false, error: `$${spentOf(r).toFixed(2)} is already spent, so the limit cannot be lower than that.` }
      const carryOn = r.status === 'budget'
      emitPlan({ ...r, limitUsd, ...(carryOn ? { status: 'running' as const, needsMoney: false } : {}) })
      if (carryOn) simulatePlan(projectId)
      return { ok: true }
    },
    setRunLimit: async (runId, limitUsd) => {
      pushRun({ type: 'run.limit', at: Date.now(), runId, ceilingUsd: limitUsd })
      return { ok: true, runId }
    },
    retryPlanTask: async (projectId, key) => {
      const r = mockRuns.get(projectId)
      if (r) emitPlan(retryTask(r, parsePlan(mockPlans[projectId] ?? ''), key))
      simulatePlan(projectId)
    },
    addTaskToPlan: async (projectId, task) => {
      if (mockSignIn.needed) return { ok: false as const, error: 'The planner could not place it: Your Claude sign-in has expired. Sign in again, then try once more.' }
      for (const line of ['Reading PLAN.md', 'Reading OVERVIEW.md', 'Looking through the project', 'Writing PLAN.md']) {
        for (const cb of mockPlanAddListeners) cb({ projectId, line })
        await new Promise((r) => setTimeout(r, 700))
      }
      const text = mockPlans[projectId]
      if (!text) return { ok: false, error: 'This project has no plan yet.' }
      const last = parsePlan(text).at(-1)
      const title = task.split(/[.!?\n]/)[0].slice(0, 60)
      const added = addTask(text, title, 'It works as described, with a test.', last ? [last.id] : [])
      mockPlans[projectId] = added.text
      return { ok: true, action: 'added', id: added.id, title, summary: `Added after task ${last?.id ?? '1'}, which it builds on.`, costUsd: 0.21 }
    },
    readPlanDocs: async (projectId) => mockDocs[projectId] ?? { overview: '', direction: '' },
    dropGoal: async (projectId, goal) => {
      const docs = mockDocs[projectId]
      if (!docs || !mockPlans[projectId]) return { ok: false, error: 'This project has no plan.' }
      const started = new Set((mockRuns.get(projectId)?.tasks ?? []).filter((t) => ['running', 'landing', 'landed'].includes(t.status)).map((t) => t.id))
      const r = dropGoal({ ...docs, plan: mockPlans[projectId] }, goal, started)
      mockDocs[projectId] = { overview: r.overview, direction: r.direction }
      mockPlans[projectId] = r.plan
      return { ok: true, removed: r.removed }
    },
    settleGuess: async (projectId, key, index, choice) => {
      const r = mockRuns.get(projectId)
      const docs = mockDocs[projectId]
      const task = r?.tasks.find((t) => t.key === key)
      const guess = task?.guesses?.[index]
      if (!r || !docs || !task || !guess || guess.answer) return { ok: false, error: 'That guess is gone.' }
      const keep = choice.toLowerCase() === guess.chosen.toLowerCase()
      const settled = settleGuess(docs.overview, guess, choice)
      mockDocs[projectId] = { ...docs, overview: settled.text }
      let added: string | undefined
      if (!keep) {
        const own = parsePlan(mockPlans[projectId]).find((t) => t.key === key)
        const slot = own ? goalOf(own) : 'other'
        const a = addTask(mockPlans[projectId], `${guess.decision}: ${choice}`, 'As the person chose, and a test shows it.', [], { kind: 'polish', size: 'S', covers: slot === 'foundation' || slot === 'other' ? [] : [slot], restsOn: [settled.id] })
        mockPlans[projectId] = a.text
        added = a.id
      }
      emitPlan({ ...r, tasks: r.tasks.map((t) => (t.key === key ? { ...t, guesses: t.guesses!.map((g, i) => (i === index ? { ...g, answer: keep ? 'kept' : 'changed', knob: settled.id, ...(keep ? {} : { choice }) } : g)) } : t)) })
      return { ok: true, knob: settled.id, ...(added ? { added } : {}) }
    },
    judgeGoal: async (projectId, goal, keep, words) => {
      const docs = mockDocs[projectId]
      if (!docs || !mockPlans[projectId]) return { ok: false, error: 'This project has no plan.' }
      if (keep) {
        mockDocs[projectId] = goal.startsWith('D') ? { ...docs, direction: markKept(docs.direction, goal) } : { ...docs, overview: markKept(docs.overview, goal) }
        return { ok: true }
      }
      const said = (words ?? '').trim()
      if (!said) return { ok: false, error: 'Say what should change.' }
      const added = addTask(mockPlans[projectId], said.slice(0, 80), `The person looks at it and it is what they asked for: ${said}`, [], {
        inApp: said,
        kind: 'polish',
        size: 'S',
        covers: [goal]
      })
      mockPlans[projectId] = added.text
      return { ok: true, added: added.id }
    },
    addGoal: async (projectId, text) => {
      const docs = mockDocs[projectId]
      if (!docs || !mockPlans[projectId]) return { ok: false, error: 'This project has no plan yet.' }
      await new Promise((r) => setTimeout(r, 900))
      const goal = addMustHave(docs.overview, text)
      mockDocs[projectId] = { ...docs, overview: goal.text }
      const plan = mockPlans[projectId]
      const title = text.split(/[.!?\n]/)[0].slice(0, 60)
      const added = addTask(plan, title, 'It works as described, with a test.', [parsePlan(plan)[0]?.id ?? '1'].filter(Boolean))
      // The planner would write its Covers line; here it goes just above its Needs line.
      const t = parsePlan(added.text).find((x) => x.id === added.id)!
      const lines = added.text.split('\n')
      lines.splice(t.end - 1, 0, `      Covers: ${goal.id}`)
      mockPlans[projectId] = lines.join('\n')
      return { ok: true, goal: goal.id, id: added.id, title, summary: `Added task ${added.id} for ${goal.id}.`, costUsd: 0.21 }
    },
    keepKnob: async (projectId, knob) => {
      const docs = mockDocs[projectId]
      const k = docs ? parseKnobs(docs.overview).find((x) => x.id === knob) : undefined
      if (!docs || !k) return { ok: false, error: 'That decision is not in the plan.' }
      mockDocs[projectId] = { ...docs, overview: setKnob(docs.overview, k.id, k.value, { settle: true }).text }
      return { ok: true }
    },
    flipKnob: async (projectId, knob, value) => {
      for (const line of ['Reading PLAN.md', 'Reading OVERVIEW.md', 'Rewriting the items that rest on it']) {
        for (const cb of mockPlanAddListeners) cb({ projectId, line })
        await new Promise((r) => setTimeout(r, 600))
      }
      const docs = mockDocs[projectId]
      if (!docs) return { ok: false, error: 'This project has no plan yet.' }
      const { text, changes } = setKnob(docs.overview, knob, value, { settle: true })
      if (!changes.length) return { ok: false, error: 'That is already the choice.' }
      mockDocs[projectId] = { ...docs, overview: text }
      const changed = blastRadius(parsePlan(mockPlans[projectId] ?? ''), changes.map((c) => c.id)).direct
      return { ok: true, changes, added: '', changed, summary: `${changes.map((c) => `${c.name} is now ${c.to}`).join(', ')}.`, costUsd: 0.18 }
    },
    // `?app=<address>` in the preview's address shows that running app in the live preview.
    startPreview: async () => {
      const url = new URLSearchParams(window.location.search).get('app')
      await new Promise((r) => setTimeout(r, 500))
      return url ? { ok: true, url, via: new URLSearchParams(window.location.search).get('via') ?? 'Vite' } : { ok: false, error: "Agent Ship doesn't know how to start this app yet.", fix: 'recipe' }
    },
    stopPreview: async () => undefined,
    workOutRecipe: async () => {
      await new Promise((r) => setTimeout(r, 1200))
      return { ok: false, error: 'Working it out needs the real app; the browser preview has no agent.' }
    },
    editRecipe: async () => ({ ok: false, error: 'Editing the recipe needs the real app.' }),
    previewShot: async () => null,
    onPreviewExit: () => () => undefined,
    onPreviewProgress: () => () => undefined,
    // In the sample, task 4 wrote the first lines of every file, task 6 the rest.
    xrayLines: async (_projectId, _file, lines) => Object.fromEntries(lines.map((l) => [l, l < 12 ? ['4'] : ['6']])),
    xrayFind: async (_projectId, probe) => (probe.text ? { src: 'templates/shop.html:12', how: 'search' as const } : null),
    updateState: async () => mockUpdate,
    checkForUpdate: async () => {
      putUpdate({ status: 'checking' })
      await new Promise((r) => setTimeout(r, 500))
      return putUpdate({ status: 'available', latest: '0.3.0', notes: '- Models: a crew and a line\n- Codex in Live\n- Updates from GitHub', url: 'https://github.com/Darwish98/Agent-ship/releases/tag/v0.3.0', checkedAt: Date.now() })
    },
    downloadUpdate: async () => {
      for (let p = 0; p <= 1.0001; p += 0.2) {
        putUpdate({ status: 'downloading', progress: p })
        await new Promise((r) => setTimeout(r, 300))
      }
      return putUpdate({ status: 'ready', progress: 1 })
    },
    installUpdate: async () => void putUpdate({ current: mockUpdate.latest ?? mockUpdate.current, status: 'up-to-date' }),
    setAutoUpdate: async (on) => putUpdate({ auto: on }),
    privacy: async () => ({ ...mockPrivacy }),
    setPrivacy: async (patch) => {
      Object.assign(mockPrivacy, patch)
      return { settings: { ...mockPrivacy } }
    },
    onUpdateState: (fn) => {
      updateListeners.add(fn)
      return () => updateListeners.delete(fn)
    },
    codexUsage: async () => ({ windows: [{ used: 0.05, resetsAt: Date.now() + 29 * 86_400_000, status: 'allowed', label: 'Month', minutes: 43_200 }], plan: 'free', at: Date.now() }),
    onCodexUsage: () => () => undefined,
    configRunning: {},
    savedConfig: async () => mockConfig,
    saveConfig: async (changes) => ({ saved: (mockConfig = { ...changes }), rejected: [] }),
    relaunch: async () => undefined,
    getModels: async () => mockModels,
    setModels: async (m) => (mockModels = m),
    modelStatus: async () => [
      { id: 'anthropic', state: mockSignIn.needed ? 'signed-out' : 'ready' },
      { id: 'openai', state: 'signed-out' },
      { id: 'google', state: 'coming' },
      { id: 'openrouter', state: 'coming' },
      { id: 'local', state: 'coming' }
    ],
    // `?current` in the preview's address: both agents up to date.
    modelNews: async () =>
      location.search.includes('current')
        ? [cliNews('anthropic', '2.1.358', '2.1.358'), cliNews('openai', '0.180.0', '0.180.0')]
        : [cliNews('anthropic', '2.1.310', '2.1.358', { opus: { id: 'claude-opus-5-5', version: '2.1.310' }, sonnet: { id: 'claude-sonnet-5-5', version: '2.1.310' } }), cliNews('openai', '0.172.0', '0.180.0')],
    openModelTerminal: async () => ({ ok: true }),
    // `?signedout` in the preview's address starts signed out; signing in "finishes" a few seconds later
    // (`?signincode` asks for a code first).
    signInState: async () => mockSignIn,
    checkSignIn: async () => (mockSignIn.needed ? 'out' : 'in'),
    startSignIn: async () => {
      setMockSignIn({ login: { phase: 'waiting', url: 'https://claude.ai/oauth/authorize?code=true', wantsCode: false, error: '' } })
      if (location.search.includes('signincode')) setTimeout(() => setMockSignIn({ login: { ...mockSignIn.login, wantsCode: true } }), 1500)
      else setTimeout(() => mockSignIn.login.phase === 'waiting' && setMockSignIn({ needed: false, login: { ...mockSignIn.login, phase: 'done' } }), 4000)
      return mockSignIn.login
    },
    sendSignInCode: async () => {
      setTimeout(() => setMockSignIn({ needed: false, login: { ...mockSignIn.login, phase: 'done' } }), 800)
      return true
    },
    cancelSignIn: async () => setMockSignIn({ login: { phase: 'idle', url: null, wantsCode: false, error: '' } }),
    openSignInPage: async () => undefined,
    onSignInState: (cb) => {
      signInSubs.add(cb)
      return () => signInSubs.delete(cb)
    },
    listModels: async (id) =>
      id === 'openai'
        ? [
            { id: 'gpt-6-luna', name: 'GPT-6-Luna', description: 'Codex default.', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
            { id: 'gpt-5.6-terra', name: 'GPT-5.6-Terra', description: 'Deeper reasoning.', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }
          ]
        : [],
    xrayFindMany: async (_projectId, probes) => probes.map((p, i) => (p.text ? { src: `templates/shop.html:${10 + i}`, how: 'search' as const } : null)),
    onPlanAddActivity: (cb) => {
      mockPlanAddListeners.add(cb)
      return () => mockPlanAddListeners.delete(cb)
    },
    startOverPlan: async (projectId) => {
      mockRuns.delete(projectId)
      if (mockPlans[projectId]) mockPlans[projectId] = untickAll(mockPlans[projectId])
      return Boolean(mockPlans[projectId])
    },
    createGithubRepo: async () => ({ ok: true, url: 'https://github.com/demo/repo' }),
    savePlan: async () => ({ ok: true }),
    generatePlan: async (projectId, idea) => {
      const project = projects.find((x) => x.id === projectId)!
      return { ok: true, runId: simulateRun(project, PLAN_FLOW, buildPlanBlueprint(), { idea }) }
    },
    // A scripted interview, so the dialog can be seen without a model. The real
    // engine (src/main/plan/interview.ts) is covered by its own tests.
    interviewStart: async (projectId, idea) => mockInterview.start(projectId, idea),
    onInterviewActivity: (cb) => {
      mockActivityListeners.add(cb)
      return () => mockActivityListeners.delete(cb)
    },
    interviewAnswer: async (_id, text) => mockInterview.answer(text),
    interviewFinish: async () => mockInterview.finish(),
    interviewSettle: async (_id, changes) => mockInterview.settle(changes),
    interviewEdit: async (_id, key, text) => mockInterview.edit(key, text),
    interviewCancel: async () => mockInterview.state,
    interviewPreview: async () => compilePackage(mockInterview.state!.sections, mockInterview.state!.assumptions, 'Demo', mockInterview.state!.choices, mockInterview.state!.settled),
    interviewWrite: async () => ({ ok: true, files: ['planning/PLAN.md'] }),
    addProjectPath: async () => projects,
    listFlows: async (projectId) =>
      [...flowStore]
        .filter(([k]) => k.startsWith(`${projectId}/`))
        .map(([k, f]) => ({
          slug: k.slice(projectId.length + 1),
          name: f.blueprint.name,
          description: f.blueprint.description,
          nodeCount: f.blueprint.nodes.length
        })),
    loadFlow: async (projectId, slug) => {
      const f = flowStore.get(flowKey(projectId, slug))
      return f ? { ok: true, blueprint: f.blueprint, hash: f.hash } : { ok: false, error: 'No such flow.' }
    },
    saveFlow: async (projectId, slug, blueprint, expected) => {
      const parsed = parseBlueprint(blueprint)
      if (!parsed.ok) return { ok: false, error: parsed.error }
      const cur = flowStore.get(flowKey(projectId, slug))
      if (expected !== undefined && (cur?.hash ?? null) !== expected) {
        return { ok: false, conflict: true, error: 'This flow changed on disk since you opened it.' }
      }
      const hash = `h${++hashCounter}`
      flowStore.set(flowKey(projectId, slug), { blueprint: parsed.blueprint, hash })
      return { ok: true, blueprint: parsed.blueprint, hash }
    },
    peekFlow: async (projectId, slug) => flowStore.get(flowKey(projectId, slug))?.hash ?? null,
    deleteFlow: async (projectId, slug) => {
      flowStore.delete(flowKey(projectId, slug))
      return { ok: true }
    },
    listRuns: async () => [...runLog].map(([runId, events]) => ({ runId, events })),
    commandExists: async (command) => ({ tool: command.trim().split(/\s+/)[0] ?? '', found: true }),
    startRun: async (projectId, slug, inputs) => {
      const f = flowStore.get(flowKey(projectId, slug))
      if (!f) return { ok: false, error: 'No such flow.' }
      const project = projects.find((x) => x.id === projectId)!
      return { ok: true, runId: simulateRun(project, slug, f.blueprint, inputs) }
    },
    cancelRun: async (runId) => {
      pushRun({ type: 'run.finished', at: Date.now(), runId, status: 'cancelled', reason: 'Stopped by you.' })
      return true
    },
    resumeRun: async () => ({ ok: false, error: 'Resuming needs the real app; the browser preview has no engine.' }),
    decideGate: async (runId, approve) => {
      gateResolvers.get(runId)?.(approve)
      return true
    },
    onRunEvent: (cb) => {
      runListeners.push(cb)
      return () => runListeners.splice(runListeners.indexOf(cb), 1)
    },
    logError: async (message) => {
      console.error('[renderer error]', message)
      return '(dev mock: no log file)'
    },
    spawnAgent: async () => ({ ok: true }),
    resumeSession: async () => ({ ok: true })
  }

  window.agentShip = api

  // Seed flows and history so the Board has something to show.
  for (const p of projects.slice(0, 2)) {
    for (const pattern of [PATTERNS[0], PATTERNS[2]]) {
      flowStore.set(flowKey(p.id, slugify(pattern.name)), { blueprint: fromPattern(pattern), hash: `h${++hashCounter}` })
    }
  }
  const pipeline = fromPattern(PATTERNS[2])
  const frontend = projects[0]
  const seed = (runId: string, ev: RunEvent[]): void => void runLog.set(runId, ev)
  {
    // 1. A passed run whose gate proved its branch: "verified".
    const id = newRunId()
    const t = Date.now() - 2 * 3_600_000
    seed(id, [
      { type: 'run.started', at: t, runId: id, projectId: frontend.id, projectName: frontend.name, projectPath: frontend.path, flowSlug: 'plan-build-test-review', blueprint: pipeline, inputs: { task: 'Add a dark-mode toggle' }, ceilingUsd: 5 },
      { type: 'node.started', at: t + 1, runId: id, nodeId: 'plan', attempt: 1, cwd: '/w', sessionId: 'seed-plan' },
      { type: 'node.finished', at: t + 2, runId: id, nodeId: 'plan', attempt: 1, status: 'passed', costUsd: 0.18, tokens: 38000, summary: '1. Add ThemeContext\n2. Toggle in header' },
      { type: 'node.started', at: t + 3, runId: id, nodeId: 'build', attempt: 1, cwd: '/w', branch: 'agentship/a1b2c3d4-build', sessionId: 'seed-build' },
      { type: 'node.finished', at: t + 4, runId: id, nodeId: 'build', attempt: 1, status: 'passed', costUsd: 0.62, tokens: 91000, summary: 'Added the toggle.', branch: 'agentship/a1b2c3d4-build' },
      { type: 'gate.result', at: t + 5, runId: id, nodeId: 'tests', attempt: 1, pass: true, by: 'command', detail: 'exit 0\n24 passed' },
      { type: 'node.started', at: t + 6, runId: id, nodeId: 'review', attempt: 1, cwd: '/w', sessionId: 'seed-review' },
      { type: 'node.finished', at: t + 7, runId: id, nodeId: 'review', attempt: 1, status: 'passed', costUsd: 0.12, tokens: 20000, summary: 'Looks good.' },
      { type: 'run.finished', at: t + 8, runId: id, status: 'passed', reason: 'Finished every step.', branch: 'agentship/a1b2c3d4-build' }
    ])
  }
  {
    // 2. A run that could not get its tests green: needs a person.
    const id = newRunId()
    const t = Date.now() - 50 * 60_000
    const api2 = projects[1]
    seed(id, [
      { type: 'run.started', at: t, runId: id, projectId: api2.id, projectName: api2.name, projectPath: api2.path, flowSlug: 'plan-build-test-review', blueprint: pipeline, inputs: { task: 'Rate-limit the login route' }, ceilingUsd: 5 },
      { type: 'node.finished', at: t + 2, runId: id, nodeId: 'plan', attempt: 1, status: 'passed', costUsd: 0.2, tokens: 30000, summary: 'plan' },
      { type: 'node.started', at: t + 3, runId: id, nodeId: 'build', attempt: 1, cwd: '/w', branch: 'agentship/9f8e7d6c-build', sessionId: 'seed-b2' },
      { type: 'node.finished', at: t + 4, runId: id, nodeId: 'build', attempt: 1, status: 'passed', costUsd: 0.9, tokens: 120000, summary: 'built', branch: 'agentship/9f8e7d6c-build' },
      { type: 'gate.result', at: t + 5, runId: id, nodeId: 'tests', attempt: 1, pass: false, by: 'command', detail: 'exit 1\nFAIL rate-limit.test.ts: expected 429, got 200' },
      { type: 'node.started', at: t + 6, runId: id, nodeId: 'build', attempt: 2, cwd: '/w', sessionId: 'seed-b2' },
      { type: 'node.finished', at: t + 7, runId: id, nodeId: 'build', attempt: 2, status: 'passed', costUsd: 0.4, tokens: 50000, summary: 'attempted a fix' },
      { type: 'gate.result', at: t + 8, runId: id, nodeId: 'tests', attempt: 2, pass: false, by: 'command', detail: 'exit 1\nFAIL rate-limit.test.ts: expected 429, got 200' },
      { type: 'run.finished', at: t + 9, runId: id, status: 'failed', reason: '"Tests pass" still failed after 2 tries, the most it may try.', branch: 'agentship/9f8e7d6c-build' }
    ])
  }
  // 3. One that is running right now, and keeps going while you watch.
  setTimeout(() => simulateRun(frontend, 'plan-build-test-review', fromPattern(PATTERNS[2]), { task: 'Add keyboard shortcuts' }), 800)

  // A trickle of live activity so the world doesn't look frozen.
  const script: Partial<AgentEvent>[] = [
    { sessionId: 's-nova', agentName: 'nova', toolName: 'Edit' },
    {
      sessionId: 's-atlas',
      agentName: 'atlas',
      role: 'Backend dev',
      projectPath: 'C:/dev/api-server',
      toolName: 'Bash'
    },
    {
      sessionId: 's-juno',
      agentName: 'juno',
      role: 'DevOps',
      projectPath: 'C:/dev/infra-tools',
      toolName: 'Read'
    },
    { sessionId: 's-nova', agentName: 'nova', hookEvent: 'UserPromptSubmit', toolName: '' }
  ]
  let i = 0
  setTimeout(() => script.forEach((s) => emit(s)), 400)
  setInterval(() => emit(script[i++ % script.length]), 5000)
}
