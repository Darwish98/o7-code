// First: a person's changes to config/ are applied before any other module reads it (see configStore.ts).
import { downloadVoice, readVoiceFile, removeVoice, voiceDir, voiceState, type VoiceState } from './voice'
import { saveOverrides, savedOverrides } from './configStore'
import { app, BrowserWindow, dialog, ipcMain, Notification, powerSaveBlocker, shell } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { foldRun, type RunEvent } from '../shared/runs'
import {
  listRunningAgents,
  openSession,
  resumeSession,
  spawnAgent,
  stopAgent
} from './agents'
import { ClaudeCodeAdapter } from './engine/adapter'
import * as gitops from './engine/gitops'
import { detectTestCommand, diffSummary, isClean, refExists, sweepWorktrees, worktreeHolding } from './engine/gitops'
import { resumableRunIds } from './engine/resume'
import { buildLandBlueprint, buildPlanBlueprint, LAND_FLOW, PLAN_FLOW } from '../shared/patterns'
import { RunEngine, worktreeRootFor } from './engine/runner'
import { RunStore } from './engine/store'
import { deleteFlow, listFlows, loadFlow, peekFlow, saveFlow } from './flows'
import { gitState, unmergedBranches } from './git'
import { commandExists } from './engine/tools'
import { hookCommand } from './hookcommand'
import { installHooks, uninstallHooks } from './hooks'
import { loadPrivacy, privacy, savePrivacy } from './privacy'
import type { PrivacySettings } from '../shared/privacy'
import { installCrashLogging, log, logPath } from './log'
import { findPlan, savePlan, untickPlan } from './plan'
import { InterviewManager } from './interview'
import { parseChanges } from '../shared/interview'
import { startServer, type AgentEvent } from './server'
import * as shipyard from './shipyard'
import { listSessions, readMind, weeklyUsage } from './transcripts'
import { SessionControl } from './control'
import { createPrivateRepo, githubAccess, loadPrs, openPullRequest, prReadiness, recordPr } from './pr'
import { inferNeeds } from './planDeps'
import { forgetProject } from './forget'
import { addToPlan } from './planAdd'
import { answerFromPicks } from './proxy'
import { addMustHave, dropGoal, goalOf, markKept } from '../shared/goals'
import { settleGuess } from '../shared/guesses'
import { parseMode } from '../shared/mode'
import { parseKnobs, setKnob } from '../shared/knobs'
import { flipKnob } from './knobFlip'
import { currentPath, howToRun, onPreviewExit, onPreviewProgress, startPreview, stopAllPreviews, stopLeftoverPreviews, stopPreview } from './preview'
import { CodexAdapter, codexEffort } from './engine/codex'
import { latestCodexUsage, readCodexMind } from './codexLogs'
import { readCodexLimits } from './codexLimits'
import { codexGated } from './codexUsage'
import type { CodexUsage } from '../shared/usageLimit'
import { autoUpdater } from 'electron-updater'
import { latestFromFeed, UpdateManager } from './updates'
import { RELEASES_URL } from '../shared/release'
import { DispatchAdapter, type Owned } from './engine/dispatch'
import type { AgentAdapter } from './engine/adapter'
import { codexModels, loadModelSettings, openInTerminal, providerStatuses, saveModelSettings } from './models'
import { ClaudeLogin, claudeAuthStatus, type SignedIn } from './signin'
import { onSignedOut } from './engine/adapter'
import { projectEnv } from './engine/env'
import { providerFor, type ModelSettings, type ProviderId } from '../shared/providers'
import { workOutRecipe } from './runAgent'
import { RECIPE_FILE } from '../shared/runRecipe'
import { tasksForLines } from './xray'
import { cleanProbe, findSource, findSources } from './xrayFind'
import { UsageGate, waitingAdapter } from './engine/usageGate'
import type { PlanUsage } from '../shared/usageLimit'
import { PlanRunner } from './planRunner'
import { describeRoute, parseQuality } from '../shared/router'
import { parseAfterBuild } from '../shared/planRun'
import { FIXED_MODELS } from '../../config/models'
import { codexModelFor } from '../shared/ladder'
import { commitPaths, initRepo, inspectProject, projectRoot } from './projectSetup'
import { DIRECTION_FILE, OVERVIEW_FILE, PLANNING_DIR } from '../shared/planTemplate'
import { addTask, parsePlan } from '../shared/planGraph'
import type { ControlAction } from '../shared/mind'

let mainWindow: BrowserWindow | null = null
let usageGate: UsageGate | null = null
let awakeId: number | null = null
/** The Claude plan's live usage, as the CLI last reported it during any agent call. */
let planUsage: PlanUsage | null = null

function reportUsage(u: PlanUsage): void {
  planUsage = u
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('plan-usage', u)
  try {
    fs.writeFileSync(path.join(userDataDir(), 'plan-usage.json'), JSON.stringify(u))
  } catch {
    /* shown again after the next call */
  }
}

/** Every Claude call Agent Ship makes reports the plan's usage as it goes. */
const claudeAdapter = (): ClaudeCodeAdapter => new ClaudeCodeAdapter({ onUsage: reportUsage })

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
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('codex-usage', codexUsageNow())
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
 * Settles one of a builder's guesses: the choice is written to OVERVIEW.md as a settled ✓ assumption, and a choice
 * other than what was built adds one small fix task for that goal. `from`: answered from the person's picks by the
 * proxy, quoting the pick, rather than by the person.
 */
async function settleOneGuess(projectId: string, key: string, index: number, given: string, from?: { cite: string }): Promise<{ ok: true; knob: string; added?: string } | { ok: false; error: string }> {
  const project = projectById(projectId)
  const planFile = project ? findPlan(project.path) : null
  const run = project ? planRunner?.get(project.id) : null
  if (!project || !planFile || !run) return { ok: false, error: 'This project has no plan run.' }
  const task = run.tasks.find((t) => t.key === key)
  const guess = task?.guesses?.[index]
  if (!task || !guess) return { ok: false, error: 'That guess is gone.' }
  if (guess.answer) return { ok: false, error: 'That guess is already settled.' }
  const choice = given.replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!choice) return { ok: false, error: 'Pick what it should be.' }
  const keep = choice.toLowerCase() === guess.chosen.toLowerCase()
  const who = from ? `the person's own pick (${from.cite})` : 'the person'
  try {
    const overviewPath = path.join(project.path, OVERVIEW_FILE)
    const settled = settleGuess(fs.existsSync(overviewPath) ? fs.readFileSync(overviewPath, 'utf8') : '', guess, choice)
    fs.writeFileSync(overviewPath, settled.text)
    let added: string | undefined
    if (!keep) {
      const file = path.join(project.path, planFile)
      const text = fs.readFileSync(file, 'utf8')
      const own = parsePlan(text).find((t) => t.key === task.key) ?? parsePlan(text).find((t) => t.id === task.id)
      const slot = own ? goalOf(own) : 'other'
      const covers = slot === 'foundation' || slot === 'other' ? [] : [slot]
      const r = addTask(text, `${guess.decision}: ${choice}`, `${guess.decision}: ${choice}, as ${from ? 'the person picked' : 'the person chose'}, and a test shows it.`, own && task.status !== 'landed' ? [own.id] : [], {
        detail: `Task ${task.id} built "${guess.chosen}"; ${who} says "${choice}" (${settled.id}). Change that, and nothing else.`,
        kind: 'polish',
        size: 'S',
        covers,
        restsOn: [settled.id]
      })
      fs.writeFileSync(file, r.text)
      added = r.id
    }
    const how = from ? `from your picks: ${from.cite}` : keep ? 'kept' : ''
    await commitPaths(project.path, keep ? [PLANNING_DIR] : [PLANNING_DIR, planFile], `Plan: ${guess.decision}: ${choice}${how ? ` (${how})` : ''}`.slice(0, 300))
    planRunner!.answerGuess(project.id, task.key, index, { answer: keep ? 'kept' : 'changed', knob: settled.id, ...(keep ? {} : { choice }), ...(from ? { by: 'picks' as const, cite: from.cite } : {}) })
    if (added) await planRunner!.planEdited(project.id)
    return { ok: true, knob: settled.id, ...(added ? { added } : {}) }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** Hands-off: a builder's open guesses go to the proxy, which answers those the person's picks decide. The rest stay open. */
async function answerGuessesFromPicks(projectId: string, key: string): Promise<void> {
  const project = projectById(projectId)
  const task = planRunner?.get(projectId)?.tasks.find((t) => t.key === key)
  const open = (task?.guesses ?? []).map((g, i) => ({ g, i })).filter((x) => !x.g.answer)
  if (!project || !task || !open.length) return
  const r = await answerFromPicks({ adapter: workAdapter(), projectPath: project.path, guesses: task.guesses!, signal: new AbortController().signal })
  planRunner?.addAnswerSpend(projectId, r.costUsd, r.tokens)
  if (!r.ok) return
  // One at a time: each writes OVERVIEW.md and commits.
  for (const a of r.answers) await settleOneGuess(projectId, key, a.index, a.choice, { cite: a.cite })
}

/**
 * Whether Claude needs the person to sign in again: Claude Code says they are signed out, or a call just failed
 * for an expired sign-in. The app shows a bar with a Sign in button wherever the person is.
 */
let claudeSignedOut = false
const signInEnv = (): NodeJS.ProcessEnv => projectEnv(process.env, privateCwd())
const sendSignIn = (): void => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('signin-state', { needed: claudeSignedOut, login: claudeLogin.current })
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

/** Conservative on purpose: these end up in git commands and run labels. */
const BRANCH_NAME = /^[A-Za-z0-9._/@#+-]{1,200}$/
let engine: RunEngine | null = null
// Windows looks in a command's working folder before PATH, so a repository with a git.exe at its
// root would run it the moment the project is opened. This must hold before anything spawns.
process.env.NoDefaultCurrentDirectoryInExePath = '1'

let interviews: InterviewManager | null = null
let planRunner: PlanRunner | null = null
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

/** Only well-formed actions cross from the renderer into what a hook prints. */
function isControlAction(a: unknown): a is ControlAction {
  if (!a || typeof a !== 'object') return false
  const x = a as Record<string, unknown>
  const text = (k: string): boolean => x[k] === undefined || typeof x[k] === 'string'
  switch (x.kind) {
    case 'note':
      return typeof x.text === 'string'
    case 'deny':
      return typeof x.reason === 'string'
    case 'resume':
      return text('note')
    case 'stop':
      return text('reason')
    case 'pause':
    case 'allow':
      return true
    default:
      return false
  }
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
    backgroundColor: '#F5F0E8',
    icon: appIcon(),
    title: `Agent Ship (${BUILD})`,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Preview plays the app's own sound as it would in a browser tab the person clicked into.
      autoplayPolicy: 'no-user-gesture-required'
    }
  })
  // Agent Ship makes no sound of its own: whatever is audible is the app in Preview.
  mainWindow.webContents.on('audio-state-changed', (e) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app-audible', e.audible)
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

function registerIpcHandlers(): void {
  ipcMain.handle('shipyard:list', () => shipyard.loadProjects(userDataDir()))

  ipcMain.handle('shipyard:addProject', async () => {
    if (!mainWindow) return shipyard.loadProjects(userDataDir())
    // Test seam: end-to-end scripts cannot click a native folder picker.
    const picked = process.env.AGENT_SHIP_TEST_PICK_FOLDER
    const result = picked
      ? { canceled: false, filePaths: [picked] }
      : await dialog.showOpenDialog(mainWindow, {
          title: 'Add a project',
          properties: ['openDirectory', 'createDirectory']
        })
    if (result.canceled || !result.filePaths[0]) return shipyard.loadProjects(userDataDir())
    // A folder inside a repository means the repository: runs work on all of it, and its plan is at the top.
    const picked0 = path.resolve(result.filePaths[0])
    const folder = await projectRoot(picked0)
    const real = (d: string): string => {
      try {
        return fs.realpathSync.native(d).toLowerCase()
      } catch {
        return d.toLowerCase()
      }
    }
    if (real(folder) !== real(picked0) && !picked) {
      void dialog.showMessageBox(mainWindow, { type: 'info', message: `Added ${path.basename(folder)}`, detail: `${path.basename(picked0)} is a folder inside the ${path.basename(folder)} repository, so the whole repository was added: ${folder}` })
    }
    // A folder with no git becomes a repository, so a new idea can start from an empty directory.
    const made = await initRepo(folder)
    if (!made.ok) {
      void dialog.showMessageBox(mainWindow, { type: 'warning', message: 'Could not set this folder up', detail: made.error })
      return shipyard.loadProjects(userDataDir())
    }
    return shipyard.addProject(userDataDir(), folder)
  })
  ipcMain.handle('project:state', async (_evt, projectId: string) => {
    const project = projectById(projectId)
    if (!project) return null
    return { ...(await inspectProject(project.path)), plan: findPlan(project.path) }
  })

  ipcMain.handle('shipyard:addPath', (_evt, projectPath: string) =>
    shipyard.addProjectIfRepo(userDataDir(), String(projectPath))
  )

  ipcMain.handle('shipyard:removeProject', (_evt, id: string) => {
    stopPreview(String(id), 0)
    return shipyard.removeProject(userDataDir(), id)
  })

  // Removes the project and everything Agent Ship kept about it: runs, plan progress, scratch copies.
  ipcMain.handle('shipyard:forgetProject', async (_evt, a: { id: string; path: string }) => {
    const id = String(a.id)
    stopPreview(id, 0)
    const done = runStore && engine && planRunner ? await forgetProject(id, { store: runStore, engine, plans: planRunner, worktreeRoot: worktreeRootFor(userDataDir()) }) : { runs: 0, copies: 0 }
    // The ticks in its plan are progress Agent Ship recorded: adding it again builds the plan from the start.
    const project = projectById(id)
    if (project) untickPlan(project.path)
    shipyard.removeProject(userDataDir(), id)
    shipyard.hideProjectPath(userDataDir(), String(a.path))
    log.info('forget', `forgot ${id}: ${done.runs} run(s), ${done.copies} scratch copy(ies)`)
    return done
  })

  ipcMain.handle('shipyard:hiddenProjects', () => shipyard.loadHiddenProjects(userDataDir()))
  ipcMain.handle('shipyard:hideProjectPath', (_evt, projectPath: string) => shipyard.hideProjectPath(userDataDir(), String(projectPath)))

  ipcMain.handle('settings:get', () => shipyard.loadSettings(userDataDir()))
  ipcMain.handle('settings:set', (_evt, patch: Partial<shipyard.Settings>) =>
    shipyard.saveSettings(userDataDir(), patch)
  )

  ipcMain.handle('flows:list', (_evt, projectId: string) => listFlows(userDataDir(), projectId))
  ipcMain.handle('flows:load', (_evt, a: { projectId: string; slug: string }) =>
    loadFlow(userDataDir(), a.projectId, a.slug)
  )
  ipcMain.handle(
    'flows:save',
    (_evt, a: { projectId: string; slug: string; blueprint: unknown; expected?: string | null }) =>
      saveFlow(userDataDir(), a.projectId, a.slug, a.blueprint, a.expected)
  )
  ipcMain.handle('flows:peek', (_evt, a: { projectId: string; slug: string }) =>
    peekFlow(userDataDir(), a.projectId, a.slug)
  )
  ipcMain.handle('flows:delete', (_evt, a: { projectId: string; slug: string }) =>
    deleteFlow(userDataDir(), a.projectId, a.slug)
  )

  // Runs. The renderer names a project and a flow; the engine reads the
  // blueprint from disk itself, so it only ever executes what is in the repo.
  // Every run the board can show: Done keeps finished work however old, so it is not cut to the newest few.
  ipcMain.handle('runs:list', () => runStore?.list(1000) ?? [])
  /** What `{{base}}` and `{{test}}` should be for a project: its own base branch and the test command found in it. */
  const projectDefaults = async (projectPath: string): Promise<{ base: string; test: string; testSource: string }> => {
    const git = await gitState(projectPath)
    const test = detectTestCommand(projectPath)
    return { base: git.baseBranch || 'main', test: test.command || 'npm test', testSource: test.source }
  }
  ipcMain.handle('runs:defaults', async (_evt, projectId: string) => {
    const project = projectById(projectId)
    return project ? projectDefaults(project.path) : null
  })
  ipcMain.handle(
    'runs:start',
    async (_evt, a: { projectId: string; slug: string; inputs: Record<string, string>; limitUsd?: number }) => {
      if (!engine) return { ok: false, error: 'The run engine is not ready.' }
      const project = shipyard.loadProjects(userDataDir()).find((p) => p.id === a.projectId)
      if (!project) return { ok: false, error: 'Unknown project.' }
      const flow = loadFlow(userDataDir(), a.projectId, a.slug)
      if (!flow.ok) return { ok: false, error: flow.error }
      const inputs: Record<string, string> = Object.fromEntries(
        Object.entries(a.inputs ?? {}).map(([k, v]) => [k, String(v).slice(0, 20_000)])
      )
      // A flow that asks for the base branch or the test command gets them from the
      // project when the caller left them blank, so every way of starting it works.
      const declares = (name: string): boolean => flow.blueprint.inputs.some((i) => i.name === name)
      if ((declares('base') && !inputs.base?.trim()) || (declares('test') && !inputs.test?.trim())) {
        const d = await projectDefaults(project.path)
        if (declares('base') && !inputs.base?.trim()) inputs.base = d.base
        if (declares('test') && !inputs.test?.trim()) inputs.test = d.test
      }
      return engine.start({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        flowSlug: a.slug,
        blueprint: flow.blueprint,
        inputs,
        limitUsd: typeof a.limitUsd === 'number' ? a.limitUsd : undefined
      })
    }
  )
  // Whether a command a flow is about to run exists on this machine (the first word of it).
  ipcMain.handle('tools:exists', (_evt, command: string) => commandExists(String(command ?? '')))
  // Landing: what it would do, then do it. The plan is computed from the repo
  // itself; the run is a normal engine run of a pipeline built here in the main
  // process, so nothing the renderer sends can change what steps exist.
  // Landing through a pull request: gh pushes and opens it; nothing local moves.
  ipcMain.handle('land:prReady', async (_evt, projectId: string) => {
    const project = shipyard.loadProjects(userDataDir()).find((p) => p.id === projectId)
    return project ? prReadiness(project.path) : { ok: false as const, reason: 'Unknown project.' }
  })
  ipcMain.handle('land:openPr', async (_evt, a: { projectId: string; branch: string; base: string; title: string; body: string }) => {
    const project = shipyard.loadProjects(userDataDir()).find((p) => p.id === a?.projectId)
    if (!project) return { ok: false as const, error: 'Unknown project.' }
    if (!BRANCH_NAME.test(String(a.branch)) || !BRANCH_NAME.test(String(a.base))) return { ok: false as const, error: 'That is not a branch name.' }
    if (!(await refExists(project.path, `refs/heads/${a.branch}`))) return { ok: false as const, error: `The branch "${a.branch}" no longer exists.` }
    const title = String(a.title ?? '').trim().slice(0, 200)
    if (!title) return { ok: false as const, error: 'A pull request needs a title.' }
    const r = await openPullRequest({ cwd: project.path, branch: a.branch, base: a.base, title, body: String(a.body ?? '').slice(0, 30_000) })
    if (r.ok) recordPr(userDataDir(), { projectId: project.id, branch: a.branch, url: r.url, number: r.number, at: Date.now() })
    return r
  })
  ipcMain.handle('prs:list', () => loadPrs(userDataDir()))

  ipcMain.handle('land:plan', async (_evt, a: { projectId: string; branch: string }) => {
    const project = shipyard.loadProjects(userDataDir()).find((p) => p.id === a.projectId)
    if (!project) return { ok: false as const, error: 'Unknown project.' }
    if (!BRANCH_NAME.test(a.branch) || !(await refExists(project.path, `refs/heads/${a.branch}`))) {
      return { ok: false as const, error: `The branch "${a.branch}" no longer exists.` }
    }
    const git = await gitState(project.path)
    const baseBranch = git.baseBranch || 'main'
    const test = detectTestCommand(project.path)
    const holder = await worktreeHolding(project.path, baseBranch)
    return {
      ok: true as const,
      baseBranch,
      testCommand: test.command,
      testSource: test.source,
      baseCheckedOutAt: holder,
      baseHasUncommittedChanges: holder ? !(await isClean(holder)) : false
    }
  })
  // A session's uncommitted work. What "landing" it means depends on where it is:
  //  - on a feature branch: commit it there (as `git add -A && git commit`), then land the branch;
  //  - on the base branch itself: never commit untested work to it. Snapshot the files
  //    onto a NEW branch, test and merge that, and only at the end advance the base,
  //    absorbing the files only if they are exactly what was tested.
  const belongsToProject = async (projectPath: string, cwd: string): Promise<boolean> => {
    try {
      return (await gitops.commonDir(cwd)) === (await gitops.commonDir(projectPath))
    } catch {
      return false
    }
  }

  ipcMain.handle('land:workPlan', async (_evt, a: { projectId: string; cwd: string }) => {
    const project = shipyard.loadProjects(userDataDir()).find((p) => p.id === a.projectId)
    if (!project) return { ok: false as const, error: 'Unknown project.' }
    if (!(await belongsToProject(project.path, a.cwd))) return { ok: false as const, error: 'That folder is not part of this project.' }
    const top = await gitops.topLevel(a.cwd)
    const state = await gitState(top)
    const current = await gitops.currentBranch(top)
    const baseBranch = state.baseBranch || 'main'
    const test = detectTestCommand(project.path)
    if (!current) return { ok: false as const, error: 'That checkout is on a detached HEAD, so there is no branch to work from. Check out a branch first.' }
    if (state.dirtyFiles === 0) return { ok: false as const, error: 'There is nothing uncommitted to land.' }
    return {
      ok: true as const,
      checkout: top,
      currentBranch: current,
      baseBranch,
      files: state.dirtyFiles,
      mode: (current === baseBranch ? 'on-base' : 'on-branch') as 'on-base' | 'on-branch',
      testCommand: test.command,
      testSource: test.source
    }
  })

  ipcMain.handle(
    'runs:landWork',
    async (
      _evt,
      a: {
        projectId: string
        cwd: string
        sessionId: string
        baseBranch: string
        testCommand: string
        resolveConflicts: boolean
        message: string
      }
    ) => {
      if (!engine) return { ok: false, error: 'The run engine is not ready.' }
      const project = shipyard.loadProjects(userDataDir()).find((p) => p.id === a.projectId)
      if (!project) return { ok: false, error: 'Unknown project.' }
      if (!BRANCH_NAME.test(a.baseBranch)) return { ok: false, error: 'Invalid branch name.' }
      if (!(await belongsToProject(project.path, a.cwd))) return { ok: false, error: 'That folder is not part of this project.' }
      const test = String(a.testCommand ?? '').trim()
      if (test.length > 1000 || /[\r\n]/.test(test)) return { ok: false, error: 'The test command must be a single line.' }
      const message = String(a.message ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || 'Work from a Claude Code session'

      const top = await gitops.topLevel(a.cwd)
      const current = await gitops.currentBranch(top)
      if (!current) return { ok: false, error: 'That checkout is on a detached HEAD, so there is no branch to work from.' }

      let branch = current
      let createdBranch = ''
      try {
        if (current === a.baseBranch) {
          const snap = await gitops.snapshotCommit(top, message)
          if (!snap.changed) return { ok: false, error: 'There is nothing uncommitted to land.' }
          branch = await gitops.createBranchAt(project.path, `agentship/work-${Date.now().toString(36)}`, snap.sha)
          createdBranch = branch
        } else {
          branch = (await gitops.commitToCurrentBranch(top, message)).branch
        }
      } catch (err) {
        return { ok: false, error: (err as Error).message }
      }

      const result = await engine.start({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        flowSlug: LAND_FLOW,
        blueprint: buildLandBlueprint({ branch, base: a.baseBranch, testCommand: test, resolveConflicts: Boolean(a.resolveConflicts) }),
        // `checkout` ties this landing to the session that made the work, so the Floor can show its pipeline on that card.
        inputs: { branch, checkout: top, session: /^[A-Za-z0-9_-]{1,64}$/.test(String(a.sessionId)) ? String(a.sessionId) : '' }
      })
      if (!result.ok) {
        // Do not leave a stray branch we made for a run that never started.
        if (createdBranch) await gitops.deleteBranch(project.path, createdBranch)
        else return { ok: false, error: `${result.error} (Your work was committed to ${branch}.)` }
      }
      return result
    }
  )

  ipcMain.handle(
    'runs:land',
    async (_evt, a: { projectId: string; branch: string; baseBranch: string; testCommand: string; resolveConflicts: boolean }) => {
      if (!engine) return { ok: false, error: 'The run engine is not ready.' }
      const project = shipyard.loadProjects(userDataDir()).find((p) => p.id === a.projectId)
      if (!project) return { ok: false, error: 'Unknown project.' }
      if (!BRANCH_NAME.test(a.branch) || !BRANCH_NAME.test(a.baseBranch)) return { ok: false, error: 'Invalid branch name.' }
      if (a.branch === a.baseBranch) return { ok: false, error: 'A branch cannot be landed on itself.' }
      const test = String(a.testCommand ?? '').trim()
      if (test.length > 1000 || /[\r\n]/.test(test)) return { ok: false, error: 'The test command must be a single line.' }
      const blueprint = buildLandBlueprint({
        branch: a.branch,
        base: a.baseBranch,
        testCommand: test,
        resolveConflicts: Boolean(a.resolveConflicts)
      })
      return engine.start({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        flowSlug: LAND_FLOW,
        blueprint,
        inputs: { branch: a.branch }
      })
    }
  )
  // The Floor's Autopilot switch: whether the project already has a plan to
  // point Autopilot at, and the two ways to get one there.
  ipcMain.handle('plan:check', (_evt, projectId: string) => {
    const project = projectById(projectId)
    const file = project ? findPlan(project.path) : null
    return { exists: file !== null, file }
  })
  ipcMain.handle('plan:save', (_evt, a: { projectId: string; content: string }) => {
    const project = shipyard.loadProjects(userDataDir()).find((p) => p.id === a.projectId)
    if (!project) return { ok: false, error: 'Unknown project.' }
    return savePlan(project.path, String(a.content ?? ''))
  })
  ipcMain.handle('runs:plan', async (_evt, a: { projectId: string; idea: string }) => {
    if (!engine) return { ok: false, error: 'The run engine is not ready.' }
    const project = shipyard.loadProjects(userDataDir()).find((p) => p.id === a.projectId)
    if (!project) return { ok: false, error: 'Unknown project.' }
    const idea = String(a.idea ?? '').slice(0, 20_000)
    if (!idea.trim()) return { ok: false, error: 'Describe the idea first.' }
    return engine.start({
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      flowSlug: PLAN_FLOW,
      blueprint: buildPlanBlueprint(),
      inputs: { idea }
    })
  })

  // The plan map: reading the plan, working out dependencies, and running it.
  ipcMain.handle('plan:read', (_evt, projectId: string) => {
    const project = projectById(projectId)
    const file = project ? findPlan(project.path) : null
    if (!project || !file) return null
    try {
      return { file, text: fs.readFileSync(path.join(project.path, file), 'utf8') }
    } catch {
      return null
    }
  })
  ipcMain.handle('plan:write', async (_evt, a: { projectId: string; file: string; text: string }) => {
    const project = projectById(a.projectId)
    // Only the file findPlan names: the path never comes from the renderer.
    const file = project ? findPlan(project.path) : null
    if (!project || !file) return { ok: false, error: 'This project has no plan.' }
    try {
      fs.writeFileSync(path.join(project.path, file), String(a.text ?? ''))
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    await planRunner?.planEdited(project.id)
    return { ok: true }
  })
  ipcMain.handle('plan:infer', async (_evt, a: { projectId: string; text: string }) => {
    const project = projectById(a.projectId)
    if (!project) return null
    return inferNeeds(workAdapter(), project.path, parsePlan(String(a.text ?? '')))
  })
  ipcMain.handle('planRun:list', () => planRunner?.list() ?? [])
  // Settings, Models: who does each job, whether each company's agent is installed and signed in.
  // Updates: this version, the newest release, and getting it.
  ipcMain.handle('updates:get', () => updates?.get() ?? null)
  ipcMain.handle('updates:check', () => updates?.check() ?? null)
  ipcMain.handle('updates:download', () => updates?.download() ?? null)
  ipcMain.handle('updates:install', () => updates?.install())
  ipcMain.handle('updates:auto', (_evt, on: boolean) => updates?.setAuto(Boolean(on)) ?? null)

  // Settings, Privacy: what Agent Ship sends beyond the chosen AI company, each one a switch (PRIVACY.md).
  ipcMain.handle('privacy:get', () => privacy())
  ipcMain.handle('privacy:set', (_evt, patch: unknown): { settings: PrivacySettings; error?: string } => {
    const before = privacy().liveHook
    const settings = savePrivacy(privacyFile(), patch)
    if (settings.liveHook === before || process.env.AGENT_SHIP_SKIP_HOOKS) return { settings }
    if (settings.liveHook) {
      ensureHooksInstalled()
      return { settings }
    }
    const r = uninstallHooks()
    return r.ok ? { settings } : { settings, error: 'Your Claude Code settings file could not be read, so the hook was left in it. Remove the agent-ship entries from ~/.claude/settings.json by hand.' }
  })
  ipcMain.handle('models:get', () => models())
  // The models a company offers this account, where its CLI keeps a list (Codex does).
  ipcMain.handle('models:list', (_evt, id: ProviderId) => (id === 'openai' ? codexModels() : []))
  // Settings, Advanced: changes to config/, saved now and applied on the next start.
  ipcMain.handle('config:saved', () => savedOverrides())
  ipcMain.handle('config:save', (_evt, raw: unknown) => saveOverrides(raw))
  // Restart to apply them: runs in progress are suspended first (before-quit) and can be resumed.
  ipcMain.handle('app:mute', (_evt, muted: unknown) => {
    mainWindow?.webContents.setAudioMuted(muted === true)
  })

  // Talking instead of typing: the speech model, downloaded only when asked for.
  let voiceDownload: AbortController | null = null
  // live: the person talks English, so the live-caption model is wanted too.
  ipcMain.handle('voice:status', (_evt, live: unknown): VoiceState => {
    if (voiceDownload) return { state: 'downloading', done: 0 }
    return voiceState(voiceDir(userDataDir()), live === true)
  })
  ipcMain.handle('voice:download', async (_evt, live: unknown) => {
    if (voiceDownload) return { ok: false, error: 'Already downloading.' }
    voiceDownload = new AbortController()
    const r = await downloadVoice(voiceDir(userDataDir()), live === true, (done) => mainWindow?.webContents.send('voice-progress', done), voiceDownload.signal)
    voiceDownload = null
    return r
  })
  ipcMain.handle('voice:cancel', () => voiceDownload?.abort())
  ipcMain.handle('voice:file', (_evt, name: unknown) => (typeof name === 'string' ? readVoiceFile(voiceDir(userDataDir()), name) : null))
  ipcMain.handle('voice:remove', () => removeVoice(voiceDir(userDataDir())))

  ipcMain.handle('app:relaunch', () => {
    app.relaunch()
    app.quit()
  })
  ipcMain.handle('models:set', (_evt, raw: unknown) => (modelSettings = saveModelSettings(modelsFile(), raw)))
  ipcMain.handle('models:status', async () => providerStatuses({ freshPath: currentPath, claudeAnswered: Boolean(planUsage && Date.now() - planUsage.at < 24 * 3600_000), claude: await checkClaudeSignIn() }))
  // Signing in to Claude from inside the app (signin.ts): Claude's own page opens in the browser.
  ipcMain.handle('signin:state', () => ({ needed: claudeSignedOut, login: claudeLogin.current }))
  ipcMain.handle('signin:check', () => checkClaudeSignIn())
  ipcMain.handle('signin:start', () => claudeLogin.start())
  ipcMain.handle('signin:code', (_evt, code: unknown) => typeof code === 'string' && claudeLogin.sendCode(code))
  ipcMain.handle('signin:cancel', () => claudeLogin.cancel())
  // Only the page the sign-in command itself printed, and only Anthropic's (signInUrl checks the address).
  ipcMain.handle('signin:open', () => {
    const url = claudeLogin.current.url
    if (url) void shell.openExternal(url)
  })
  // Only on the person's click: opens a terminal on that company's own sign-in, or its install.
  ipcMain.handle('models:open', (_evt, a: { id: ProviderId; what: 'signIn' | 'install' }) => openInTerminal(a.id, a.what === 'install' ? 'install' : 'signIn', currentPath))
  ipcMain.handle('usage:wait', () => usageGate?.current() ?? null)
  // What is left of the Codex plan, read from Codex's own logs.
  ipcMain.handle('usage:codex', () => {
    refreshCodexLive()
    return codexUsageNow()
  })
  // The plan's live usage: what the last call reported, read again with a tiny call when it is old.
  ipcMain.handle('usage:plan', () => {
    void probeUsage().catch(() => undefined)
    return planUsage
  })
  ipcMain.handle('planRun:start', async (_evt, a: { projectId: string; base: string; test: string; landVia: 'local' | 'pr'; parallel: number; limitUsd: number; quality?: string; afterBuild?: string; checkGoals?: boolean; mode?: string }) => {
    const project = projectById(a.projectId)
    const file = project ? findPlan(project.path) : null
    if (!planRunner || !project || !file) return { ok: false as const, error: 'This project has no plan.' }
    if (!BRANCH_NAME.test(String(a.base)) || String(a.base).startsWith('-')) return { ok: false as const, error: 'That is not a branch name.' }
    return planRunner.start({ projectId: project.id, planFile: file, base: a.base, test: String(a.test ?? ''), landVia: a.landVia === 'pr' ? 'pr' : 'local', parallel: Number(a.parallel) || 2, limitUsd: Number(a.limitUsd) || 0, quality: parseQuality(a.quality), afterBuild: parseAfterBuild(a.afterBuild, parseQuality(a.quality)), checkGoals: a.checkGoals === true, mode: parseMode(a.mode) })
  })
  // The person picked which suggested fixes to build (none: the plan is done as it stands).
  ipcMain.handle('planRun:reviewFixes', (_evt, a: { projectId: string; picks: unknown }) =>
    planRunner ? planRunner.reviewFixes(String(a?.projectId), Array.isArray(a?.picks) ? a.picks.slice(0, 50) : []) : { ok: false, error: 'Not ready yet.' }
  )
  ipcMain.handle('planRun:stop', (_evt, projectId: string) => planRunner?.stop(String(projectId)))
  ipcMain.handle('planRun:resume', (_evt, projectId: string, limitUsd?: number) => planRunner?.resume(String(projectId), limitUsd === undefined ? undefined : Number(limitUsd)))
  ipcMain.handle('planRun:retry', (_evt, a: { projectId: string; key: string }) => planRunner?.retry(String(a.projectId), String(a.key)))
  // The plan builds again from task 1: any run stops, its progress is dropped, and every task is unticked.
  // A task added on the board joins the plan: a planner places it, the plan documents are committed, and a running plan picks it up.
  ipcMain.handle('plan:addTask', async (_evt, a: { projectId: string; task: string; shot?: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    if (!project || !planFile) return { ok: false, error: 'This project has no plan yet.' }
    let task = String(a.task ?? '').trim().slice(0, 4000)
    if (!task) return { ok: false, error: 'Say what should get done.' }
    // A picture of the part to change goes with the plan, so the builder can look at it.
    const shot = typeof a.shot === 'string' ? /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(a.shot)?.[1] : undefined
    if (shot && shot.length < 4_000_000) {
      const name = `${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')}.png`
      fs.mkdirSync(path.join(project.path, PLANNING_DIR, 'shots'), { recursive: true })
      fs.writeFileSync(path.join(project.path, PLANNING_DIR, 'shots', name), Buffer.from(shot, 'base64'))
      task += `\nA screenshot of it: ${PLANNING_DIR}/shots/${name}`
    }
    const adapter = workAdapter()
    const r = await addToPlan({
      adapter,
      projectPath: project.path,
      planFile,
      task,
      quality: planRunner?.get(project.id)?.quality,
      signal: new AbortController().signal,
      onActivity: (line) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('plan-add-activity', { projectId: project.id, line })
      }
    })
    if (!r.ok) return r
    await commitPaths(project.path, [PLANNING_DIR], r.action === 'added' ? `Plan: add task ${r.id}. ${r.title}` : `Plan: extend task ${r.id}. ${r.title}`)
    if (planRunner?.get(project.id)) await planRunner.planEdited(project.id)
    return r
  })
  // The documents the plan rests on: OVERVIEW holds the knobs and the must-haves, DIRECTION the signature moments.
  ipcMain.handle('plan:docs', (_evt, projectId: string) => {
    const project = projectById(String(projectId))
    if (!project) return null
    const read = (rel: string): string => {
      try {
        return fs.readFileSync(path.join(project.path, rel), 'utf8')
      } catch {
        return ''
      }
    }
    return { overview: read(OVERVIEW_FILE), direction: read(DIRECTION_FILE) }
  })
  // A goal dropped on the goal board: struck through where it is written, and its own tasks that have not started leave the plan.
  ipcMain.handle('plan:dropGoal', async (_evt, a: { projectId: string; goal: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    const goal = String(a.goal ?? '')
    if (!project || !planFile) return { ok: false, error: 'This project has no plan.' }
    if (!/^[MD]\d{1,3}$/.test(goal)) return { ok: false, error: 'Unknown goal.' }
    const read = (rel: string): string => {
      try {
        return fs.readFileSync(path.join(project.path, rel), 'utf8')
      } catch {
        return ''
      }
    }
    const started = new Set((planRunner?.get(project.id)?.tasks ?? []).filter((t) => ['running', 'landing', 'landed'].includes(t.status)).map((t) => t.id))
    const before = { overview: read(OVERVIEW_FILE), direction: read(DIRECTION_FILE), plan: read(planFile) }
    const r = dropGoal(before, goal, started)
    try {
      if (r.overview !== before.overview) fs.writeFileSync(path.join(project.path, OVERVIEW_FILE), r.overview)
      if (r.direction !== before.direction) fs.writeFileSync(path.join(project.path, DIRECTION_FILE), r.direction)
      if (r.plan !== before.plan) fs.writeFileSync(path.join(project.path, planFile), r.plan)
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    await commitPaths(project.path, [PLANNING_DIR, planFile], `Plan: drop ${goal}`)
    if (planRunner?.get(project.id)) await planRunner.planEdited(project.id)
    return { ok: true, removed: r.removed }
  })
  // The person looked at a built taste goal: kept as it is (said so in the plan documents), or what to change, as a fix task for that goal.
  // A builder's guess, settled by the person. Keep: written down as their decision, free. Another choice: written down
  // too, with one small fix task for the goal its task serves, built with the rest of the plan.
  ipcMain.handle('plan:settleGuess', (_evt, a: { projectId: string; key: string; index: number; choice: string }) => settleOneGuess(String(a.projectId), String(a.key), Number(a.index), String(a.choice ?? '')))
  // Every goal checked now, in the running app, against the person's words: one look, asked for by the person.
  ipcMain.handle('plan:checkGoalsNow', (_evt, projectId: string) => (planRunner ? planRunner.checkGoalsNow(String(projectId)) : { ok: false, error: 'Not ready yet.' }))
  // Hands-on: the person lands a task that was built and reviewed.
  ipcMain.handle('planRun:approveLanding', (_evt, a: { projectId: string; key: string }) => planRunner?.approveLanding(String(a.projectId), String(a.key)) ?? false)
  ipcMain.handle('plan:judgeGoal', async (_evt, a: { projectId: string; goal: string; keep: boolean; words?: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    const goal = String(a.goal ?? '')
    if (!project || !planFile) return { ok: false, error: 'This project has no plan.' }
    if (!/^[MD]\d{1,3}$/.test(goal)) return { ok: false, error: 'Unknown goal.' }
    const rel = goal.startsWith('D') ? DIRECTION_FILE : OVERVIEW_FILE
    try {
      if (a.keep === true) {
        const file = path.join(project.path, rel)
        const before = fs.readFileSync(file, 'utf8')
        const after = markKept(before, goal)
        if (after !== before) fs.writeFileSync(file, after)
        await commitPaths(project.path, [PLANNING_DIR], `Plan: ${goal} kept as built`)
        return { ok: true }
      }
      const words = String(a.words ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000)
      if (!words) return { ok: false, error: 'Say what should change.' }
      const file = path.join(project.path, planFile)
      const title = words.split(/(?<=[.!?])\s/)[0].replace(/[.!?]+$/, '').slice(0, 80)
      const added = addTask(fs.readFileSync(file, 'utf8'), title, `The person looks at it and it is what they asked for: ${words}`, [], {
        detail: `The person looked at the built app and asked for this change: "${words}"`,
        inApp: words,
        kind: 'polish',
        size: 'S',
        covers: [goal]
      })
      fs.writeFileSync(file, added.text)
      await commitPaths(project.path, [PLANNING_DIR, planFile], `Plan: change ${goal}. ${title}`)
      if (planRunner?.get(project.id)) await planRunner.planEdited(project.id)
      return { ok: true, added: added.id }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })
  // Something new the person wants: it becomes the last must-have, and a planner adds the task that delivers it.
  ipcMain.handle('plan:addGoal', async (_evt, a: { projectId: string; text: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    if (!project || !planFile) return { ok: false, error: 'This project has no plan yet.' }
    const text = String(a.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
    if (!text) return { ok: false, error: 'Say what you want.' }
    const file = path.join(project.path, OVERVIEW_FILE)
    let overview = ''
    try {
      overview = fs.readFileSync(file, 'utf8')
    } catch {
      return { ok: false, error: `${OVERVIEW_FILE} could not be read.` }
    }
    const added = addMustHave(overview, text)
    fs.writeFileSync(file, added.text)
    const r = await addToPlan({
      adapter: workAdapter(),
      projectPath: project.path,
      planFile,
      task: `A new must-have, ${added.id} in ${OVERVIEW_FILE}: "${text}". Add the task that delivers it. Its Covers line is ${added.id} alone.`,
      quality: planRunner?.get(project.id)?.quality,
      signal: new AbortController().signal,
      onActivity: (line) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('plan-add-activity', { projectId: project.id, line })
      }
    })
    // Without a task for it, the goal is not written either: the person can try again.
    if (!r.ok) {
      fs.writeFileSync(file, overview)
      return r
    }
    await commitPaths(project.path, [PLANNING_DIR, planFile], `Plan: add ${added.id}. ${text.slice(0, 60)}`)
    if (planRunner?.get(project.id)) await planRunner.planEdited(project.id)
    return { ...r, goal: added.id }
  })
  // A knob flipped on the plan map: the choice is written, a planner makes the plan match, and the documents are committed.
  // A guessed decision the person confirms as it is: marked theirs, free, and nothing in the plan changes.
  ipcMain.handle('plan:keepKnob', async (_evt, a: { projectId: string; knob: string }) => {
    const project = projectById(String(a.projectId))
    if (!project) return { ok: false, error: 'Unknown project.' }
    const file = path.join(project.path, OVERVIEW_FILE)
    if (!fs.existsSync(file)) return { ok: false, error: 'This project has no plan yet.' }
    const before = fs.readFileSync(file, 'utf8')
    const knob = parseKnobs(before).find((k) => k.id === String(a.knob ?? '').toUpperCase())
    if (!knob) return { ok: false, error: 'That decision is not in the plan.' }
    const after = setKnob(before, knob.id, knob.value, { settle: true }).text
    if (after === before) return { ok: true }
    fs.writeFileSync(file, after)
    // Before the plan is approved, approving commits it with the rest of the plan.
    if (planRunner?.get(project.id)) await commitPaths(project.path, [OVERVIEW_FILE], `Plan: ${knob.id} ${knob.name}: ${knob.value} (yours)`)
    return { ok: true }
  })
  ipcMain.handle('plan:flipKnob', async (_evt, a: { projectId: string; knob: string; value: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    if (!project || !planFile) return { ok: false, error: 'This project has no plan yet.' }
    const live = planRunner?.get(project.id)
    if (live && (live.status === 'running' || live.status === 'blocked')) return { ok: false, error: 'Stop the plan first: it is building.' }
    const adapter = workAdapter()
    const r = await flipKnob({
      adapter,
      projectPath: project.path,
      planFile,
      knob: String(a.knob ?? '').slice(0, 10),
      value: String(a.value ?? '').slice(0, 200),
      quality: live?.quality,
      signal: new AbortController().signal,
      onActivity: (line) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('plan-add-activity', { projectId: project.id, line })
      }
    })
    if (!r.ok) return r
    await commitPaths(project.path, [PLANNING_DIR], `Plan: ${r.changes.map((c) => `${c.name} is now ${c.to}`).join(', ')}`)
    if (live) await planRunner?.planEdited(project.id)
    return r
  })
  // The live preview: the project's own app, running here, with X-ray. Only the project id crosses IPC.
  ipcMain.handle('preview:start', async (_evt, projectId: string) => {
    const project = projectById(String(projectId))
    if (!project) return { ok: false, error: 'Unknown project.' }
    return startPreview(project.id, project.path)
  })
  ipcMain.handle('preview:stop', (_evt, projectId: string) => stopPreview(String(projectId)))
  // An app Agent Ship cannot start by itself: an agent reads the project and writes .agentship/run.json. The
  // window asks the person first, since it uses some of their Claude usage.
  ipcMain.handle('preview:workOut', async (_evt, a: { projectId: string; failure?: string }) => {
    const project = projectById(String(a.projectId))
    if (!project) return { ok: false, error: 'Unknown project.' }
    stopPreview(project.id, 0)
    const plan = howToRun(project.path)
    const adapter = workAdapter()
    return workOutRecipe({ adapter, projectPath: project.path, failure: String(a.failure ?? ''), tried: plan.kind === 'recipe' ? plan.recipe : undefined, signal: new AbortController().signal })
  })
  // The recipe as a file the person can change: written from what Agent Ship worked out, when there is none yet.
  ipcMain.handle('preview:editRecipe', async (_evt, projectId: string) => {
    const project = projectById(String(projectId))
    if (!project) return { ok: false, error: 'Unknown project.' }
    const file = path.join(project.path, RECIPE_FILE)
    if (!fs.existsSync(file)) {
      const plan = howToRun(project.path)
      const recipe = plan.kind === 'recipe' ? plan.recipe : { name: 'Custom', command: 'npm run dev', env: { PORT: '{port}' } }
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `${JSON.stringify(recipe, null, 2)}\n`)
    }
    const failed = await shell.openPath(file)
    return failed ? { ok: false, error: failed } : { ok: true, path: RECIPE_FILE }
  })
  // A picture of the part the person picked, cut from the window: the agent that changes it gets to see it.
  ipcMain.handle('preview:shot', async (_evt, r: { x: number; y: number; width: number; height: number }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return null
    const [w, h] = mainWindow.getContentSize()
    const x = Math.max(0, Math.floor(Number(r?.x) || 0))
    const y = Math.max(0, Math.floor(Number(r?.y) || 0))
    const width = Math.min(w - x, Math.ceil(Number(r?.width) || 0))
    const height = Math.min(h - y, Math.ceil(Number(r?.height) || 0))
    if (width < 4 || height < 4) return null
    let img = await mainWindow.webContents.capturePage({ x, y, width, height })
    if (img.getSize().width > 900) img = img.resize({ width: 900 })
    return img.toDataURL()
  })
  // A running preview that stops by itself (the app crashed) says so, instead of leaving a dead frame.
  onPreviewExit((projectId, reason) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('preview-exit', { projectId, reason })
  })
  onPreviewProgress((projectId, line) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('preview-progress', { projectId, line })
  })
  // Which plan tasks wrote these lines of a file, as git's history says.
  ipcMain.handle('xray:lines', async (_evt, a: { projectId: string; file: string; lines: number[] }) => {
    const project = projectById(String(a.projectId))
    if (!project) return {}
    const lines = (Array.isArray(a.lines) ? a.lines : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 2000)
    // Landings from before task numbers were written are found by their branch, from this plan's run.
    const branches: Record<string, string[]> = {}
    const run = planRunner?.get(project.id)
    for (const t of run?.tasks ?? []) if (t.branch) branches[t.branch] = [t.id, ...run!.tasks.filter((x) => x.groupOf === t.key).map((x) => x.id)]
    return tasksForLines(project.path, String(a.file ?? ''), lines, branches)
  })
  // Where a part X-ray could not tag is written, from what the page knows about it.
  ipcMain.handle('xray:find', async (_evt, a: { projectId: string; probe: unknown }) => {
    const project = projectById(String(a.projectId))
    const probe = cleanProbe(a.probe)
    if (!project || !probe) return null
    return findSource(project.path, probe)
  })
  // The same for many parts at once: every part of a page, when X-ray turns on in an app it could not tag.
  ipcMain.handle('xray:findMany', async (_evt, a: { projectId: string; probes: unknown[] }) => {
    const project = projectById(String(a.projectId))
    const probes = (Array.isArray(a.probes) ? a.probes : []).slice(0, 500).map(cleanProbe)
    if (!project) return probes.map(() => null)
    const ok = probes.filter((p): p is NonNullable<typeof p> => p !== null)
    const found = await findSources(project.path, ok)
    let k = 0
    return probes.map((p) => (p ? found[k++] : null))
  })
  ipcMain.handle('planRun:startOver', (_evt, projectId: string) => {
    const project = projectById(String(projectId))
    if (!project) return false
    planRunner?.forget(project.id)
    return untickPlan(project.path)
  })
  ipcMain.handle('github:access', async (_evt, projectId: string) => {
    const project = projectById(projectId)
    return project ? githubAccess(project.path) : { ok: false as const, code: 'no-remote' as const, reason: 'Unknown project.' }
  })
  // Only on the person's click, in the map's Land-through-GitHub panel.
  ipcMain.handle('github:createRepo', async (_evt, a: { projectId: string; name: string }) => {
    const project = projectById(a.projectId)
    return project ? createPrivateRepo(project.path, String(a.name ?? '')) : { ok: false as const, error: 'Unknown project.' }
  })

  // The planning interview: one resumed Claude session per interview. Only
  // the project id crosses IPC; the path is looked up here.
  ipcMain.handle('interview:start', async (_evt, a: { projectId: string; idea: string }) => {
    const project = projectById(a.projectId)
    if (!project) return null
    interviews ??= new InterviewManager(workAdapter(), {
      onActivity: (id, line) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('interview-activity', { id, line })
      }
    })
    return interviews.start({ projectId: project.id, projectPath: project.path, projectName: project.name, idea: String(a.idea ?? '').slice(0, 20_000) })
  })
  ipcMain.handle('interview:answer', (_evt, a: { id: string; text: string }) => interviews?.answer(String(a.id), String(a.text ?? '')) ?? null)
  ipcMain.handle('interview:finish', (_evt, id: string) => interviews?.finish(String(id)) ?? null)
  ipcMain.handle('interview:settle', (_evt, a: { id: string; changes: unknown }) => interviews?.settleAssumptions(String(a?.id), parseChanges(a?.changes)) ?? null)
  ipcMain.handle('interview:edit', (_evt, a: { id: string; key: string; text: string }) => interviews?.edit(String(a.id), String(a.key), String(a.text ?? '')) ?? null)
  ipcMain.handle('interview:cancel', (_evt, id: string) => interviews?.cancel(String(id)) ?? null)
  ipcMain.handle('interview:preview', (_evt, id: string) => interviews?.preview(String(id)) ?? null)
  ipcMain.handle('interview:write', (_evt, a: { id: string; overwrite: boolean }) => interviews?.write(String(a.id), a.overwrite === true) ?? { ok: false, error: 'That interview is gone.' })

  ipcMain.handle('runs:cancel', (_evt, runId: string) => engine?.cancel(runId) ?? false)
  // Only the run id crosses IPC; what resumes is the engine's own recorded log.
  ipcMain.handle('runs:resume', async (_evt, runId: string) => {
    if (!engine || !runStore) return { ok: false, error: 'The run engine is not ready.' }
    return engine.resume(runStore.read(String(runId)))
  })
  ipcMain.handle('runs:decide', (_evt, a: { runId: string; approve: boolean; note: string }) =>
    engine?.decide(a.runId, a.approve, String(a.note ?? '').slice(0, 2_000)) ?? false
  )
  ipcMain.handle('git:branchSummary', (_evt, a: { cwd: string; base: string; branch: string }) =>
    diffSummary(a.cwd, a.base, a.branch)
  )

  // The renderer's error boundary reports here so a crash leaves a trace.
  ipcMain.handle('log:error', (_evt, message: string) => {
    log.error('renderer', String(message).slice(0, 8_000))
    return logPath()
  })

  ipcMain.handle('sessions:list', () => listSessions())
  ipcMain.handle('sessions:running', () => listRunningAgents())
  ipcMain.handle('usage:weekly', () => weeklyUsage())

  ipcMain.handle('sessions:hidden', () => shipyard.loadHidden(userDataDir()))
  ipcMain.handle('sessions:setHidden', (_evt, ids: string[]) =>
    shipyard.setHidden(userDataDir(), ids)
  )

  // The Live tab: what a session is doing, and the person taking the wheel.
  ipcMain.handle('mind:read', (_evt, sessionId: string) => {
    const id = String(sessionId)
    // A Codex step: its own log, read into the same view.
    const thread = codexAdapter().threadOf(id)
    return thread ? readCodexMind(id, thread) : readMind(id)
  })
  ipcMain.handle('control:state', () => control.snapshot())
  ipcMain.handle('control:act', (_evt, a: { sessionId: string; action: ControlAction }) => {
    const id = String(a?.sessionId ?? '')
    if (!/^[\w-]{1,100}$/.test(id) || !isControlAction(a?.action)) return false
    // A Codex step has no hook to steer it by: Stop stops the run it is a step of; nothing else applies.
    if (codexAdapter().owns(id)) {
      const runId = runOfSession.get(id)
      return a.action.kind === 'stop' && runId ? (engine?.cancel(runId) ?? false) : false
    }
    return control.act(id, a.action)
  })

  ipcMain.handle('agent:open', (_evt, sessionId: string) => openSession(sessionId))
  ipcMain.handle('agent:stop', (_evt, pid: number) => stopAgent(pid))

  ipcMain.handle('git:state', (_evt, cwd: string) => gitState(cwd))
  ipcMain.handle('git:unmergedBranches', (_evt, cwd: string) => unmergedBranches(cwd))

  ipcMain.handle('agent:spawn', (_evt, a: { projectPath: string; role: string; task: string }) =>
    spawnAgent(a.projectPath, a.role, a.task)
  )
  ipcMain.handle('agent:resume', (_evt, a: { sessionId: string; cwd: string; task: string }) =>
    resumeSession(a.sessionId, a.cwd, a.task)
  )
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
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('usage-wait', wait)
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
      const r = await startPreview(id, cwd)
      if (!r.ok) {
        stopPreview(id, 0)
        return { error: r.error }
      }
      const onAbort = (): void => stopPreview(id, 0)
      signal.addEventListener('abort', onAbort, { once: true })
      return {
        url: r.url,
        stop: () => {
          signal.removeEventListener('abort', onAbort)
          stopPreview(id, 0)
        }
      }
    },
    brainDir: fs.existsSync(path.join(brainDir, '.claude-plugin', 'plugin.json')) ? brainDir : undefined,
    worktreeRoot: worktreeRootFor(userDataDir()),
    emit: (event) => {
      runStore?.append(event)
      if (event.type === 'node.started' && event.sessionId) runOfSession.set(event.sessionId, event.runId)
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('run-event', event)
      notifyIfNeeded(event)
      planRunner?.onEvent(event)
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
    recordPr: (rec) => void recordPr(userDataDir(), rec),
    onGuesses: (projectId, key) => void answerGuessesFromPicks(projectId, key),
    emit: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('plan-state', state)
    }
  })

  // Test seam: a local update server in place of GitHub, so the whole download can be tried.
  const feed = process.env.AGENT_SHIP_UPDATE_URL
  let fed = false
  updates = new UpdateManager({
    current: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform,
    settingsFile: path.join(userDataDir(), 'updates.json'),
    emit: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-state', state)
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
  registerIpcHandlers()

  // Local-only HTTP server. The hook bridge POSTs agent events here. Nothing
  // outbound, nothing authenticated - this only relays JSON that Claude Code
  // already writes locally.
  // A paused session's hook is held open; remember which hold each request is,
  // so a hook that gives up (killed, timed out) releases the right one.
  const held = new WeakMap<AgentEvent, number>()
  startServer(
    (event: AgentEvent) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('agent-event', event)
      }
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
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('control-state', control.snapshot())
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
