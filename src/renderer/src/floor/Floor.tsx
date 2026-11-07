import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { LANES, type Lane, type WorkItem } from '../../../shared/floor'
import { slugify } from '../../../shared/blueprint'
import { fromPattern, LAND_FLOW, PATTERNS, PLAN_FILE, PLAN_FLOW } from '../../../shared/patterns'
import { prDraft } from '../../../shared/receipt'
import { formatUsd, isActive } from '../../../shared/runs'
import { Icon } from '../components/Icon'
import { Pip } from '../components/Pip'
import type { BoardStats } from '../components/RailPip'
import { UsageGauge } from '../components/UsageGauge'
import { TaskDialog, type TaskDialogSpec } from '../components/TaskDialog'
import { useNav } from '../nav'
import { useRuns } from '../runs/RunsProvider'
import type { Room } from '../types'
import { WorkCard, type FloorActions } from './Cards'
import { CommitLandDialog, type CommitLandTarget } from './CommitLandDialog'
import { Drawer } from './Drawer'
import { LandAllDialog, type LandAllItem } from './LandAllDialog'
import { LandDialog, type LandTarget } from './LandDialog'
import { NewTaskDialog } from './NewTaskDialog'
import { PlanMap } from './PlanMap'
import { canContinue, statusLine } from '../../../shared/planRun'
import { PlanSetupDialog, type PlanSetupTarget } from './PlanSetupDialog'
import { RemoveProjectDialog } from './RemoveProjectDialog'
import { useFloorData } from './useFloorData'

const LANE_META: Record<Lane, { title: string; blurb: string; empty: string }> = {
  needs: { title: 'Needs you', blurb: 'Blocked on a person, or failed', empty: 'All clear' },
  planned: { title: 'Planned', blurb: 'Tasks of an approved plan, not started yet', empty: '' },
  running: { title: 'Running', blurb: 'In progress, no action needed', empty: 'Nothing running' },
  ready: { title: 'Ready to land', blurb: 'Finished work on a branch', empty: 'No finished work' },
  done: { title: 'Done', blurb: 'Finished in the last day', empty: 'Nothing yet today' }
}

/** The starter flows offered to a project that has none: a general supervisor
 *  and the gated build pipeline. */
const STARTERS = [PATTERNS[0], PATTERNS[2]]

const AUTOPILOT_PATTERN = PATTERNS[4]
const AUTOPILOT_SLUG = slugify(AUTOPILOT_PATTERN.name)

const norm = (p: string): string => p.replace(/[\\/]+/g, '/').toLowerCase()

/** Typing in a field, or a dialog is open: the board's shortcuts stay out of the way. */
function typingOrModal(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return true
  return Boolean(document.querySelector('.modal, .pm'))
}

export function Floor({ active, onStats }: { active: boolean; /** The lane counts, for the rail's Pip. */ onStats?: (s: BoardStats) => void }): JSX.Element {
  const data = useFloorData(active)
  const { world, model, rooms, gitByRoom, flowsByRoom, plans, refreshRoom, dropPlan } = data
  const nav = useNav()
  const { runs, acknowledge, cancel, forget } = useRuns()
  /** The project whose Remove was pressed: asked whether to keep or forget its history. */
  const [removing, setRemoving] = useState<Room | null>(null)

  const [project, setProject] = useState<'all' | string>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<TaskDialogSpec | null>(null)
  const [newTask, setNewTask] = useState(false)
  const [showStale, setShowStale] = useState(false)
  const [launchOpen, setLaunchOpen] = useState(false)
  const [landing, setLanding] = useState<LandTarget | null>(null)
  const [committing, setCommitting] = useState<CommitLandTarget | null>(null)
  const [landingAll, setLandingAll] = useState<LandAllItem[] | null>(null)
  const [planSetup, setPlanSetup] = useState<PlanSetupTarget | null>(null)
  const [planMap, setPlanMap] = useState<string | null>(null)
  const [planDefaults, setPlanDefaults] = useState<{ base: string; test: string } | null>(null)
  // An empty project is asked what it should become, once per session.
  const offeredPlan = useRef(new Set<string>())
  const search = useRef<HTMLInputElement>(null)

  const roomById = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms])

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

  const actions = useMemo<FloorActions>(
    () => ({
      select: (id) => {
        // A task with no run yet has nothing to inspect but its place in the plan.
        const planned = /^plan:([^:]+):/.exec(id)
        if (planned) return setPlanMap(planned[1])
        setSelectedId((cur) => (cur === id ? null : id))
      },
      openPlan: (projectId) => setPlanMap(projectId),
      dismiss: (runId) => acknowledge(runId),
      editFlow: (item) => {
        const run = item.run
        if (!run) return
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
    [acknowledge, cancel, nav, roomById, registered, world, gitByRoom]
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
    const t = setInterval(load, 30_000)
    return () => clearInterval(t)
  }, [active, landing])

  const spawn = (room: Room): void =>
    setDialog({
      title: 'Start an agent',
      subtitle: `in ${room.name}. Runs outside any flow, so it has no budget ceiling or gate.`,
      roleField: true,
      submitLabel: 'Start',
      onSubmit: async ({ role, task }) => {
        const r = await window.agentShip.spawnAgent(room.path, role, task)
        return r.ok ? null : (r.error ?? 'Could not start the agent.')
      }
    })

  const addStarters = async (room: Room): Promise<void> => {
    for (const p of STARTERS) await window.agentShip.saveFlow(room.id, slugify(p.name), fromPattern(p), null)
    await refreshRoom(room.id)
  }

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
    if (exists) setPlanMap(projectId)
    else setPlanSetup({ projectId, projectName: room.name })
  }

  const planRunFor = (roomId: string) => plans.find((p) => p.projectId === roomId)
  const autopilotOn = (roomId: string): boolean => Boolean(autopilotRunFor(roomId)) || ['running', 'blocked'].includes(planRunFor(roomId)?.status ?? '')

  const toggleAutopilot = async (room: Room): Promise<void> => {
    const live = autopilotRunFor(room.id)
    if (live) {
      void cancel(live.runId)
      return
    }
    await openPlan(room)
  }

  useEffect(() => {
    if (!planMap) return
    setPlanDefaults(null)
    void window.agentShip.runDefaults(planMap).then((d) => setPlanDefaults(d ? { base: d.base, test: d.test } : null))
  }, [planMap])

  // A project with nothing in it opens straight into the interview.
  useEffect(() => {
    const room = project === 'all' ? null : roomById.get(project)
    if (!room || room.ephemeral || offeredPlan.current.has(room.id)) return
    offeredPlan.current.add(room.id)
    void window.agentShip.projectState(room.id).then((st) => {
      if (st?.empty && !st.plan) setPlanSetup((cur) => cur ?? { projectId: room.id, projectName: room.name })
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
        setNewTask(true)
      } else if (e.key === 'j' || e.key === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!order.length) return
        e.preventDefault()
        const at = order.findIndex((i) => i.id === selectedId)
        const step = e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1
        const next = at < 0 ? (step > 0 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, at + step))
        setSelectedId(order[next].id)
      } else if (e.key === 'h' || e.key === 'l' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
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
  }, [active, order, lanes, selectedId])

  // --- derived numbers ---------------------------------------------------------

  const counts = {
    needs: model.byLane.needs.length,
    running: model.byLane.running.length,
    ready: model.byLane.ready.length,
    verified: model.byLane.ready.filter((i) => i.verification?.state === 'verified').length
  }

  useEffect(() => {
    onStats?.({ needs: counts.needs, running: counts.running, ready: counts.ready })
  }, [onStats, counts.needs, counts.running, counts.ready])

  const runningIn = (roomId: string): number => model.items.filter((i) => i.projectId === roomId && i.lane === 'running').length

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
        <div className="fl-stats" role="list">
          <Stat lane="needs" n={counts.needs} label="need you" alert={counts.needs > 0} />
          <Stat lane="running" n={counts.running} label="running" />
          <Stat lane="ready" n={counts.ready} label="to land" sub={counts.verified ? `${counts.verified} verified` : undefined} />
          <span className="fl-stat fl-stat-money" role="listitem" title="Dollars spent by flow runs today. Sessions started outside a flow are not priced yet.">
            <strong>{formatUsd(model.spendTodayUsd)}</strong>
            <span>spent today</span>
          </span>
        </div>

        <label className="fl-search">
          <Icon name="search" size={14} />
          <input ref={search} value={query} placeholder="Filter cards" onChange={(e) => setQuery(e.target.value)} aria-label="Filter cards" />
          {query ? (
            <button type="button" className="fl-search-clear" onClick={() => setQuery('')} aria-label="Clear filter">
              <Icon name="x" size={12} />
            </button>
          ) : (
            <span className="kbd">/</span>
          )}
        </label>

        <UsageGauge />

        <button type="button" className="btn btn-primary" onClick={() => setNewTask(true)} disabled={!rooms.length} title="New task (N)">
          <Icon name="plus" size={15} />
          New task
        </button>
      </header>

      <div className="fl-body">
        <nav className="fl-rail" aria-label="Projects">
          <div className="fl-rail-head">
            <span>Projects</span>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="Add a project (any git repository)"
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
              <Icon name="layers" size={14} />
              <strong>All projects</strong>
              <span className="fl-proj-count">{rooms.length}</span>
            </span>
          </button>

          {railRooms.map((room) => {
            const git = gitByRoom.get(room.id)
            const attention = model.attentionByProject.get(room.id) ?? 0
            const running = runningIn(room.id)
            const pilot = Boolean(autopilotRunFor(room.id))
            return (
              <div key={room.id} className={`fl-proj-row${project === room.id ? ' fl-proj-on' : ''}${room.ephemeral ? ' fl-proj-ghost' : ''}`}>
                <button type="button" className="fl-proj" onClick={() => setProject((cur) => (cur === room.id ? 'all' : room.id))}>
                  <span className="fl-proj-name">
                    <span className={`fl-dot${running > 0 ? ' fl-dot-live' : ''}`} title={running ? `${running} running` : 'Idle'} />
                    <strong>{room.name}</strong>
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
                    {room.ephemeral ? 'not added yet' : git?.isRepo ? `${git.branch}${git.dirtyFiles ? ` · ${git.dirtyFiles} changed` : ''}` : 'not a git repo'}
                  </span>
                </button>
                <button type="button" className="fl-proj-remove" onClick={() => setRemoving(room)} title="Remove from Agent Ship (nothing on disk is deleted)" aria-label={`Remove ${room.name}`}>
                  <Icon name="x" size={12} />
                </button>
              </div>
            )
          })}

          {rooms.length === 0 && <p className="fl-rail-empty">No projects yet.</p>}

          <div className="fl-keys" aria-label="Keyboard shortcuts">
            <span>
              <span className="kbd">J</span>
              <span className="kbd">K</span> move
            </span>
            <span>
              <span className="kbd">N</span> new task
            </span>
          </div>
        </nav>

        <main className="fl-board">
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
          {focusRoom && (
            <div className="fl-projbar">
              <div className="fl-projbar-name">
                <Icon name="folder" size={16} />
                <strong>{focusRoom.name}</strong>
                {gitByRoom.get(focusRoom.id)?.isRepo && (
                  <span className="fl-projbar-git">
                    <Icon name="branch" size={12} /> {gitByRoom.get(focusRoom.id)?.branch}
                  </span>
                )}
              </div>
              {focusRoom.ephemeral ? (
                <button type="button" className="btn btn-sm" onClick={() => void register(focusRoom)} title="Register this folder so flows can run here">
                  <Icon name="plus" size={13} /> Add to Agent Ship
                </button>
              ) : (
                <div className="fl-projbar-actions">
                  {canContinue(planRunFor(focusRoom.id)) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      // At the work limit, Continue needs a higher limit: the plan map asks for it.
                      onClick={() => (planRunFor(focusRoom.id)?.status === 'budget' ? setPlanMap(focusRoom.id) : void window.agentShip.resumePlanRun(focusRoom.id))}
                      title={planRunFor(focusRoom.id) ? statusLine(planRunFor(focusRoom.id)!) : undefined}
                    >
                      <Icon name="play" size={13} /> Continue plan
                    </button>
                  )}
                  <button type="button" className="btn btn-sm" onClick={() => void openPlan(focusRoom)} title="See the whole plan, or make one with an interview">
                    <Icon name="list" size={13} /> Plan
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autopilotOn(focusRoom.id)}
                    className={`fl-switch${autopilotOn(focusRoom.id) ? ' fl-switch-on' : ''}`}
                    onClick={() => void toggleAutopilot(focusRoom)}
                    title={
                      autopilotRunFor(focusRoom.id)
                        ? 'Autopilot is running: build, test, land, repeat, until the plan is done. Click to stop.'
                        : `Open the plan in ${PLAN_FILE}: approve it and agents build, test and land every task.`
                    }
                  >
                    <span className="fl-switch-track">
                      <span className="fl-switch-knob" />
                    </span>
                    <Icon name="zap" size={13} /> Autopilot
                  </button>
                  <div className="fl-menu-wrap">
                    <button type="button" className="btn btn-sm" onClick={() => setLaunchOpen((v) => !v)} aria-expanded={launchOpen}>
                      <Icon name="play" size={12} /> Run playbook <Icon name="chevron" size={13} />
                    </button>
                    {launchOpen && (
                      <ul className="fl-menu" onMouseLeave={() => setLaunchOpen(false)}>
                        {(flowsByRoom.get(focusRoom.id) ?? [])
                          .filter((f) => !f.error)
                          .map((f) => (
                            <li key={f.slug}>
                              <button
                                type="button"
                                onClick={() => {
                                  setLaunchOpen(false)
                                  nav.requestRun(focusRoom.id, f.slug)
                                }}
                              >
                                <strong>{f.name}</strong>
                                <span>{f.description || `${f.nodeCount} steps`}</span>
                              </button>
                            </li>
                          ))}
                        {(flowsByRoom.get(focusRoom.id) ?? []).length === 0 && (
                          <li>
                            <button type="button" onClick={() => void addStarters(focusRoom)}>
                              <strong>Add starter playbooks</strong>
                              <span>Supervisor and the verified build, saved into this repo.</span>
                            </button>
                          </li>
                        )}
                        <li>
                          <button
                            type="button"
                            onClick={() => {
                              setLaunchOpen(false)
                              nav.setMode('blueprint')
                            }}
                          >
                            <strong>All playbooks…</strong>
                          </button>
                        </li>
                      </ul>
                    )}
                  </div>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => spawn(focusRoom)} title="A plain Claude Code session with a role">
                    <Icon name="terminal" size={13} /> Session
                  </button>
                </div>
              )}
            </div>
          )}

          {rooms.length === 0 ? (
            <div className="fl-welcome">
              <Pip state="waving" size={120} className="fl-welcome-pip" title="Pip says hello" />
              <h2>Put your agents to work</h2>
              <p>Every task becomes a card: you see what it is doing, what proved it works, and what it cost.</p>
              <ol>
                <li>
                  <strong>Add a project</strong>: any folder, even an empty one. It is set up for you, and an empty one starts with an interview.
                </li>
                <li>
                  <strong>Start a task</strong>: it works in its own branch and stops at your spending limit.
                </li>
                <li>
                  <strong>Land what passed</strong>: merged and tested in a scratch copy before your branch moves.
                </li>
              </ol>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void addAndOpen()}
              >
                <Icon name="plus" size={15} /> Add a project
              </button>
            </div>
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
                          <Icon name="flag" size={12} /> Land all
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
                          {showStale ? 'Hide stale branches' : `${staleCount} stale branch${staleCount === 1 ? '' : 'es'} hidden`}
                        </button>
                      )}
                      {lane === 'done' && model.hiddenOlder > 0 && project === 'all' && !query && (
                        <p className="fl-more-note">{model.hiddenOlder} older not shown</p>
                      )}
                    </div>
                  </section>
                )
              })}
            </div>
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
              if (run) nav.openFlow(run.projectId, run.flowSlug)
            }}
            onClose={() => setSelectedId(null)}
          />
        )}
      </div>

      {newTask && <NewTaskDialog rooms={rooms} projectId={focusRoom?.id ?? null} onClose={() => setNewTask(false)} onOpenPlan={(id) => setPlanMap(id)} />}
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
          defaults={planDefaults}
          onClose={() => setPlanMap(null)}
          onInterview={() => {
            setPlanSetup({ projectId: planMap, projectName: roomById.get(planMap)?.name ?? 'Project' })
            setPlanMap(null)
          }}
          onOpenRun={() => setPlanMap(null)}
          onStartOver={() => dropPlan(planMap)}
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

function Stat({ lane, n, label, sub, alert }: { lane: Lane; n: number; label: string; sub?: string; alert?: boolean }): JSX.Element {
  return (
    <span className={`fl-stat${alert ? ' fl-stat-alert' : ''}`} role="listitem">
      <span className={`fl-lane-dot fl-lane-dot-${lane}`} />
      <strong>{n}</strong>
      <span>{label}</span>
      {sub && <span className="fl-stat-sub">{sub}</span>}
    </span>
  )
}
