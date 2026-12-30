import { contextBridge, ipcRenderer } from 'electron'
import type { RunEvent } from '../shared/flows/runs'
import type { AssumptionChange, InterviewState, PackageFile } from '../shared/plan/interview'
import type { PlanRunState, StartPlanRun } from '../shared/plan/planRun'
import type { CodexUsage, PlanUsage, UsageWait } from '../shared/models/usageLimit'
import type { ControlAction, MindView, SessionControlState } from '../shared/live/mind'
import type { Blueprint } from '../shared/flows/schema'
import type { CliNews } from '../shared/models/cliNews'
import type { ModelSettings, ProviderId } from '../shared/models/providers'
import type { UpdateState } from '../shared/release'
import type { Overrides } from '../shared/configEdit'
import type { PrivacySettings } from '../shared/privacy'
import type { Kind, StudioAsk, StudioState } from '../shared/film/film'
import type { LaunchFacts } from '../shared/launch'

/** Signing in to Claude: whether the app needs it, and a sign-in under way (main/accounts/signin.ts). */
export interface SignInState {
  needed: boolean
  login: { phase: 'idle' | 'waiting' | 'done' | 'failed'; url: string | null; wantsCode: boolean; error: string }
}

export interface Project {
  id: string
  name: string
  path: string
}

export interface Settings {
  weeklyTokenBudget: number
}

export interface SessionSummary {
  sessionId: string
  cwd: string
  gitBranch: string
  title: string
  lastPrompt: string
  model: string
  entrypoint: string
  updatedAt: number
  contextTokens: number
  contextLimit: number
  billedTokens: number
  isSidechain: boolean
}

export interface UsageWindow {
  weeklyTokens: number
  since: number
}

export interface RunningAgent {
  pid: number
  cwd: string
  kind: string
  sessionId: string
  name: string
  startedAt: number
  status?: string
  state?: string
  waitingFor?: string
}

export interface GitState {
  isRepo: boolean
  branch: string
  head: string
  baseBranch: string
  ahead: number
  dirtyFiles: number
  hasUnmergedWork: boolean
}

export interface AgentEvent {
  sessionId: string
  agentId: string
  agentName: string
  role: string
  task: string
  project: string
  projectPath: string
  hookEvent: string
  toolName: string
  /** What the tool call acts on (a file, a command), summarised by the bridge. */
  toolTarget: string
  status: string
  subagentDoneId: string
  timestamp: number
}

export interface FlowSummary {
  slug: string
  name: string
  description: string
  nodeCount: number
  error?: string
}

export type FlowResult<T> = ({ ok: true } & T) | { ok: false; error: string; conflict?: boolean }

export interface BranchInfo {
  branch: string
  ahead: number
  lastCommitAt: number
  subject: string
}

export type LandPlan =
  | {
      ok: true
      baseBranch: string
      testCommand: string
      testSource: string
      baseCheckedOutAt: string | null
      baseHasUncommittedChanges: boolean
    }
  | { ok: false; error: string }

export type WorkPlan =
  | {
      ok: true
      checkout: string
      currentBranch: string
      baseBranch: string
      files: number
      /** on-base: the session works directly on the base branch. on-branch: on a feature branch. */
      mode: 'on-base' | 'on-branch'
      testCommand: string
      testSource: string
    }
  | { ok: false; error: string }

export type StartRunResult = { ok: true; runId: string } | { ok: false; error: string }

export interface SpawnResult {
  ok: boolean
  error?: string
}

const api = {
  onAgentEvent: (cb: (event: AgentEvent) => void): (() => void) => {
    const listener = (_e: unknown, event: AgentEvent): void => cb(event)
    ipcRenderer.on('agent-event', listener)
    return () => ipcRenderer.removeListener('agent-event', listener)
  },

  listProjects: (): Promise<Project[]> => ipcRenderer.invoke('shipyard:list'),
  addProject: (): Promise<Project[]> => ipcRenderer.invoke('shipyard:addProject'),
  /** Register a folder that is already a git repo (no dialog). */
  addProjectPath: (path: string): Promise<Project[]> => ipcRenderer.invoke('shipyard:addPath', path),
  /** Folders removed from the Board, so Claude-discovered ones do not come back. */
  listHiddenProjects: (): Promise<string[]> => ipcRenderer.invoke('shipyard:hiddenProjects'),
  /** Hides a folder that was only discovered from Claude sessions (never registered). */
  hideProjectPath: (path: string): Promise<string[]> => ipcRenderer.invoke('shipyard:hideProjectPath', path),
  removeProject: (id: string): Promise<Project[]> =>
    ipcRenderer.invoke('shipyard:removeProject', id),
  /** Removes the project and everything Agent Ship kept about it. Nothing in the folder itself changes. */
  forgetProject: (id: string, path: string): Promise<{ runs: number; copies: number }> => ipcRenderer.invoke('shipyard:forgetProject', { id, path }),

  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  setSettings: (patch: Partial<Settings>): Promise<Settings> =>
    ipcRenderer.invoke('settings:set', patch),

  listSessions: (): Promise<SessionSummary[]> => ipcRenderer.invoke('sessions:list'),
  listRunning: (): Promise<RunningAgent[]> => ipcRenderer.invoke('sessions:running'),
  weeklyUsage: (): Promise<UsageWindow> => ipcRenderer.invoke('usage:weekly'),

  getHidden: (): Promise<string[]> => ipcRenderer.invoke('sessions:hidden'),
  setHidden: (ids: string[]): Promise<string[]> => ipcRenderer.invoke('sessions:setHidden', ids),

  /** The Live tab: a session's latest steps, plan and files, read from its transcript. */
  readMind: (sessionId: string): Promise<MindView> => ipcRenderer.invoke('mind:read', sessionId),
  /** Notes, pauses and stops waiting for a session's next step. */
  controlState: (): Promise<SessionControlState[]> => ipcRenderer.invoke('control:state'),
  controlSession: (sessionId: string, action: ControlAction): Promise<boolean> => ipcRenderer.invoke('control:act', { sessionId, action }),
  onControlState: (cb: (state: SessionControlState[]) => void): (() => void) => {
    const listener = (_e: unknown, state: SessionControlState[]): void => cb(state)
    ipcRenderer.on('control-state', listener)
    return () => ipcRenderer.removeListener('control-state', listener)
  },

  openSession: (sessionId: string): Promise<SpawnResult> =>
    ipcRenderer.invoke('agent:open', sessionId),
  stopAgent: (pid: number): Promise<SpawnResult> => ipcRenderer.invoke('agent:stop', pid),

  gitState: (cwd: string): Promise<GitState> => ipcRenderer.invoke('git:state', cwd),
  unmergedBranches: (cwd: string): Promise<BranchInfo[]> =>
    ipcRenderer.invoke('git:unmergedBranches', cwd),

  listFlows: (projectId: string): Promise<FlowSummary[]> =>
    ipcRenderer.invoke('flows:list', projectId),
  loadFlow: (
    projectId: string,
    slug: string
  ): Promise<FlowResult<{ blueprint: Blueprint; hash: string }>> =>
    ipcRenderer.invoke('flows:load', { projectId, slug }),
  /** `expected`: hash last seen (string), null = must not exist, undefined = overwrite. */
  saveFlow: (
    projectId: string,
    slug: string,
    blueprint: Blueprint,
    expected?: string | null
  ): Promise<FlowResult<{ blueprint: Blueprint; hash: string }>> =>
    ipcRenderer.invoke('flows:save', { projectId, slug, blueprint, expected }),
  peekFlow: (projectId: string, slug: string): Promise<string | null> =>
    ipcRenderer.invoke('flows:peek', { projectId, slug }),

  listRuns: (): Promise<{ runId: string; events: RunEvent[] }[]> => ipcRenderer.invoke('runs:list'),
  startRun: (projectId: string, slug: string, inputs: Record<string, string>, limitUsd?: number): Promise<StartRunResult> =>
    ipcRenderer.invoke('runs:start', { projectId, slug, inputs, limitUsd }),
  /** Whether the first word of a command (`pytest`, `cargo`) is something this machine can run. */
  commandExists: (command: string): Promise<{ tool: string; found: boolean }> => ipcRenderer.invoke('tools:exists', command),
  landPlan: (projectId: string, branch: string): Promise<LandPlan> => ipcRenderer.invoke('land:plan', { projectId, branch }),
  workPlan: (projectId: string, cwd: string): Promise<WorkPlan> => ipcRenderer.invoke('land:workPlan', { projectId, cwd }),
  landWork: (
    projectId: string,
    cwd: string,
    sessionId: string,
    baseBranch: string,
    testCommand: string,
    resolveConflicts: boolean,
    message: string
  ): Promise<StartRunResult> =>
    ipcRenderer.invoke('runs:landWork', { projectId, cwd, sessionId, baseBranch, testCommand, resolveConflicts, message }),
  landBranch: (
    projectId: string,
    branch: string,
    baseBranch: string,
    testCommand: string,
    resolveConflicts: boolean
  ): Promise<StartRunResult> =>
    ipcRenderer.invoke('runs:land', { projectId, branch, baseBranch, testCommand, resolveConflicts }),
  /** The base branch and test command a flow's `base` / `test` inputs should start with, found in the project itself. */
  /** Whether a pull request can be opened for this project (an origin remote, gh installed and signed in). */
  prReady: (projectId: string): Promise<{ ok: true; remote: string } | { ok: false; reason: string }> => ipcRenderer.invoke('land:prReady', projectId),
  /** Push the branch and open a pull request into `base` (or return the one already open). */
  openPr: (projectId: string, branch: string, base: string, title: string, body: string): Promise<{ ok: true; url: string; number: number | null; existed: boolean } | { ok: false; error: string }> =>
    ipcRenderer.invoke('land:openPr', { projectId, branch, base, title, body }),
  /** Branches that have a pull request opened from Agent Ship. */
  listPrs: (): Promise<{ projectId: string; branch: string; url: string; number: number | null; at: number }[]> => ipcRenderer.invoke('prs:list'),
  /** Whether the project already has a plan file for Autopilot to read. */
  checkPlan: (projectId: string): Promise<{ exists: boolean; file: string | null }> => ipcRenderer.invoke('plan:check', projectId),
  /** Saves plan text a person pasted themselves. */
  savePlan: (projectId: string, content: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('plan:save', { projectId, content }),
  /** Expands an idea into a detailed plan and saves it, as a normal budgeted run. */
  generatePlan: (projectId: string, idea: string): Promise<StartRunResult> => ipcRenderer.invoke('runs:plan', { projectId, idea }),
  /** Whether a folder is a repository yet, whether it has anything in it, and its plan file. */
  projectState: (projectId: string): Promise<{ inRepo: boolean; hasCommit: boolean; empty: boolean; plan: string | null } | null> => ipcRenderer.invoke('project:state', projectId),
  /** The Launch screen: how the project looks to a stranger, read from its files. Runs nothing. */
  launchLook: (projectId: string): Promise<LaunchFacts | null> => ipcRenderer.invoke('launch:look', projectId),
  /** The demo video and the picture to share: an agent designs each, Agent Ship films or photographs it. `studioMake` uses some of the person's usage. */
  studioState: (kind: Kind, projectId: string): Promise<StudioState | null> => ipcRenderer.invoke('studio:state', kind, projectId),
  studioMake: (ask: StudioAsk): Promise<boolean> => ipcRenderer.invoke('studio:make', ask),
  studioStop: (kind: Kind, projectId: string): Promise<void> => ipcRenderer.invoke('studio:stop', kind, projectId),
  studioUndo: (kind: Kind, projectId: string): Promise<boolean> => ipcRenderer.invoke('studio:undo', kind, projectId),
  studioBytes: (kind: Kind, projectId: string): Promise<Uint8Array<ArrayBuffer> | null> => ipcRenderer.invoke('studio:bytes', kind, projectId),
  /** Asks where to save it. '' when the person changed their mind, else the file. */
  studioSave: (kind: Kind, projectId: string, name: string): Promise<string> => ipcRenderer.invoke('studio:save', kind, { projectId, name }),
  onStudioState: (cb: (s: StudioState) => void): (() => void) => {
    const listener = (_e: unknown, s: StudioState): void => cb(s)
    ipcRenderer.on('studio-state', listener)
    return () => ipcRenderer.removeListener('studio-state', listener)
  },
  readPlan: (projectId: string): Promise<{ file: string; text: string } | null> => ipcRenderer.invoke('plan:read', projectId),
  writePlan: (projectId: string, text: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('plan:write', { projectId, text }),
  /** One small, cheap call: which tasks depend on which, and the part of the app each changes. Falls back to file
   *  order. `again` asks about every task still to build, not only those that do not say. */
  inferPlanNeeds: (projectId: string, text: string, again = false): Promise<{ needs: Record<string, string[]>; areas: Record<string, string[]>; inferred: boolean; costUsd: number } | null> => ipcRenderer.invoke('plan:infer', { projectId, text, again }),
  listPlanRuns: (): Promise<PlanRunState[]> => ipcRenderer.invoke('planRun:list'),
  startPlanRun: (a: StartPlanRun): Promise<{ ok: true; state: PlanRunState } | { ok: false; error: string }> => ipcRenderer.invoke('planRun:start', a),
  /** Every goal checked now, in the running app: one look, for a run that is not building. */
  checkGoalsNow: (projectId: string): Promise<{ ok: true } | { ok: false; error: string }> => ipcRenderer.invoke('plan:checkGoalsNow', projectId),
  /** Hands-on: land a task that was built and reviewed. */
  approveLanding: (projectId: string, key: string): Promise<boolean> => ipcRenderer.invoke('planRun:approveLanding', { projectId, key }),
  reviewFixes: (projectId: string, picks: number[]): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('planRun:reviewFixes', { projectId, picks }),
  stopPlanRun: (projectId: string): Promise<void> => ipcRenderer.invoke('planRun:stop', projectId),
  resumePlanRun: (projectId: string, limitUsd?: number): Promise<void> => ipcRenderer.invoke('planRun:resume', projectId, limitUsd),
  /** What the whole plan may spend, changed at any time: building, stopped or out of money. */
  setPlanLimit: (projectId: string, limitUsd: number): Promise<{ ok: true } | { ok: false; error: string }> => ipcRenderer.invoke('planRun:setLimit', { projectId, limitUsd }),
  retryPlanTask: (projectId: string, key: string): Promise<void> => ipcRenderer.invoke('planRun:retry', { projectId, key }),
  /** Stops any run, drops its progress and unticks every task, so the plan builds again from task 1. */
  startOverPlan: (projectId: string): Promise<boolean> => ipcRenderer.invoke('planRun:startOver', projectId),
  /** A task from the board, placed into the plan by a planner: added after what it needs, or folded into a task that covers it. */
  addTaskToPlan: (projectId: string, task: string, shot?: string): Promise<{ ok: true; action: 'added' | 'extended'; id: string; title: string; summary: string; costUsd: number } | { ok: false; error: string }> =>
    ipcRenderer.invoke('plan:addTask', { projectId, task, shot }),
  /** The documents a plan rests on: OVERVIEW (its knobs and must-haves) and DIRECTION (its signature moments). */
  readPlanDocs: (projectId: string): Promise<{ overview: string; direction: string } | null> => ipcRenderer.invoke('plan:docs', projectId),
  /** Drops a goal: struck through in the plan documents, and its own tasks that have not started leave the plan. */
  dropGoal: (projectId: string, goal: string): Promise<{ ok: true; removed: string[] } | { ok: false; error: string }> => ipcRenderer.invoke('plan:dropGoal', { projectId, goal }),
  /** A built taste goal, looked at: kept as it is, or what should change (a fix task for that goal). */
  /** Settles a builder's guess: its own choice keeps it (free), another adds one small fix task for its goal. */
  settleGuess: (projectId: string, key: string, index: number, choice: string): Promise<{ ok: true; knob: string; added?: string } | { ok: false; error: string }> =>
    ipcRenderer.invoke('plan:settleGuess', { projectId, key, index, choice }),
  judgeGoal: (projectId: string, goal: string, keep: boolean, words?: string): Promise<{ ok: true; added?: string } | { ok: false; error: string }> =>
    ipcRenderer.invoke('plan:judgeGoal', { projectId, goal, keep, words }),
  /** Something new the person wants: the last must-have, with a task from a planner that delivers it. Uses one planner turn. */
  addGoal: (projectId: string, text: string): Promise<{ ok: true; goal: string; id: string; title: string; summary: string; costUsd: number } | { ok: false; error: string }> =>
    ipcRenderer.invoke('plan:addGoal', { projectId, text }),
  /** Sets a knob to another of its options; a planner makes the plan match. */
  /** Confirms a guessed decision as it is: marked as the person's, free, and the plan does not change. */
  keepKnob: (projectId: string, knob: string): Promise<{ ok: true } | { ok: false; error: string }> => ipcRenderer.invoke('plan:keepKnob', { projectId, knob }),
  flipKnob: (projectId: string, knob: string, value: string): Promise<{ ok: true; changes: { id: string; name: string; from: string; to: string }[]; added: string; changed: string[]; summary: string; costUsd: number } | { ok: false; error: string }> =>
    ipcRenderer.invoke('plan:flipKnob', { projectId, knob, value }),
  /** Runs the project's own app here, with X-ray, and says where it is served. */
  /** `via`: what the app is made with. `fix: 'recipe'`: how it is started is what needs changing. */
  startPreview: (projectId: string): Promise<{ ok: true; url: string; via: string; desktop?: boolean } | { ok: false; error: string; fix?: 'recipe' }> => ipcRenderer.invoke('preview:start', projectId),
  stopPreview: (projectId: string): Promise<void> => ipcRenderer.invoke('preview:stop', projectId),
  /** An agent reads the project and writes how to start its app. Uses some Claude usage: ask first. */
  workOutRecipe: (projectId: string, failure?: string): Promise<{ ok: true; recipe: { name: string; command: string }; costUsd: number } | { ok: false; error: string }> =>
    ipcRenderer.invoke('preview:workOut', { projectId, failure }),
  /** Opens the project's start-up recipe in the person's editor, writing it first when there is none. */
  editRecipe: (projectId: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> => ipcRenderer.invoke('preview:editRecipe', projectId),
  /** A picture of this part of the window, as a PNG data URL, or null. */
  previewShot: (rect: { x: number; y: number; width: number; height: number }): Promise<string | null> => ipcRenderer.invoke('preview:shot', rect),
  /** A running preview stopped by itself: the app crashed or its server died. */
  onPreviewExit: (cb: (a: { projectId: string; reason: string }) => void): (() => void) => {
    const listener = (_e: unknown, a: { projectId: string; reason: string }): void => cb(a)
    ipcRenderer.on('preview-exit', listener)
    return () => ipcRenderer.removeListener('preview-exit', listener)
  },
  /** What an app that is still starting says it is doing, line by line. */
  onPreviewProgress: (cb: (a: { projectId: string; line: string }) => void): (() => void) => {
    const listener = (_e: unknown, a: { projectId: string; line: string }): void => cb(a)
    ipcRenderer.on('preview-progress', listener)
    return () => ipcRenderer.removeListener('preview-progress', listener)
  },
  /** Which plan tasks wrote these lines of a file: null for a line no task wrote. */
  xrayLines: (projectId: string, file: string, lines: number[]): Promise<Record<number, string[] | null>> => ipcRenderer.invoke('xray:lines', { projectId, file, lines }),
  /** Where a part X-ray could not tag is written ("templates/shop.html:12"), worked out from what the page knows about it. */
  xrayFind: (projectId: string, probe: Record<string, unknown>): Promise<{ src: string; how: 'framework' | 'component' | 'search' } | null> => ipcRenderer.invoke('xray:find', { projectId, probe }),
  /** Updates: this version, the newest release, and getting it. */
  updateState: (): Promise<UpdateState | null> => ipcRenderer.invoke('updates:get'),
  checkForUpdate: (): Promise<UpdateState | null> => ipcRenderer.invoke('updates:check'),
  downloadUpdate: (): Promise<UpdateState | null> => ipcRenderer.invoke('updates:download'),
  installUpdate: (): Promise<void> => ipcRenderer.invoke('updates:install'),
  setAutoUpdate: (on: boolean): Promise<UpdateState | null> => ipcRenderer.invoke('updates:auto', on),
  /** Settings, Privacy: what Agent Ship sends beyond the chosen AI company, each one a switch. */
  privacy: (): Promise<PrivacySettings> => ipcRenderer.invoke('privacy:get'),
  setPrivacy: (patch: Partial<PrivacySettings>): Promise<{ settings: PrivacySettings; error?: string }> => ipcRenderer.invoke('privacy:set', patch),
  onUpdateState: (fn: (s: UpdateState) => void): (() => void) => {
    const h = (_e: unknown, s: UpdateState): void => fn(s)
    ipcRenderer.on('update-state', h)
    return () => ipcRenderer.removeListener('update-state', h)
  },
  /** Settings, Advanced: the changes to config/ this start applied (read once, before the window's code loads). */
  configRunning: ipcRenderer.sendSync('config:running') as Overrides,
  /** The changes saved now: what the next start applies. */
  savedConfig: (): Promise<Overrides> => ipcRenderer.invoke('config:saved'),
  saveConfig: (changes: Overrides): Promise<{ saved: Overrides; rejected: { path: string; why: string }[] }> => ipcRenderer.invoke('config:save', changes),
  /** Restarts Agent Ship (runs in progress are suspended first, and can be resumed). */
  relaunch: (): Promise<void> => ipcRenderer.invoke('app:relaunch'),
  /** Settings, Models: which company does each job. */
  getModels: (): Promise<ModelSettings> => ipcRenderer.invoke('models:get'),
  setModels: (settings: ModelSettings): Promise<ModelSettings> => ipcRenderer.invoke('models:set', settings),
  /** The models a company offers this account, its default first ([] where its CLI keeps no list). */
  listModels: (id: ProviderId): Promise<{ id: string; name: string; description: string; efforts: string[] }[]> => ipcRenderer.invoke('models:list', id),
  /** Whether each company's agent is installed and signed in. */
  modelStatus: (): Promise<{ id: ProviderId; state: 'ready' | 'signed-out' | 'missing' | 'unknown' | 'coming' }[]> => ipcRenderer.invoke('models:status'),
  /** Whether each company's agent is behind its newest version, and which models that keeps back. */
  modelNews: (): Promise<CliNews[]> => ipcRenderer.invoke('models:news'),
  /** Opens a terminal on that company's own sign-in, install or update, for the person to finish. */
  openModelTerminal: (id: ProviderId, what: 'signIn' | 'install' | 'update'): Promise<{ ok: true } | { ok: false; error: string }> => ipcRenderer.invoke('models:open', { id, what }),
  /** Signing in to Claude from the app: whether it is needed, and how a sign-in under way is going. */
  signInState: (): Promise<SignInState> => ipcRenderer.invoke('signin:state'),
  checkSignIn: (): Promise<'in' | 'out' | 'unknown'> => ipcRenderer.invoke('signin:check'),
  startSignIn: (): Promise<SignInState['login']> => ipcRenderer.invoke('signin:start'),
  sendSignInCode: (code: string): Promise<boolean> => ipcRenderer.invoke('signin:code', code),
  cancelSignIn: (): Promise<void> => ipcRenderer.invoke('signin:cancel'),
  openSignInPage: (): Promise<void> => ipcRenderer.invoke('signin:open'),
  onSignInState: (cb: (s: SignInState) => void): (() => void) => {
    const h = (_e: unknown, s: SignInState): void => cb(s)
    ipcRenderer.on('signin-state', h)
    return () => ipcRenderer.removeListener('signin-state', h)
  },
  xrayFindMany: (projectId: string, probes: Record<string, unknown>[]): Promise<({ src: string; how: 'framework' | 'component' | 'search' } | null)[]> =>
    ipcRenderer.invoke('xray:findMany', { projectId, probes }),
  onPlanAddActivity: (cb: (a: { projectId: string; line: string }) => void): (() => void) => {
    const listener = (_e: unknown, a: { projectId: string; line: string }): void => cb(a)
    ipcRenderer.on('plan-add-activity', listener)
    return () => ipcRenderer.removeListener('plan-add-activity', listener)
  },
  /** Whether every run is waiting for Claude's usage limit to reset, and until when. */
  usageWait: (): Promise<UsageWait | null> => ipcRenderer.invoke('usage:wait'),
  /** The Claude plan's live usage (5-hour and weekly windows), as last reported. */
  planUsage: (): Promise<PlanUsage | null> => ipcRenderer.invoke('usage:plan'),
  /** What is left of the Codex plan, as Codex last reported it (null before Codex has run). */
  codexUsage: (): Promise<CodexUsage | null> => ipcRenderer.invoke('usage:codex'),
  onCodexUsage: (cb: (u: CodexUsage | null) => void): (() => void) => {
    const h = (_e: unknown, u: CodexUsage | null): void => cb(u)
    ipcRenderer.on('codex-usage', h)
    return () => ipcRenderer.removeListener('codex-usage', h)
  },
  /** Mutes or unmutes the window: the only sound in it is your app, open in App. */
  /** The colours of the window's own buttons, over the title bar Agent Ship draws. */
  setWindowTheme: (theme: 'light' | 'dark'): Promise<void> => ipcRenderer.invoke('window:theme', theme),
  windowAct: (what: string): Promise<void> => ipcRenderer.invoke('window:act', what),
  /** Something the main process has to tell the person, shown in the app's own window. */
  onSay: (cb: (a: { title: string; body: string }) => void): (() => void) => {
    const h = (_e: unknown, a: { title: string; body: string }): void => cb(a)
    ipcRenderer.on('app-say', h)
    return () => ipcRenderer.removeListener('app-say', h)
  },
  setAppMuted: (muted: boolean): Promise<void> => ipcRenderer.invoke('app:mute', muted),
  onAppAudible: (cb: (audible: boolean) => void): (() => void) => {
    const h = (_e: unknown, audible: boolean): void => cb(audible)
    ipcRenderer.on('app-audible', h)
    return () => ipcRenderer.removeListener('app-audible', h)
  },
  voiceStatus: (locale: string): Promise<{ state: 'ready' } | { state: 'missing'; mb: number } | { state: 'downloading'; done: number }> => ipcRenderer.invoke('voice:status', locale),
  downloadVoice: (locale: string): Promise<{ ok: true } | { ok: false; error: string }> => ipcRenderer.invoke('voice:download', locale),
  cancelVoice: (): Promise<void> => ipcRenderer.invoke('voice:cancel'),
  voiceFile: (name: string): Promise<Uint8Array | null> => ipcRenderer.invoke('voice:file', name),
  removeVoice: (): Promise<void> => ipcRenderer.invoke('voice:remove'),
  onVoiceProgress: (cb: (done: number) => void): (() => void) => {
    const h = (_e: unknown, done: number): void => cb(done)
    ipcRenderer.on('voice-progress', h)
    return () => ipcRenderer.removeListener('voice-progress', h)
  },
  onPlanUsage: (cb: (u: PlanUsage) => void): (() => void) => {
    const listener = (_e: unknown, u: PlanUsage): void => cb(u)
    ipcRenderer.on('plan-usage', listener)
    return () => ipcRenderer.removeListener('plan-usage', listener)
  },
  onUsageWait: (cb: (wait: UsageWait | null) => void): (() => void) => {
    const listener = (_e: unknown, wait: UsageWait | null): void => cb(wait)
    ipcRenderer.on('usage-wait', listener)
    return () => ipcRenderer.removeListener('usage-wait', listener)
  },
  onPlanState: (cb: (state: PlanRunState) => void): (() => void) => {
    const listener = (_e: unknown, state: PlanRunState): void => cb(state)
    ipcRenderer.on('plan-state', listener)
    return () => ipcRenderer.removeListener('plan-state', listener)
  },
  createGithubRepo: (projectId: string, name: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> => ipcRenderer.invoke('github:createRepo', { projectId, name }),
  /** The planning interview. Each call resolves with the new state once the interviewer's turn is done. */
  interviewStart: (projectId: string, idea: string): Promise<InterviewState | null> => ipcRenderer.invoke('interview:start', { projectId, idea }),
  /** What the interviewer is doing while it thinks, one short line at a time. */
  onInterviewActivity: (cb: (a: { id: string; line: string }) => void): (() => void) => {
    const listener = (_e: unknown, a: { id: string; line: string }): void => cb(a)
    ipcRenderer.on('interview-activity', listener)
    return () => ipcRenderer.removeListener('interview-activity', listener)
  },
  interviewAnswer: (id: string, text: string): Promise<InterviewState | null> => ipcRenderer.invoke('interview:answer', { id, text }),
  /** "Enough": the interviewer fills every remaining gap, marking what it assumed. */
  interviewFinish: (id: string): Promise<InterviewState | null> => ipcRenderer.invoke('interview:finish', id),
  /** Settle assumptions: keep them, pick another option, or say what instead. A change has the plan updated to match. */
  interviewSettle: (id: string, changes: AssumptionChange[]): Promise<InterviewState | null> => ipcRenderer.invoke('interview:settle', { id, changes }),
  interviewEdit: (id: string, key: string, text: string): Promise<InterviewState | null> => ipcRenderer.invoke('interview:edit', { id, key, text }),
  interviewCancel: (id: string): Promise<InterviewState | null> => ipcRenderer.invoke('interview:cancel', id),
  interviewPreview: (id: string): Promise<{ files: PackageFile[]; warnings: string[] } | null> => ipcRenderer.invoke('interview:preview', id),
  interviewWrite: (id: string, overwrite = false): Promise<{ ok: true; files: string[] } | { ok: false; error: string; existing?: string[] }> =>
    ipcRenderer.invoke('interview:write', { id, overwrite }),
  cancelRun: (runId: string): Promise<boolean> => ipcRenderer.invoke('runs:cancel', runId),
  /** Continue an interrupted run from where it stopped. */
  /** What one run may spend, while it works or to carry on one that stopped at its limit. */
  setRunLimit: (runId: string, limitUsd: number): Promise<StartRunResult> => ipcRenderer.invoke('runs:setLimit', { runId, limitUsd }),
  resumeRun: (runId: string): Promise<StartRunResult> => ipcRenderer.invoke('runs:resume', runId),
  decideGate: (runId: string, approve: boolean, note: string): Promise<boolean> =>
    ipcRenderer.invoke('runs:decide', { runId, approve, note }),
  onRunEvent: (cb: (event: RunEvent) => void): (() => void) => {
    const listener = (_e: unknown, event: RunEvent): void => cb(event)
    ipcRenderer.on('run-event', listener)
    return () => ipcRenderer.removeListener('run-event', listener)
  },
  branchSummary: (
    cwd: string,
    base: string,
    branch: string
  ): Promise<{ files: number; added: number; removed: number }> =>
    ipcRenderer.invoke('git:branchSummary', { cwd, base, branch }),
  deleteFlow: (projectId: string, slug: string): Promise<FlowResult<object>> =>
    ipcRenderer.invoke('flows:delete', { projectId, slug }),
  logError: (message: string): Promise<string> => ipcRenderer.invoke('log:error', message),

  spawnAgent: (projectPath: string, role: string, task: string): Promise<SpawnResult> =>
    ipcRenderer.invoke('agent:spawn', { projectPath, role, task }),
  resumeSession: (sessionId: string, cwd: string, task: string): Promise<SpawnResult> =>
    ipcRenderer.invoke('agent:resume', { sessionId, cwd, task })
}

export type AgentShipApi = typeof api

contextBridge.exposeInMainWorld('agentShip', api)
