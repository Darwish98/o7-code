import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { pollWhileVisible } from '../lib/poll'
import { LANES, type Lane, type WorkItem } from '../../../shared/board'
import { slugify } from '../../../shared/flows/blueprint'
import { isBuiltInFlow, LAND_FLOW, PATTERNS, PLAN_FLOW, PLAN_QA_FLOW, PLAN_TASK_FLOW } from '../../../shared/flows/patterns'
import { prDraft } from '../../../shared/plan/receipt'
import { formatUsd, isActive } from '../../../shared/flows/runs'
import { Icon } from '../components/Icon'
import { Pip } from '../components/Pip'
import { goalCount, nextMove, type RailFacts, type RailProject } from '../../../shared/rail'
import { isYourCall } from '../../../shared/plan/goalBoard'
import { TaskDialog, type TaskDialogSpec } from '../components/TaskDialog'
import { useNav, type BoardScreen } from '../nav'
import { useRuns } from '../runs/RunsProvider'
import type { Room } from '../types'
import { WorkCard, type BoardActions } from './Cards'
import { CommitLandDialog, type CommitLandTarget } from './CommitLandDialog'
import { Drawer } from './Drawer'
import { LandAllDialog, type LandAllItem } from './LandAllDialog'
import { LandDialog, type LandTarget } from './LandDialog'
import { NewTaskDialog } from './NewTaskDialog'
import { PlanMap } from '../plan/PlanMap'
import { canContinue, statusLine } from '../../../shared/plan/planRun'
import { PlanSetupDialog, type PlanSetupTarget } from '../plan/PlanSetupDialog'
import { RemoveProjectDialog } from './RemoveProjectDialog'
import { SetupCheck } from './SetupCheck'
import { useBoardData } from './useBoardData'
import { COVERS, GoalBoard } from './GoalBoard'
import { useGoals } from './useGoals'
import { Journey } from '../plan/Journey'
import { PreviewScreen } from '../preview/PreviewScreen'
import { LaunchScreen } from '../launch/LaunchScreen'
import { journeyOf, type JourneyStep, STEP_LABEL } from '../../../shared/plan/journey'

const LANE_META: Record<Lane, { title: string; blurb: string; empty: string }> = {
  needs: { title: 'Needs you', blurb: 'Blocked on a person, or failed', empty: 'All clear' },
  planned: { title: 'Planned', blurb: 'Tasks of an approved plan, not started yet', empty: '' },
  running: { title: 'Building', blurb: 'Agents at work, nothing needed from you', empty: 'Nothing building' },
  ready: { title: 'Ready to ship', blurb: 'Built and tested, waiting to be shipped into your project', empty: 'Nothing waiting' },
  done: { title: 'Shipped', blurb: 'Finished work, newest first', empty: 'Nothing shipped yet' }
}

/** The starter flows offered to a project that has none: a general supervisor
 *  and the gated build pipeline. */

const AUTOPILOT_PATTERN = PATTERNS[4]
const AUTOPILOT_SLUG = slugify(AUTOPILOT_PATTERN.name)

const norm = (p: string): string => p.replace(/[\\/]+/g, '/').toLowerCase()

/** Typing in a field, or a dialog is open: the board's shortcuts stay out of the way. */
function typingOrModal(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return true
  return Boolean(document.querySelector(COVERS))
}

export function Board({
  active,
  onFacts,
  onScreen
}: {
  active: boolean
  /** What the rail shows: the counts, the next move, and the project in view with its goals. */
  onFacts?: (f: RailFacts) => void
  /** The full screen open over the board, for the rail. */
  onScreen?: (s: BoardScreen) => void
}): JSX.Element {
  const data = useBoardData(active)
  const { world, model, rooms, gitByRoom, plans, dropPlan } = data
  const nav = useNav()
  const { runs, acknowledge, cancel, forget } = useRuns()
  /** The project whose Remove was pressed: asked whether to keep or forget its history. */
  const [removing, setRemoving] = useState<Room | null>(null)

  const [project, setProject] = useState<'all' | string>('all')
  /** Your goals with their tasks (the default), or every card by stage. Remembered. */
  const [view, setView] = useState<'goal' | 'stage'>(() => {
    try {
      return localStorage.getItem('agentship.boardView') === 'stage' ? 'stage' : 'goal'
    } catch {
      return 'goal'
    }
  })
  const pickView = (v: 'goal' | 'stage'): void => {
    setView(v)
    try {
      localStorage.setItem('agentship.boardView', v)
    } catch {
      /* not remembered, still switched */
    }
  }
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<TaskDialogSpec | null>(null)
  /** New task, open: for a given project, and as a new goal when asked from the goal board. */
  const [newTask, setNewTask] = useState<{ projectId?: string; goal?: boolean; words?: string } | null>(null)
  /** Bumped when New task changed a plan, so the goal board reads it again. */
  const [planTouched, setPlanTouched] = useState(0)
  const [showStale, setShowStale] = useState(false)
  const [landing, setLanding] = useState<LandTarget | null>(null)
  const [committing, setCommitting] = useState<CommitLandTarget | null>(null)
  const [landingAll, setLandingAll] = useState<LandAllItem[] | null>(null)
  const [planSetup, setPlanSetup] = useState<PlanSetupTarget | null>(null)
  const [planMap, setPlanMap] = useState<string | null>(null)
  /** The project whose app is open in App, on its own screen. */
  const [previewOf, setPreviewOf] = useState<string | null>(null)
  /** The project whose Launch screen is open. */
  const [launchOf, setLaunchOf] = useState<string | null>(null)
  /** A goal asked for from the rail. */
  const [showGoal, setShowGoal] = useState<{ projectId: string; goal: string; nonce: number } | null>(null)
  /** Which projects have a plan: where each one is on its journey. */
  const [hasPlan, setHasPlan] = useState<Map<string, boolean>>(new Map())
  // An empty project is asked what it should become, once per session.
  const offeredPlan = useRef(new Set<string>())
  const search = useRef<HTMLInputElement>(null)

  const roomById = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms])

  /** Back to the board: every full screen over it closes. */
  const closeScreens = useCallback(() => {
    setPlanMap(null)
    setPreviewOf(null)
    setPlanSetup(null)
    setLaunchOf(null)
  }, [])

  const visible = useCallback(
    (it: WorkItem): boolean => {
      if (project !== 'all' && it.projectId !== project) return false
      const q = query.trim().toLowerCase()
      if (!q) return true
      const hay = [it.title, it.subtitle, it.branch?.branch, it.session?.branch, it.session?.task, roomById.get(it.projectId)?.name, ...it.reasons]
      return hay.some((h) => h?.toLowerCase().includes(q))
    },
    [project, query, roomById]
  )

  const lanes = useMemo(() => {
    const out = {} as Record<Lane, WorkItem[]>
    for (const l of LANES) {
      const all = model.byLane[l].filter(visible)
      out[l] = l === 'ready' && !showStale ? all.filter((i) => !i.stale) : all
    }
    return out
  }, [model, visible, showStale])

  const staleCount = useMemo(() => model.byLane.ready.filter(visible).filter((i) => i.stale).length, [model, visible])

  const selected = useMemo(() => model.items.find((i) => i.id === selectedId) ?? null, [model, selectedId])

  /** What "Land all" would land: every landable item currently shown, in the
   *  same order as the lane. A discovered-but-unregistered project needs a
   *  one-off "+ Add to Agent Ship" first, so it is left out of the batch. */
  const landAllTargets = useCallback(
    (visibleReady: WorkItem[]): LandAllItem[] =>
      visibleReady.flatMap((item): LandAllItem[] => {
        const room = roomById.get(item.projectId)
        if (!room || room.ephemeral) return []
        if (item.kind === 'branch' && item.branch) {
          return [{ key: item.id, projectId: item.projectId, projectName: room.name, kind: 'branch', title: item.branch.branch, branch: item.branch.branch }]
        }
        if (item.kind === 'session' && item.session) {
          return [
            {
              key: item.id,
              projectId: item.projectId,
              projectName: room.name,
              kind: 'session',
              title: item.session.name,
              cwd: item.session.cwd,
              sessionId: item.session.sessionId,
              sessionName: item.session.name
            }
          ]
        }
        return []
      }),
    [roomById]
  )

  /** A folder only discovered from Claude sessions becomes a project before it
   *  can run anything; that needs a real git repository. */
  const registered = useCallback(
    async (room: Room, what: string): Promise<string | null> => {
      if (!room.ephemeral) return room.id
      const added = (await window.agentShip.addProjectPath(room.path)).find((p) => norm(p.path) === norm(room.path))
      if (!added) {
        setDialog({
          title: `Cannot ${what} here`,
          subtitle: room.name,
          warning: [`${room.path} is not a git repository Agent Ship can register.`],
          taskField: false,
          submitLabel: 'Close',
          onSubmit: async () => null
        })
        return null
      }
      await world.refreshProjects()
      return added.id
    },
    [world]
  )

  // --- actions -----------------------------------------------------------------

  const actions = useMemo<BoardActions>(
    () => ({
      select: (id) => {
        // A task with no run yet has nothing to inspect but its place in the plan.
        const planned = /^plan:([^:]+):/.exec(id)
        if (planned) return setPlanMap(planned[1])
        setSelectedId((cur) => (cur === id ? null : id))
      },
      openPlan: (projectId) => {
        closeScreens()
        setPlanMap(projectId)
      },
      tryApp: (projectId) => {
        closeScreens()
        setPreviewOf(projectId)
      },
      addWant: (projectId) => setNewTask({ projectId, goal: true }),
      dismiss: (runId) => acknowledge(runId),
      editFlow: (item) => {
        const run = item.run
        if (!run) return
        // A built-in run has no flow file: a plan task is seen on its plan instead.
        if (isBuiltInFlow(run.flowSlug)) return run.flowSlug === PLAN_TASK_FLOW || run.flowSlug === PLAN_QA_FLOW ? setPlanMap(run.projectId) : undefined
        const failed = Object.entries(run.nodes).find(([, n]) => n.state === 'failed')?.[0]
        nav.openFlow(run.projectId, run.flowSlug, failed)
      },
      rerun: (item) => {
        const run = item.run
        if (!run || run.flowSlug === LAND_FLOW || run.flowSlug === PLAN_FLOW) return
        acknowledge(run.runId)
        nav.requestRun(run.projectId, run.flowSlug, run.inputs)
      },
      openSession: (sessionId) => void window.agentShip.openSession(sessionId),
      stopOrRemove: (item) => {
        const s = item.session
        if (!s) return
        if (s.live && s.pid) {
          setDialog({
            title: `Stop ${s.name}?`,
            subtitle: `pid ${s.pid}`,
            warning: ['This kills the running Claude Code process.', 'Its transcript is kept, so you can resume it afterwards.'],
            taskField: false,
            submitLabel: 'Stop agent',
            onSubmit: async () => {
              const r = await window.agentShip.stopAgent(s.pid!)
              if (!r.ok) return r.error ?? 'Could not stop the agent.'
              await world.refreshSessions()
              return null
            }
          })
          return
        }
        setDialog({
          title: `Remove ${s.name}?`,
          subtitle: 'Takes this finished session off the board.',
          warning: ["Its transcript is untouched. You can bring it back from the project's list."],
          taskField: false,
          submitLabel: 'Remove',
          onSubmit: async () => {
            await world.hideAgent(s.sessionId)
            return null
          }
        })
      },
      stopRun: (runId) => void cancel(runId),
      watch: (sessionId) => nav.openLive(sessionId),
      landWork: async (item) => {
        const s = item.session
        const room = roomById.get(item.projectId)
        if (!s || !room) return
        const projectId = await registered(room, 'land')
        if (projectId) setCommitting({ projectId, projectName: room.name, cwd: s.cwd, sessionId: s.sessionId, sessionName: s.name })
      },
      land: async (item) => {
        const b = item.branch
        const room = roomById.get(item.projectId)
        if (!b || !room) return
        const projectId = await registered(room, 'land')
        if (!projectId) return
        // The receipt goes into the pull request; the diff size makes it concrete.
        const base = gitByRoom.get(room.id)?.baseBranch
        const change = base ? await window.agentShip.branchSummary(room.path, base, b.branch).catch(() => undefined) : undefined
        setLanding({ projectId, projectName: room.name, branch: b.branch, draft: prDraft(item, change) })
      }
    }),
    [acknowledge, cancel, nav, roomById, registered, world, gitByRoom, closeScreens]
  )

  // Branches that have a pull request opened from here, so their cards say so.
  const [prs, setPrs] = useState<Map<string, { url: string; number: number | null }>>(new Map())
  useEffect(() => {
    if (!active) return
    const load = (): void =>
      void window.agentShip
        .listPrs()
        .then((list) => setPrs(new Map(list.map((p) => [`${p.projectId}:${p.branch}`, { url: p.url, number: p.number }]))))
        .catch(() => undefined)
    load()
    return pollWhileVisible(load, 30_000)
  }, [active, landing])

  const register = async (room: Room): Promise<void> => {
    await window.agentShip.addProjectPath(room.path)
    await world.refreshProjects()
  }

  const removeProject = async (room: Room): Promise<void> => {
    if (project === room.id) setProject('all')
    await world.removeRoom(room)
  }

  /** Removes the project and erases everything Agent Ship kept about it. */
  const forgetProject = async (room: Room): Promise<void> => {
    if (project === room.id) setProject('all')
    await window.agentShip.forgetProject(room.id, room.path)
    forget(room.id)
    dropPlan(room.id)
    await world.refreshProjects()
  }

  /** The project's own live Autopilot run, if it has one - this alone is what
   *  the switch's on/off reflects; there is no separate stored toggle. */
  const autopilotRunFor = (roomId: string): (typeof runs)[number] | undefined =>
    runs.find((r) => r.projectId === roomId && r.flowSlug === AUTOPILOT_SLUG && isActive(r.status))

  /** The plan: its map when it has one, the interview when it does not. */
  const openPlan = async (room: Room): Promise<void> => {
    const projectId = await registered(room, 'plan')
    if (!projectId) return
    const { exists } = await window.agentShip.checkPlan(projectId)
    closeScreens()
    if (exists) setPlanMap(projectId)
    else setPlanSetup({ projectId, projectName: room.name })
  }

  const planRunFor = (roomId: string) => plans.find((p) => p.projectId === roomId)

  const screen: BoardScreen = launchOf ? 'launch' : previewOf ? 'preview' : planMap || planSetup ? 'plan' : null
  useEffect(() => onScreen?.(screen), [screen, onScreen])

  // Whether each project has a plan yet: looked at again when a plan is written or a run moves.
  const planKey = plans.map((p) => `${p.projectId}:${p.status}`).join('|')
  useEffect(() => {
    let live = true
    const ids = rooms.filter((r) => !r.ephemeral).map((r) => r.id)
    void Promise.all(ids.map(async (id) => [id, (await window.agentShip.checkPlan(id).catch(() => ({ exists: false }))).exists] as const)).then((got) => {
      if (live) setHasPlan(new Map(got))
    })
    return () => {
      live = false
    }
  }, [rooms, planKey, planSetup, planMap])

  const journeyFor = (roomId: string) => journeyOf({ hasPlan: hasPlan.get(roomId) ?? false, run: planRunFor(roomId) })

  /** A step of the journey, opened for one project. */
  const openStep = (room: Room, step: JourneyStep): void => {
    setProject(room.id)
    if (step === 'describe' || step === 'pick' || step === 'plan') void openPlan(room)
    else if (step === 'preview') actions.tryApp(room.id)
    else {
      closeScreens()
      pickView(step === 'build' ? 'stage' : 'goal')
    }
  }

  // The project the rail is about: the one on screen, or the last one that was, so it always has one to offer.
  const [lastProject, setLastProject] = useState(() => localStorage.getItem('agentship.project') ?? '')
  const inView = launchOf ?? previewOf ?? planMap ?? planSetup?.projectId ?? (project === 'all' ? null : project)
  useEffect(() => {
    if (!inView || !roomById.get(inView) || roomById.get(inView)?.ephemeral) return
    setLastProject(inView)
    localStorage.setItem('agentship.project', inView)
  }, [inView, roomById])
  const realRooms = useMemo(() => rooms.filter((r) => !r.ephemeral), [rooms])
  const railRoom = [inView, lastProject].map((id) => realRooms.find((r) => r.id === id)).find(Boolean) ?? realRooms.find((r) => hasPlan.get(r.id)) ?? realRooms[0]

  // What the rail asks for, in the project it names, or else the one it shows.
  useEffect(() => {
    const cmd = nav.boardCmd
    if (!cmd) return
    nav.clearBoardCmd()
    if (cmd.kind === 'board') return closeScreens()
    if (cmd.kind === 'start') return void addAndOpen()
    if (cmd.kind === 'all') {
      closeScreens()
      return setProject('all')
    }
    const focused = project === 'all' ? undefined : roomById.get(project)
    const room = (cmd.projectId && roomById.get(cmd.projectId)) || (focused?.ephemeral ? focused : railRoom)
    if (!room) return void addAndOpen()
    const to = cmd.kind === 'switch' ? (screen ?? 'project') : cmd.kind
    if (to === 'plan' || to === 'preview' || to === 'check') return openStep(room, to)
    setProject(room.id)
    closeScreens()
    if (to === 'launch') return setLaunchOf(room.id)
    if (to === 'ready') return pickView('stage')
    if (to === 'item') return setSelectedId(cmd.item ?? null)
    if (cmd.kind === 'switch') return
    pickView('goal')
    if (to === 'goal' && cmd.goal) setShowGoal({ projectId: room.id, goal: cmd.goal, nonce: cmd.nonce })
  }, [nav.boardCmd]) // eslint-disable-line react-hooks/exhaustive-deps

  // A project with nothing in it opens straight into the interview.
  useEffect(() => {
    const room = project === 'all' ? null : roomById.get(project)
    if (!room || room.ephemeral || offeredPlan.current.has(room.id)) return
    offeredPlan.current.add(room.id)
    void window.agentShip.projectState(room.id).then((st) => {
      // Not over a screen the person opened in the meantime.
      if (st?.empty && !st.plan && !document.querySelector('[role="dialog"]')) setPlanSetup((cur) => cur ?? { projectId: room.id, projectName: room.name })
    })
  }, [project, roomById])

  /** A folder picked here becomes a project, and the board turns to it. */
  const addAndOpen = async (): Promise<void> => {
    const before = new Set(rooms.map((r) => r.id))
    const after = await window.agentShip.addProject()
    await world.refreshProjects()
    const added = after.find((p) => !before.has(p.id))
    if (added) setProject(added.id)
  }

  // --- keyboard triage -------------------------------------------------------

  /** Every visible card in reading order: lane by lane, top to bottom. */
  const order = useMemo(() => LANES.flatMap((l) => lanes[l]), [lanes])

  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !document.querySelector('.modal')) {
        if (document.activeElement === search.current) search.current?.blur()
        else setSelectedId(null)
        return
      }
      if (typingOrModal(e) || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === '/') {
        e.preventDefault()
        search.current?.focus()
      } else if (e.key === 'n') {
        e.preventDefault()
        setNewTask({})
      } else if (view === 'stage' && (e.key === 'j' || e.key === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (!order.length) return
        e.preventDefault()
        const at = order.findIndex((i) => i.id === selectedId)
        const step = e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1
        const next = at < 0 ? (step > 0 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, at + step))
        setSelectedId(order[next].id)
      } else if (view === 'stage' && (e.key === 'h' || e.key === 'l' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        // Jump to the same row of the neighbouring lane that has cards.
        const cur = order.find((i) => i.id === selectedId)
        const from = cur ? LANES.indexOf(cur.lane) : -1
        const row = cur ? lanes[cur.lane].indexOf(cur) : 0
        const dir = e.key === 'l' || e.key === 'ArrowRight' ? 1 : -1
        for (let l = from + dir; l >= 0 && l < LANES.length; l += dir) {
          const list = lanes[LANES[l]]
          if (list.length) {
            e.preventDefault()
            setSelectedId(list[Math.min(row, list.length - 1)].id)
            return
          }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, order, lanes, selectedId, view])

  // --- derived numbers ---------------------------------------------------------

  const counts = {
    needs: model.byLane.needs.length,
    running: model.byLane.running.length,
    ready: model.byLane.ready.length,
    verified: model.byLane.ready.filter((i) => i.verification?.state === 'verified').length
  }

  const runningIn = (roomId: string): number => model.items.filter((i) => i.projectId === roomId && i.lane === 'running').length

  const railRun = railRoom ? planRunFor(railRoom.id) : undefined
  const goals = useGoals(railRoom?.id ?? null, railRun, model.items, `${planTouched}:${planMap}:${planSetup?.projectId}`)
  const railProjects = realRooms.map((r): RailProject => ({ id: r.id, name: r.name, step: journeyFor(r.id).at, needs: model.attentionByProject.get(r.id) ?? 0, running: runningIn(r.id) }))
  const railProject = railProjects.find((p) => p.id === railRoom?.id) ?? null
  // The project in view first: what waits there is the closest to hand.
  const first = model.byLane.needs.find((i) => i.projectId === railRoom?.id) ?? model.byLane.needs[0]
  const facts: RailFacts = {
    needs: counts.needs,
    running: counts.running,
    ready: counts.ready,
    ...(model.spendTodayUsd ? { spentToday: formatUsd(model.spendTodayUsd) } : {}),
    move: nextMove({
      projects: rooms.length,
      waiting: first ? { count: counts.needs, item: first.id, what: first.reasons[0] ?? first.title, projectId: first.projectId, projectName: roomById.get(first.projectId)?.name ?? 'A project' } : null,
      project: railProject && {
        id: railProject.id,
        name: railProject.name,
        step: railProject.step,
        paused: canContinue(railRun),
        yours: goals?.model.rows.filter(isYourCall).map((r) => r.slot) ?? [],
        ready: model.byLane.ready.filter((i) => i.projectId === railProject.id && !i.stale).length,
        running: railProject.running
      }
    }),
    project: railProject,
    projects: railProjects,
    goals: goals ? goalCount(goals.model) : { built: 0, total: 0 }
  }
  // The board draws often and the rail's facts change seldom: only a real change is passed on.
  const factsKey = JSON.stringify(facts)
  useEffect(() => onFacts?.(JSON.parse(factsKey) as RailFacts), [onFacts, factsKey])

  const railRooms = useMemo(
    () =>
      [...rooms].sort(
        (a, b) =>
          (model.attentionByProject.get(b.id) ?? 0) - (model.attentionByProject.get(a.id) ?? 0) ||
          model.items.filter((i) => i.projectId === b.id && i.lane === 'running').length -
            model.items.filter((i) => i.projectId === a.id && i.lane === 'running').length ||
          a.name.localeCompare(b.name)
      ),
    [rooms, model]
  )

  const selectedRoom = selected ? roomById.get(selected.projectId) : undefined
  const focusRoom = project === 'all' ? undefined : roomById.get(project)

  return (
    <div className="fl">
      <header className="fl-top">
        <div className="fl-title">
          <h1>{focusRoom ? focusRoom.name : 'All projects'}</h1>
          {rooms.length > 0 && (
            <div className="fl-view" role="group" aria-label="Board view">
              <button type="button" className={view === 'goal' ? 'fl-view-on' : ''} aria-pressed={view === 'goal'} onClick={() => pickView('goal')} title="Your goals, each with its tasks and whether it is proven">
                Goals
              </button>
              <button type="button" className={view === 'stage' ? 'fl-view-on' : ''} aria-pressed={view === 'stage'} onClick={() => pickView('stage')} title="Every task by stage: needs you, building, ready to ship, shipped">
                Tasks
              </button>
            </div>
          )}
        </div>

        {focusRoom && !focusRoom.ephemeral && <Journey journey={journeyFor(focusRoom.id)} onStep={(st) => openStep(focusRoom, st)} />}

        <div className="fl-top-end">
          <label className={`fl-search${query ? ' fl-search-on' : ''}`} title="Search (/)">
            <Icon name="search" size={15} />
            <input ref={search} value={query} placeholder="Search" onChange={(e) => setQuery(e.target.value)} aria-label="Search goals and tasks" />
            {query && (
              <button type="button" className="fl-search-clear" onClick={() => setQuery('')} aria-label="Clear search">
                <Icon name="x" size={12} />
              </button>
            )}
          </label>
          <button type="button" className="btn btn-primary" onClick={() => setNewTask({})} disabled={!rooms.length} title="Ask for one more thing, in your own words (N)">
            <Icon name="plus" size={15} />
            New task
          </button>
        </div>
      </header>

      <div className="fl-body">
        <nav className="fl-rail" aria-label="Projects">
          <div className="fl-rail-head">
            <span>Projects</span>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="Add a project: any folder, even an empty one"
              aria-label="Add project"
              onClick={async () => {
                await addAndOpen()
              }}
            >
              <Icon name="plus" size={15} />
            </button>
          </div>

          <button type="button" className={`fl-proj${project === 'all' ? ' fl-proj-on' : ''}`} onClick={() => setProject('all')}>
            <span className="fl-proj-name">
              <strong>All projects</strong>
              <span className="fl-proj-count">{rooms.length}</span>
            </span>
          </button>

          {railRooms.map((room) => {
            const attention = model.attentionByProject.get(room.id) ?? 0
            const running = runningIn(room.id)
            const pilot = Boolean(autopilotRunFor(room.id))
            return (
              <div key={room.id} className={`fl-proj-row${project === room.id ? ' fl-proj-on' : ''}${room.ephemeral ? ' fl-proj-ghost' : ''}`}>
                <button type="button" className="fl-proj" onClick={() => setProject((cur) => (cur === room.id ? 'all' : room.id))}>
                  <span className="fl-proj-name">
                    <strong>{room.name}</strong>
                    {running > 0 && <span className="fl-dot fl-dot-live" title={`${running} running`} />}
                    {pilot && (
                      <span className="fl-pilot-mark" title="Autopilot is on">
                        <Icon name="zap" size={12} />
                      </span>
                    )}
                    {attention > 0 && (
                      <span className="fl-badge" title={`${attention} need you`}>
                        {attention}
                      </span>
                    )}
                  </span>
                  <span className="fl-proj-sub">
                    {room.ephemeral ? (
                      'Not added yet'
                    ) : (
                      <>
                        <span>{running ? `${running} building` : STEP_LABEL[journeyFor(room.id).at]}</span>
                      </>
                    )}
                  </span>
                </button>
                <button type="button" className="fl-proj-remove" onClick={() => setRemoving(room)} title="Remove from Agent Ship (nothing on disk is deleted)" aria-label={`Remove ${room.name}`}>
                  <Icon name="x" size={12} />
                </button>
              </div>
            )
          })}

          {rooms.length === 0 && <p className="fl-rail-empty">No projects yet.</p>}

        </nav>

        <main className="fl-board">
          <SetupCheck />
          {!focusRoom && plans.some((p) => canContinue(p) && roomById.has(p.projectId)) && (
            <div className="fl-paused" role="status">
              {plans
                .filter((p) => canContinue(p) && roomById.has(p.projectId))
                .map((p) => (
                  <span key={p.projectId} className="fl-paused-plan">
                    <strong>{roomById.get(p.projectId)!.name}</strong>
                    <span>{statusLine(p)}</span>
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => (p.status === 'budget' ? setPlanMap(p.projectId) : void window.agentShip.resumePlanRun(p.projectId))}>
                      <Icon name="play" size={13} /> Continue
                    </button>
                  </span>
                ))}
            </div>
          )}
          {focusRoom?.ephemeral && (
            <div className="fl-projbar">
              <span>Agent Ship found this folder in your Claude Code sessions.</span>
              <button type="button" className="btn btn-sm" onClick={() => void register(focusRoom)} title="Add this folder so agents can work here">
                <Icon name="plus" size={13} /> Add to Agent Ship
              </button>
            </div>
          )}
          {focusRoom && !focusRoom.ephemeral && canContinue(planRunFor(focusRoom.id)) && (
            <div className="fl-paused" role="status">
              <span className="fl-paused-plan">
                <span>{statusLine(planRunFor(focusRoom.id)!)}</span>
                <button type="button" className="btn btn-sm btn-primary" onClick={() => (planRunFor(focusRoom.id)?.status === 'budget' ? setPlanMap(focusRoom.id) : void window.agentShip.resumePlanRun(focusRoom.id))}>
                  <Icon name="play" size={13} /> Continue
                </button>
              </span>
            </div>
          )}
          {focusRoom && !focusRoom.ephemeral && <NextStep step={journeyFor(focusRoom.id).at} onGo={(st) => openStep(focusRoom, st)} />}

          {rooms.length === 0 ? (
            <div className="fl-welcome">
              <Pip state="waving" size={120} className="fl-welcome-pip" title="Pip says hello" />
              <h2>Your taste, built exactly.</h2>
              <p>Describe what you want. Pick what you like. Agents build it, and check every goal in your words.</p>
              <ol className="fl-welcome-steps">
                {(['describe', 'pick', 'plan', 'build', 'check', 'preview'] as const).map((st, i) => (
                  <li key={st}>
                    <b>{i + 1}</b> {STEP_LABEL[st]}
                  </li>
                ))}
              </ol>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void addAndOpen()}
              >
                <Icon name="plus" size={15} /> Start a project
              </button>
              <small className="fl-welcome-note">Pick any folder, even an empty one. Nothing runs until you approve a plan.</small>
            </div>
          ) : (
            <>
            {view === 'goal' ? (
              <GoalBoard rooms={focusRoom ? [focusRoom] : railRooms} items={model.items} plans={plans} focused={Boolean(focusRoom)} query={query} actions={actions} changed={planTouched} show={showGoal} />
            ) : (
            <div className={`fl-lanes${selected ? ' fl-lanes-narrow' : ''}`}>
              {LANES.map((lane) => {
                const meta = LANE_META[lane]
                const list = lanes[lane]
                // Only there while a plan has tasks waiting.
                if (lane === 'planned' && list.length === 0) return null
                return (
                  <section key={lane} className={`fl-lane fl-lane-${lane}`} aria-label={meta.title}>
                    <header className="fl-lane-head" title={meta.blurb}>
                      <span className={`fl-lane-dot fl-lane-dot-${lane}`} />
                      <h2>{meta.title}</h2>
                      <span className="fl-count">{list.length}</span>
                      {lane === 'ready' && list.length >= 2 && (
                        <button type="button" className="btn btn-sm fl-land-all" onClick={() => setLandingAll(landAllTargets(list))}>
                          <Icon name="flag" size={12} /> Ship all
                        </button>
                      )}
                    </header>
                    <div className="fl-cards">
                      {list.map((item) => (
                        <WorkCard
                          key={item.id}
                          item={item}
                          pr={item.branch ? prs.get(`${item.projectId}:${item.branch.branch}`) : undefined}
                          selected={item.id === selectedId}
                          projectName={project === 'all' ? (roomById.get(item.projectId)?.name ?? null) : null}
                          actions={actions}
                        />
                      ))}
                      {list.length === 0 && (
                        <p className={`fl-empty${lane === 'needs' ? ' fl-empty-ok' : ''}`}>
                          {lane === 'needs' && <Icon name="check" size={14} />}
                          {query ? 'No matches' : meta.empty}
                        </p>
                      )}
                      {lane === 'ready' && staleCount > 0 && (
                        <button type="button" className="fl-more" onClick={() => setShowStale((v) => !v)}>
                          {showStale ? 'Hide old work' : `${staleCount} old piece${staleCount === 1 ? '' : 's'} of work hidden`}
                        </button>
                      )}
                    </div>
                  </section>
                )
              })}
            </div>
            )}
            </>
          )}
        </main>

        {selected && selectedRoom && (
          <Drawer
            item={selected}
            projectName={selectedRoom.name}
            projectPath={selectedRoom.path}
            baseBranch={gitByRoom.get(selectedRoom.id)?.baseBranch ?? ''}
            actions={actions}
            onRunOf={(branch) => {
              const run = runs.find((r) => r.branch === branch)
              if (!run) return
              if (!isBuiltInFlow(run.flowSlug)) nav.openFlow(run.projectId, run.flowSlug)
              else if (run.flowSlug === PLAN_TASK_FLOW || run.flowSlug === PLAN_QA_FLOW) setPlanMap(run.projectId)
            }}
            onClose={() => setSelectedId(null)}
          />
        )}
      </div>

      {newTask && (
        <NewTaskDialog
          rooms={rooms}
          projectId={newTask.projectId ?? focusRoom?.id ?? null}
          asGoal={newTask.goal}
          words={newTask.words}
          onClose={() => setNewTask(null)}
          onAdded={() => setPlanTouched((n) => n + 1)}
          onOpenPlan={(id) => setPlanMap(id)}
        />
      )}
      {dialog && <TaskDialog spec={dialog} onClose={() => setDialog(null)} />}
      {landing && <LandDialog target={landing} onClose={() => setLanding(null)} />}
      {committing && <CommitLandDialog target={committing} onClose={() => setCommitting(null)} />}
      {landingAll && <LandAllDialog items={landingAll} onClose={() => setLandingAll(null)} />}
      {removing && (
        <RemoveProjectDialog
          name={removing.name}
          live={runs.some((r) => r.projectId === removing.id && isActive(r.status)) || ['running', 'blocked'].includes(planRunFor(removing.id)?.status ?? '')}
          onRemove={() => removeProject(removing)}
          onForget={() => forgetProject(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
      {planMap && (
        <PlanMap
          projectId={planMap}
          projectName={roomById.get(planMap)?.name ?? 'Project'}
          run={planRunFor(planMap) ?? null}
          onPreview={() => {
            setPreviewOf(planMap)
            setPlanMap(null)
          }}
          onClose={() => setPlanMap(null)}
          onInterview={() => {
            setPlanSetup({ projectId: planMap, projectName: roomById.get(planMap)?.name ?? 'Project' })
            setPlanMap(null)
          }}
          onOpenRun={() => setPlanMap(null)}
          onStartOver={() => dropPlan(planMap)}
        />
      )}
      {previewOf && (
        <PreviewScreen
          projectId={previewOf}
          projectName={roomById.get(previewOf)?.name ?? 'Project'}
          run={planRunFor(previewOf) ?? null}
          onPlan={() => {
            setPlanMap(previewOf)
            setPreviewOf(null)
          }}
          onClose={() => setPreviewOf(null)}
          onSnapped={() => {
            setLaunchOf(previewOf)
            setPreviewOf(null)
          }}
        />
      )}
      {launchOf && (
        <LaunchScreen
          key={launchOf}
          projectId={launchOf}
          projectName={roomById.get(launchOf)?.name ?? 'Project'}
          run={planRunFor(launchOf) ?? null}
          goals={goals}
          changed={planTouched}
          onBuild={(words) => setNewTask({ projectId: launchOf, words })}
          onGo={(to) => {
            const room = roomById.get(launchOf)
            if (room) openStep(room, to)
          }}
          onClose={() => setLaunchOf(null)}
        />
      )}
      {planSetup && (
        <PlanSetupDialog
          target={planSetup}
          onClose={() => setPlanSetup(null)}
          onReady={() => {
            const { projectId } = planSetup
            setPlanSetup(null)
            setPlanMap(projectId)
          }}
        />
      )}
    </div>
  )
}

/** The one thing to do next, when it is the person's move: describe, approve the plan, or use the app. */
const NEXT: Partial<Record<JourneyStep, { title: string; line: string; button: string }>> = {
  describe: { title: 'Start by describing it', line: 'A short interview: one question at a time, and you pick from options you can see.', button: 'Start the interview' },
  plan: { title: 'Your plan is ready', line: 'Look it over, change anything, and approve it. Nothing is built before.', button: 'See the plan' },
  preview: { title: 'Every goal passed its check', line: 'Use your app. Point at any part of it to change it.', button: 'Open the app' }
}

function NextStep({ step, onGo }: { step: JourneyStep; onGo: (s: JourneyStep) => void }): JSX.Element | null {
  const n = NEXT[step]
  if (!n) return null
  return (
    <div className="fl-next" role="status">
      <span className="fl-next-text">
        <strong>{n.title}</strong>
        <span>{n.line}</span>
      </span>
      <button type="button" className="btn btn-primary" onClick={() => onGo(step)}>
        {n.button} <Icon name="arrow" size={14} />
      </button>
    </div>
  )
}
