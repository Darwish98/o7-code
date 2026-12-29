import type { BrowserWindow } from 'electron'
import type { CodexUsage, PlanUsage } from '../shared/models/usageLimit'
import type { SeenModels } from '../shared/models/cliNews'
import type { ModelSettings } from '../shared/models/providers'
import type { ClaudeLogin, SignedIn } from './accounts/signin'
import type { AgentAdapter } from './engine/adapter'
import type { CodexAdapter } from './engine/codex'
import type { RunEngine } from './engine/runner'
import type { RunStore } from './engine/store'
import type { UsageGate } from './engine/usageGate'
import type { SessionControl } from './live/control'
import type { PlanRunner } from './plan/planRunner'
import type { Project } from './projects/projects'
import type { UpdateManager } from './updates'

/**
 * What the rest of the main process reaches of the running app (index.ts builds it once). The live objects are
 * getters: they are made when the app is ready, and a handler reads them when a call comes in, never before.
 */
export interface AppContext {
  readonly mainWindow: BrowserWindow | null
  readonly engine: RunEngine | null
  readonly runStore: RunStore | null
  readonly planRunner: PlanRunner | null
  readonly updates: UpdateManager | null
  /** Claude's usage limit: set while every Claude step waits for the reset. */
  readonly usageGate: UsageGate | null
  /** The Claude plan's live usage, as the CLI last reported it. */
  readonly planUsage: PlanUsage | null
  /** Claude Code says the person must sign in again. */
  readonly claudeSignedOut: boolean
  /** A person's notes, pauses and stops for live sessions, answered through the hook. */
  readonly control: SessionControl
  readonly claudeLogin: ClaudeLogin
  /** Which run each engine step's session belongs to. */
  readonly runOfSession: ReadonlyMap<string, string>

  userDataDir(): string
  projectById(id: unknown): Project | undefined
  /** Which company does each job (Settings, Models), and saving a change to it. */
  models(): ModelSettings
  /** The Claude model each tier answered with last. */
  seenModels(): SeenModels
  setModels(raw: unknown): ModelSettings
  /** Agent work: each step goes to the company chosen for its job. */
  workAdapter(): AgentAdapter
  codexAdapter(): CodexAdapter
  checkClaudeSignIn(force?: boolean): Promise<SignedIn>
  /** Reads the plan's usage again with one tiny call when it is old. */
  probeUsage(): Promise<void>
  refreshCodexLive(): void
  codexUsageNow(): CodexUsage | null
  ensureHooksInstalled(): void
  privacyFile(): string
  /** To the window, when there is one. */
  send(channel: string, payload: unknown): void
}
