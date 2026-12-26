import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { pollWhileVisible } from '../lib/poll'
import type { BranchInfo, FlowSummary, GitState } from '../../../preload'
import { deriveBoard, sessionActivity, type BranchLite, type BoardModel, type SessionLite } from '../../../shared/board'
import type { World } from '../lib/useAgentWorld'
import { useWorld } from '../lib/world'
import { useRuns } from '../runs/RunsProvider'
import { useHandledByHand } from './usePendingMemory'
import type { PlanRunState } from '../../../shared/plan/planRun'
import type { Room } from '../types'

const POLL_MS = 30_000

export interface BoardData {
  world: World
  model: BoardModel
  rooms: Room[]
  gitByRoom: Map<string, GitState>
  branchesByRoom: Map<string, BranchInfo[]>
  flowsByRoom: Map<string, FlowSummary[]>
  plans: PlanRunState[]
  refreshRoom: (roomId: string) => Promise<void>
  /** Drops a forgotten project's plan from what is shown. */
  dropPlan: (projectId: string) => void
}

/**
 * Everything the Board needs, joined together: the ad-hoc sessions Claude Code
 * knows about, the runs the engine owns, and per-project git and flow state.
 * The join itself lives in shared/board.ts (pure, tested); this hook only
 * gathers the inputs.
 */
export function useBoardData(active: boolean): BoardData {
  const world = useWorld()
  const { runs, acknowledged } = useRuns()
  const { rooms, agents } = world
  const handledAt = useHandledByHand(agents, runs)

  const [gitByRoom, setGit] = useState<Map<string, GitState>>(new Map())
  const [branchesByRoom, setBranches] = useState<Map<string, BranchInfo[]>>(new Map())
  const [flowsByRoom, setFlows] = useState<Map<string, FlowSummary[]>>(new Map())
  const [plans, setPlans] = useState<PlanRunState[]>([])
  useEffect(() => {
    void window.agentShip.listPlanRuns().then(setPlans).catch(() => undefined)
    return window.agentShip.onPlanState((state) => setPlans((prev) => [...prev.filter((p) => p.projectId !== state.projectId), state]))
  }, [])

  const roomsRef = useRef(rooms)
  roomsRef.current = rooms

  const refreshRoom = useCallback(async (roomId: string) => {
    const room = roomsRef.current.find((r) => r.id === roomId)
    if (!room) return
    const [git, branches, flows] = await Promise.all([
      window.agentShip.gitState(room.path).catch(() => null),
      window.agentShip.unmergedBranches(room.path).catch(() => [] as BranchInfo[]),
      room.ephemeral ? Promise.resolve([] as FlowSummary[]) : window.agentShip.listFlows(room.id).catch(() => [] as FlowSummary[])
    ])
    // Most looks find nothing new: keep the same map then, so the board is not drawn again for nothing.
    const put = <T,>(value: T) => (prev: Map<string, T>): Map<string, T> => (JSON.stringify(prev.get(roomId)) === JSON.stringify(value) ? prev : new Map(prev).set(roomId, value))
    if (git) setGit(put(git))
    setBranches(put(branches))
    setFlows(put(flows))
  }, [])

  // Poll every project on the floor, not only ones with agents: an idle repo
  // with a finished branch is exactly the thing worth surfacing.
  const roomKey = useMemo(() => rooms.map((r) => r.id).sort().join('|'), [rooms])
  useEffect(() => {
    if (!active) return
    let cancelled = false
    const all = async (): Promise<void> => {
      for (const id of roomKey.split('|').filter(Boolean)) {
        if (cancelled) return
        await refreshRoom(id)
      }
    }
    void all()
    const stop = pollWhileVisible(() => void all(), POLL_MS)
    return () => {
      cancelled = true
      stop()
    }
  }, [active, roomKey, refreshRoom])

  // A run finishing changes branches and verification; look again right away.
  const finishedKey = runs.filter((r) => !['running', 'awaiting'].includes(r.status)).length
  // A pull request merging is not a run finishing: look again at that project alone.
  const landedKey = plans.map((p) => `${p.projectId}=${p.tasks.filter((t) => t.status === 'landed').length}`).join('|')
  const planRooms = useRef<string>('')
  useEffect(() => {
    if (!active) return
    const before = new Set(planRooms.current.split('|'))
    planRooms.current = landedKey
    for (const entry of landedKey.split('|')) if (entry && !before.has(entry)) void refreshRoom(entry.split('=')[0])
  }, [active, landedKey, refreshRoom])
  useEffect(() => {
    if (!active) return
    for (const r of rooms) void refreshRoom(r.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishedKey])

  const model = useMemo(() => {
    const now = Date.now()
    const sessions: SessionLite[] = agents.map((a) => {
      const act = sessionActivity({
        status: a.procStatus,
        state: a.procState,
        waitingFor: a.waitingFor,
        lastHookAt: a.lastHookAt,
        lastHookEvent: a.lastHookEvent,
        now
      })
      return {
      sessionId: a.sessionId,
      name: a.name,
      role: a.role,
      task: a.task,
      status: a.status,
      projectId: a.roomId,
      live: a.live,
      working: a.live && act.working,
      needsInput: a.live && act.needsInput,
      waitingFor: act.waitingFor,
      lastActive: a.lastActive,
      cwd: a.cwd,
      dirtyFiles: a.dirtyFiles,
      aheadCommits: a.aheadCommits,
      handledAt: handledAt[a.sessionId],
      branch: a.branch,
      contextTokens: a.contextTokens,
      contextLimit: a.contextLimit,
      pid: a.pid
      }
    })
    const branches: BranchLite[] = []
    for (const [projectId, list] of branchesByRoom) {
      for (const b of list) branches.push({ projectId, branch: b.branch, ahead: b.ahead, lastCommitAt: b.lastCommitAt, subject: b.subject })
    }
    // Only projects still on the Board: a removed project's runs and plan are not its business any more.
    return deriveBoard({ now, runs, sessions, branches, acknowledged, plans, projects: new Set(rooms.map((r) => r.id)) })
    // `world` ticks every 15s, which keeps relative ages honest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, runs, branchesByRoom, acknowledged, world, handledAt, plans, rooms])

  const dropPlan = useCallback((projectId: string) => setPlans((prev) => prev.filter((p) => p.projectId !== projectId)), [])

  return { world, model, rooms, gitByRoom, branchesByRoom, flowsByRoom, plans, refreshRoom, dropPlan }
}
