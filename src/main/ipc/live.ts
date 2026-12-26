import { ipcMain } from 'electron'
import { listRunningAgents, openSession, resumeSession, spawnAgent, stopAgent } from '../live/agents'
import { gitState, unmergedBranches } from '../projects/git'
import * as shipyard from '../projects/projects'
import { listSessions, readMind } from '../live/transcripts'
import { readCodexMind } from '../live/codexLogs'
import type { ControlAction } from '../../shared/live/mind'
import type { AppContext } from '../appContext'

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

/** The Live tab: the Claude Code sessions on this machine, what each is doing, and the person taking the wheel. */
export function registerLive(ctx: AppContext): void {
  const { control, runOfSession, userDataDir, codexAdapter } = ctx
  ipcMain.handle('sessions:list', () => listSessions())
  ipcMain.handle('sessions:running', () => listRunningAgents())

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
      return a.action.kind === 'stop' && runId ? (ctx.engine?.cancel(runId) ?? false) : false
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
