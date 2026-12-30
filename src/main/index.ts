// First: a person's changes to config/ are applied before any other module reads it (see configStore.ts).
import './configStore'
import { app, BrowserWindow, Notification, powerSaveBlocker, shell } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { foldRun, type RunEvent } from '../shared/flows/runs'
import { ClaudeCodeAdapter } from './engine/adapter'
import { contains, landedFiles, sweepWorktrees } from './engine/gitops'
import { resumableRunIds } from './engine/resume'
import { RunEngine, worktreeRootFor } from './engine/runner'
import { RunStore } from './engine/store'
import { hookCommand } from './live/hookcommand'
import { installHooks, uninstallHooks } from './live/hooks'
import { loadPrivacy, privacy } from './privacy'
import { installCrashLogging, log } from './log'
import { startServer, type AgentEvent } from './live/server'
import * as shipyard from './projects/projects'
import { SessionControl } from './live/control'
import { currentPath, startPreview, stopAllPreviews, stopLeftoverPreviews, stopPreview } from './preview/preview'
import { CodexAdapter, codexEffort } from './engine/codex'
import { latestCodexUsage } from './live/codexLogs'
import { readCodexLimits } from './accounts/codexLimits'
import { codexGated } from './accounts/codexUsage'
import type { CodexUsage } from '../shared/models/usageLimit'
import { autoUpdater } from 'electron-updater'
import { latestFromFeed, UpdateManager } from './updates'
import { RELEASES_URL } from '../shared/release'
import { DispatchAdapter, type Owned } from './engine/dispatch'
import type { AgentAdapter } from './engine/adapter'
import { SeenModelsFile } from './accounts/cliVersions'
import { codexModels, loadModelSettings, saveModelSettings } from './accounts/models'
import { ClaudeLogin, claudeAuthStatus, type SignedIn } from './accounts/signin'
import { onSignedOut } from './engine/adapter'
import { projectEnv } from './engine/env'
import { providerFor, type ModelSettings } from '../shared/models/providers'
import { UsageGate, waitingAdapter } from './engine/usageGate'
import type { PlanUsage } from '../shared/models/usageLimit'
import { CrewRadio } from './plan/crewRadio'
import { registerWindow, windowLook } from './window'
import { askOrchestrator } from './plan/orchestrator'
import { spentOf } from '../shared/plan/planRun'
import { MONEY } from '../../config/limits'
import { PlanRunner } from './plan/planRunner'
import { describeRoute } from '../shared/models/router'
import { FIXED_MODELS } from '../../config/models'
import { codexModelFor } from '../shared/models/ladder'
import type { AppContext } from './appContext'
import { registerIpc } from './ipc'
import { answerGuessesFromPicks } from './plan/settleGuess'

let mainWindow: BrowserWindow | null = null
/** To the window, when there is one. */
function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}
let usageGate: UsageGate | null = null
let awakeId: number | null = null
/** The Claude plan's live usage, as the CLI last reported it during any agent call. */
let planUsage: PlanUsage | null = null

function reportUsage(u: PlanUsage): void {
  planUsage = u
  send('plan-usage', u)
  try {
    fs.writeFileSync(path.join(userDataDir(), 'plan-usage.json'), JSON.stringify(u))
  } catch {
    /* shown again after the next call */
  }
}

/** Every Claude call Agent Ship makes reports the plan's usage as it goes. */
const claudeAdapter = (): ClaudeCodeAdapter => new ClaudeCodeAdapter({ onUsage: reportUsage, onModel: (id, version) => seenModels.note(id, version) })
/** Which model each Claude tier answered with last: Settings, Models says it. */
const seenModels = new SeenModelsFile(() => path.join(userDataDir(), 'seen-models.json'))

/** Updating the installed app from GitHub releases. */
let updates: UpdateManager | null = null

/** Which run each engine step's session belongs to, so Live can stop a step that has no hook to steer it by. */
const runOfSession = new Map<string, string>()

/** Which company does each job: Settings, Models. Read once, then kept as saved. */
let modelSettings: ModelSettings | null = null
const modelsFile = (): string => path.join(userDataDir(), 'models.json')
const models = (): ModelSettings => (modelSettings ??= loadModelSettings(modelsFile()))
let codex: CodexAdapter | null = null
const codexAdapter = (): CodexAdapter =>
  (codex ??= new CodexAdapter({
    threadsFile: path.join(userDataDir(), 'codex-threads.json'),
    model: () => models().models.openai,
    // The efforts the model that will run takes: the one chosen in settings, else Codex's default (its first).
    efforts: () => {
      const list = codexModels()
      return (list.find((m) => m.id === models().models.openai) ?? list[0])?.efforts
    },
    runs: () => models().models.openai || codexModels()[0]?.id,
    // Automatic: each step's tier picks its rung of OpenAI's ladder from what this account offers.
    ladder: () => codexModels(),
    freshPath: currentPath
  }))

/** Codex's usage limit: waited out like Claude's, behind a gate of its own. */
let codexGate: UsageGate | null = null
/** What is left of the Codex plan, as Codex last reported it, with the wait while it is out. */
/** Codex's plan as its app-server last reported it: read when asked, at most every five minutes. */
let codexLive: CodexUsage | null = null
let codexLiveAt = 0
const refreshCodexLive = (): void => {
  if (Date.now() - codexLiveAt < 5 * 60_000) return
  codexLiveAt = Date.now()
  void currentPath()
    .then((p) => readCodexLimits(p))
    .then((u) => {
      if (!u) return
      codexLive = u
      sendCodexUsage()
    })
    .catch(() => undefined)
}
const codexUsageNow = (): CodexUsage | null => {
  const logged = latestCodexUsage()
  // The newer of the two: a step's own log, or what the account says.
  const u = codexLive && (!logged || codexLive.at > logged.at) ? codexLive : logged
  const w = codexGate?.current()
  if (!u) return w ? { windows: [], at: Date.now(), waitingUntil: w.until } : null
  return w ? { ...u, waitingUntil: w.until } : u
}
const sendCodexUsage = (): void => {
  send('codex-usage', codexUsageNow())
}
/** Codex as agent work: behind its gate, and its bars brought up to date after every step. */
const codexWork = (): Owned => {
  const inner = codexAdapter()
  const reporting: Owned = { owns: (s) => inner.owns(s), run: (req) => inner.run(req).finally(sendCodexUsage) }
  return codexGate ? codexGated(reporting, codexGate, latestCodexUsage) : reporting
}

/**
 * Agent work: each step goes to the company chosen for its job (Claude Code unless the person chose another).
 * Claude's steps wait out its usage limit; another company's steps do not wait for Claude's.
 */
const workAdapter = (): AgentAdapter =>
  new DispatchAdapter({ claude: usageGate ? waitingAdapter(claudeAdapter(), usageGate) : claudeAdapter(), others: { openai: codexWork() }, settings: models })

/**
 * Whether Claude needs the person to sign in again: Claude Code says they are signed out, or a call just failed
 * for an expired sign-in. The app shows a bar with a Sign in button wherever the person is.
 */
let claudeSignedOut = false
const signInEnv = (): NodeJS.ProcessEnv => projectEnv(process.env, privateCwd())
const sendSignIn = (): void => {
  send('signin-state', { needed: claudeSignedOut, login: claudeLogin.current })
}
const claudeLogin = new ClaudeLogin(
  (s) => {
    if (s.phase === 'done') claudeSignedOut = false
    sendSignIn()
  },
  signInEnv,
  () => privateCwd()
)
onSignedOut(() => {
  if (claudeSignedOut) return
  claudeSignedOut = true
  sendSignIn()
})
let signInChecked = 0
/** Asks Claude Code, at most once a minute unless asked outright. */
async function checkClaudeSignIn(force = true): Promise<SignedIn> {
  if (!force && Date.now() - signInChecked < 60_000) return claudeSignedOut ? 'out' : 'unknown'
  signInChecked = Date.now()
  const now = await claudeAuthStatus(signInEnv(), privateCwd())
  const out = now === 'out'
  if (now !== 'unknown' && out !== claudeSignedOut) {
    claudeSignedOut = out
    sendSignIn()
  }
  return now
}

/** Older than this, and nothing has run to refresh it, the usage is read with one tiny call. */
const USAGE_STALE_MS = 15 * 60_000
let probing = false

/**
 * Where Agent Ship's own helper calls run: a folder only this person can write to. Never the system temp folder:
 * on Linux that is /tmp, where another user could leave a node_modules/.bin or a .claude/settings.json for the
 * call to pick up.
 */
function privateCwd(): string {
  const dir = path.join(app.getPath('userData'), 'helper')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/** A one-word Haiku call, for its usage report: it costs a few tenths of a cent of the plan. */
async function probeUsage(): Promise<void> {
  if (probing || (planUsage && Date.now() - planUsage.at < USAGE_STALE_MS)) return
  if ((engine?.activeRunIds().length ?? 0) > 0) return // running work reports usage by itself
  if (usageGate?.current()) return // out of Claude: the wait already knows when it resets, and a call would only be refused
  probing = true
  try {
    // No saved session and nothing on the board: measured, it costs about $0.0007 and leaves no transcript.
    await claudeAdapter().run({ prompt: 'Reply with the single word OK.', ephemeral: true, cwd: privateCwd(), sessionId: crypto.randomUUID(), resume: false, model: FIXED_MODELS.signInCheck, access: 'read', tools: [], maxUsd: 0.05, jsonSchema: '', env: {}, timeoutMs: 60_000, signal: new AbortController().signal })
  } finally {
    probing = false
  }
}

/**
 * While any run is going (including one waiting out the usage limit), the computer is kept from
 * sleeping, so work left overnight carries on. The screen may still turn off.
 */
function keepAwakeWhileWorking(): void {
  const busy = (engine?.activeRunIds().length ?? 0) > 0
  if (busy && awakeId === null) awakeId = powerSaveBlocker.start('prevent-app-suspension')
  else if (!busy && awakeId !== null) {
    powerSaveBlocker.stop(awakeId)
    awakeId = null
  }
}
let engine: RunEngine | null = null
// Windows looks in a command's working folder before PATH, so a repository with a git.exe at its
// root would run it the moment the project is opened. This must hold before anything spawns.
process.env.NoDefaultCurrentDirectoryInExePath = '1'
let planRunner: PlanRunner | null = null
/** Agents building at the same time, telling each other what matters while it matters. */
const radio = new CrewRadio({
  tell: (sessionId, text) => control.tell(sessionId, text),
  untell: (sessionId) => control.untell(sessionId),
  // Codex has no hook to speak through, and neither has Claude while Live is switched off.
  hears: (sessionId) => privacy().liveHook && !codexAdapter().owns(sessionId),
  filesOf: landedFiles,
  taskOf: (projectId, branch) => planRunner?.get(projectId)?.tasks.find((t) => t.branch === branch && !t.groupOf),
  note: (projectId, note) => planRunner?.addCrewNote(projectId, note),
  decide: async (project, builders, news) => {
    const run = planRunner?.get(project.id)
    // It comes out of the plan's own limit, and never takes the last of it.
    if (!run || (run.limitUsd > 0 && run.limitUsd - spentOf(run) < 4 * MONEY.orchestratorUsd)) return null
    const r = await askOrchestrator({ adapter: workAdapter(), projectPath: project.path, builders, news, signal: new AbortController().signal })
    planRunner?.addAnswerSpend(project.id, r.costUsd, r.tokens)
    return r.messages
  }
})
let runStore: RunStore | null = null
/** A person's notes, pauses and stops for live sessions (the Live tab), answered through the hook. */
const control = new SessionControl()

// The app's name is set in configStore.ts, before the data folder is first asked for.
const SAFE_EXTERNAL = /^(https?|mailto):/i
const BUILD = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev'
installCrashLogging()

// The Windows uninstaller runs the app with --remove-hooks (build/installer.nsh): Agent Ship's hooks come out of
// Claude Code's settings, and nothing opens. Before the single-instance lock, so a running copy cannot swallow it.
if (process.argv.includes('--remove-hooks')) {
  uninstallHooks()
  process.exit(0)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
  process.exit(0)
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })
}

/** Settings, Privacy's switches. */
const privacyFile = (): string => path.join(userDataDir(), 'privacy.json')

function userDataDir(): string {
  return app.getPath('userData')
}

// The command Claude Code runs for each hook. See hookcommand.ts for why it is
// not a one-liner on Windows (Claude Code runs hooks in Git Bash there).
function resolveHookCommand(): string {
  const hc = hookCommand({
    platform: process.platform,
    packaged: app.isPackaged,
    execPath: process.execPath,
    // Shipped as resources/hooks/bridge.js (package.json extraResources), where installed hooks already point.
    bridgePath: app.isPackaged ? path.join(process.resourcesPath, 'hooks', 'bridge.js') : path.join(app.getAppPath(), 'src', 'bridge', 'bridge.js'),
    dataDir: userDataDir()
  })
  if (hc.launcher) {
    // Rewritten each launch, so an app that moved or updated points at itself.
    const current = fs.existsSync(hc.launcher.path) ? fs.readFileSync(hc.launcher.path, 'utf8') : ''
    if (current !== hc.launcher.content) {
      fs.mkdirSync(path.dirname(hc.launcher.path), { recursive: true })
      fs.writeFileSync(hc.launcher.path, hc.launcher.content)
    }
  }
  return hc.command
}

function ensureHooksInstalled(): void {
  // Test runs (scripts/checks/smoke.mjs) must not touch the user's global settings.
  if (process.env.AGENT_SHIP_SKIP_HOOKS) return
  // Turned off in Settings, Privacy: nothing goes into the person's Claude Code settings.
  if (!privacy().liveHook) return
  try {
    const result = installHooks(resolveHookCommand())
    if (!result.ok && result.reason === 'claude-not-found') {
      console.log('Claude Code not found - hooks not installed. Install it and relaunch.')
    }
  } catch (err) {
    console.error('Could not install Claude Code hooks:', err)
  }
}

function appIcon(): string {
  return path.join(__dirname, '../../build', process.platform === 'win32' ? 'icon.ico' : 'icon.png')
}

/**
 * In development the app runs as electron.exe, whose Start Menu shortcut carries
 * our app id. Windows draws the taskbar button from a shortcut with the window's
 * id, not from the window, so that shortcut has to wear Pip too. The installer
 * makes its own shortcut, so a packaged app does not need this.
 */
function brandDevShortcut(): void {
  if (process.platform !== 'win32' || app.isPackaged) return
  const lnk = path.join(app.getPath('appData'), 'Microsoft/Windows/Start Menu/Programs/Electron.lnk')
  if (!fs.existsSync(lnk)) return
  try {
    shell.writeShortcutLink(lnk, 'update', { ...shell.readShortcutLink(lnk), icon: appIcon(), iconIndex: 0 })
  } catch (err) {
    log.warn('icon', `Could not update the dev shortcut: ${String(err)}`)
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    ...windowLook(),
    icon: appIcon(),
    title: `Agent Ship (${BUILD})`,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // App plays the app's own sound as it would in a browser tab the person clicked into.
      autoplayPolicy: 'no-user-gesture-required'
    }
  })
  // Agent Ship makes no sound of its own: whatever is audible is your app, open in App.
  mainWindow.webContents.on('audio-state-changed', (e) => {
    send('app-audible', e.audible)
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  // An expired Claude sign-in is found before it stops work: at start, and when the person comes back to the app.
  mainWindow.webContents.once('did-finish-load', () => setTimeout(() => void checkClaudeSignIn(), 2500))
  mainWindow.on('focus', () => void checkClaudeSignIn(false))
  // Keep the build id in the title; the page's own <title> would replace it.
  mainWindow.on('page-title-updated', (e) => e.preventDefault())

  // Anything trying to open a new window goes to the real browser instead, and
  // only as a web or mail link: other schemes (file:, ms-*, custom handlers)
  // can launch programs, and nothing in this app needs them.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (SAFE_EXTERNAL.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // The window has a preload bridge to the main process, so it must never
  // navigate away from the app itself (a stray link would load remote content into it).
  mainWindow.webContents.on('will-navigate', (e, url) => {
    const home = process.env.ELECTRON_RENDERER_URL
    const inApp = home ? url.startsWith(home) : url.startsWith('file://')
    if (inApp) return
    e.preventDefault()
    if (SAFE_EXTERNAL.test(url)) void shell.openExternal(url)
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

/**
 * An OS notification when a run enters "Needs you" (awaiting approval, failed,
 * out of budget) while the window is not in front. A run that ends because the
 * app is closing does not notify: the user just did that.
 */
function notifyIfNeeded(event: RunEvent): void {
  if (process.env.AGENT_SHIP_SKIP_HOOKS || !Notification.isSupported()) return
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return
  const troubled = event.type === 'run.finished' && (event.status === 'failed' || event.status === 'budget')
  if (event.type !== 'gate.awaiting' && !troubled) return

  const view = foldRun(runStore?.read(event.runId) ?? [])
  const name = view ? `${view.blueprint.name} · ${view.projectName}` : 'A run'
  const n = new Notification({
    title: event.type === 'gate.awaiting' ? 'Approval needed' : 'A run needs you',
    body: event.type === 'gate.awaiting' ? `${name}: ${event.instructions}`.slice(0, 200) : `${name}: ${event.reason}`.slice(0, 200)
  })
  n.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
  n.show()
}

const projectById = (id: unknown) => shipyard.loadProjects(userDataDir()).find((p) => p.id === String(id))

/** What the IPC handlers (ipc/) and the plan's guesses reach of the running app. The live objects are read when used. */
const ctx: AppContext = {
  get mainWindow() {
    return mainWindow
  },
  get engine() {
    return engine
  },
  get runStore() {
    return runStore
  },
  get planRunner() {
    return planRunner
  },
  get updates() {
    return updates
  },
  get usageGate() {
    return usageGate
  },
  get planUsage() {
    return planUsage
  },
  get claudeSignedOut() {
    return claudeSignedOut
  },
  control,
  claudeLogin,
  runOfSession,
  userDataDir,
  projectById,
  models,
  seenModels: () => seenModels.get(),
  setModels: (raw) => (modelSettings = saveModelSettings(modelsFile(), raw)),
  workAdapter,
  codexAdapter,
  checkClaudeSignIn,
  probeUsage,
  refreshCodexLive,
  codexUsageNow,
  ensureHooksInstalled,
  privacyFile,
  send
}

app.whenReady().then(() => {
  log.info('start', `Agent Ship ${BUILD}`)
  // Without its own id, Windows groups the window under electron.exe and shows that icon.
  if (process.platform === 'win32') app.setAppUserModelId('com.agentship.app')
  brandDevShortcut()
  loadPrivacy(privacyFile())
  ensureHooksInstalled()

  // The last usage the plan reported, so the gauge has numbers before the first call of this session.
  try {
    planUsage = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'plan-usage.json'), 'utf8')) as PlanUsage
  } catch {
    planUsage = null
  }
  // Read again now and then while the window is in front; running work reports usage by itself.
  setInterval(() => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) void probeUsage().catch(() => undefined)
  }, USAGE_STALE_MS)

  runStore = new RunStore(path.join(userDataDir(), 'runs'))
  // A run that was mid-flight when the app last closed can no longer proceed
  // by itself; mark it so the user can resume it.
  runStore.markInterrupted()
  // The toolkit builders carry (agents/toolkit): a Claude Code plugin of skills, a test guard and a helper agent.
  const brainDir = app.isPackaged ? path.join(process.resourcesPath, 'toolkit') : path.join(app.getAppPath(), 'agents', 'toolkit')
  // Out of Claude: every run waits for the reset and carries on, and the window shows the wait.
  usageGate = new UsageGate((wait) => {
    send('usage-wait', wait)
    if (wait) log.info('usage', `waiting until ${new Date(wait.until).toISOString()}: ${wait.message}`)
  })
  codexGate = new UsageGate((wait) => {
    sendCodexUsage()
    if (wait) log.info('usage', `Codex: waiting until ${new Date(wait.until).toISOString()}: ${wait.message}`)
  })
  engine = new RunEngine({
    adapter: workAdapter(),
    // A step that uses the app (trying the result out) gets it started by Agent Ship, the way Try it starts it:
    // an agent that may not install or run anything (Codex's sandbox) can still use the real thing.
    serveApp: async (cwd, signal) => {
      const id = `serve-${crypto.randomUUID().slice(0, 8)}`
      const r = await startPreview(id, cwd, { alone: true })
      if (!r.ok) {
        stopPreview(id, 0)
        return { error: r.error }
      }
      const onAbort = (): void => stopPreview(id, 0)
      signal.addEventListener('abort', onAbort, { once: true })
      return {
        url: r.url,
        drive: r.drive,
        stop: () => {
          signal.removeEventListener('abort', onAbort)
          stopPreview(id, 0)
        }
      }
    },
    moreMoney: (runId, need) => planRunner?.moreMoney(runId, need) ?? 0,
    crewNews: (runId) => radio.take(runId),
    brainDir: fs.existsSync(path.join(brainDir, '.claude-plugin', 'plugin.json')) ? brainDir : undefined,
    worktreeRoot: worktreeRootFor(userDataDir()),
    emit: (event) => {
      runStore?.append(event)
      if (event.type === 'node.started' && event.sessionId) runOfSession.set(event.sessionId, event.runId)
      send('run-event', event)
      notifyIfNeeded(event)
      planRunner?.onEvent(event)
      // A build picked up again is on the radio again: its first event says what it builds.
      if (event.type === 'run.resumed') void radio.onRun(runStore!.read(event.runId)[0])
      else void radio.onRun(event)
      keepAwakeWhileWorking()
    }
  })
  // A run ends a moment after its last event: look again now and then, so the computer may sleep once all is done.
  setInterval(keepAwakeWhileWorking, 60_000)
  planRunner = new PlanRunner({
    dir: path.join(userDataDir(), 'plans'),
    // The builder's own gate: Claude's, or Codex's when Codex builds.
    // A card says the model that really builds: Codex's when Codex builds, not the router's Claude names.
    modelLabel: (pick) => {
      if (providerFor(models(), 'build') !== 'openai') return describeRoute(pick)
      const list = codexModels()
      const m = codexModelFor(pick.model, models().models.openai, list) ?? list[0]
      return `Codex ${m?.name ?? m?.id ?? 'default'} · ${codexEffort({ model: pick.model, effort: pick.effort }, m?.efforts)}`
    },
    buildersOutUntil: () => (providerFor(models(), 'build') === 'anthropic' ? usageGate : codexGate)?.current()?.until ?? null,
    engine,
    project: projectById,
    readEvents: (runId) => runStore?.read(runId) ?? [],
    isIn: (projectPath, base, branch) => contains(projectPath, `refs/heads/${base}`, `refs/heads/${branch}`),
    onGuesses: (projectId, key) => void answerGuessesFromPicks(ctx, projectId, key),
    emit: (state) => {
      send('plan-state', state)
    }
  })

  // Work landed by hand since a plan last looked is work done. Building on from there still waits for Continue.
  for (const run of planRunner.list()) if (run.status !== 'finished') void planRunner.noticeLanded(run.projectId, false)

  // Test seam: a local update server in place of GitHub, so the whole download can be tried.
  const feed = process.env.AGENT_SHIP_UPDATE_URL
  let fed = false
  updates = new UpdateManager({
    current: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform,
    settingsFile: path.join(userDataDir(), 'updates.json'),
    emit: (state) => {
      send('update-state', state)
    },
    updater: () => {
      if (feed && !fed) {
        autoUpdater.setFeedURL({ provider: 'generic', url: feed })
        fed = true
      }
      return autoUpdater
    },
    ...(feed ? { fetchLatest: () => latestFromFeed(feed) } : {}),
    openUrl: (url) => {
      if (url.startsWith(RELEASES_URL)) void shell.openExternal(url)
    }
  })
  // A while after start: is there a newer version? With auto-update on, it is downloaded to install on the next restart.
  // Turned off in Settings, Privacy: GitHub is asked only when the person presses Check now.
  if (privacy().updateChecks)
    setTimeout(() => {
      void updates?.check().then(() => updates?.onStart())
    }, 15_000)

  // A killed app cannot stop the app servers Try it started either: stop the ones it noted.
  void stopLeftoverPreviews(path.join(userDataDir(), 'previews-running.json')).then((n) => {
    if (n) log.info('preview', `stopped ${n} app server process(es) an earlier run left running`)
  })
  // A killed app cannot remove its scratch worktrees. Reclaim the ones no run
  // can resume in (their work is committed to the branch first).
  const resumable = resumableRunIds(runStore.list(200), Date.now())
  void sweepWorktrees(worktreeRootFor(userDataDir()), (dir) => [...resumable].some((id) => dir.startsWith(`${id.slice(0, 8)}-`)))
    .then((r) => {
      if (r.removed.length || r.skipped.length) log.info('sweep', `removed ${r.removed.length} orphaned worktree(s), left ${r.skipped.length}`)
    })
    .catch((err: Error) => log.error('sweep', err.message))

  createWindow()
  registerWindow(() => mainWindow)
  registerIpc(ctx)

  // Local-only HTTP server. The hook bridge POSTs agent events here. Nothing
  // outbound, nothing authenticated - this only relays JSON that Claude Code
  // already writes locally.
  // A paused session's hook is held open; remember which hold each request is,
  // so a hook that gives up (killed, timed out) releases the right one.
  const held = new WeakMap<AgentEvent, number>()
  startServer(
    (event: AgentEvent) => {
      send('agent-event', event)
      if (!event.agentId || event.toolName) radio.onHook(event)
    },
    (event) => {
      const answer = control.respond(event)
      const id = answer instanceof Promise ? control.latestHold(event.sessionId) : null
      if (id !== null) held.set(event, id)
      return answer
    },
    (event) => {
      const id = held.get(event)
      if (id !== undefined) control.abandon(event.sessionId, id)
    }
  )
  control.onChange(() => {
    send('control-state', control.snapshot())
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Suspend in-flight runs (they become "interrupted", resumable) and let them
// commit their work and remove their scratch worktrees before the process exits.
let suspended = false
app.on('before-quit', (e) => {
  stopAllPreviews()
  if (suspended || !engine?.activeRunIds().length) return
  e.preventDefault()
  suspended = true
  void engine.suspendAll().finally(() => app.quit())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
