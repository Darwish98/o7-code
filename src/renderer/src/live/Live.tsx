import { useEffect, useMemo, useState, type JSX } from 'react'
import { askedOf, sessionActivity } from '../../../shared/floor'
import { isActive } from '../../../shared/runs'
import { livePip, Pip, PipBadge } from '../components/Pip'
import { useWorld } from '../hooks/world'
import { colorFor, formatAgo } from '../lib/crew'
import { useNav } from '../nav'
import { useRuns } from '../runs/RunsProvider'
import { MindPanel, type LiveSubject } from './MindPanel'
import { useControl } from './useLive'

/** Recently active sessions stay in the list this long after their last step. */
const RECENT_MS = 6 * 60 * 60 * 1000

interface Entry extends LiveSubject {
  role: string
  status: string
  lastActive: number
  /** The run this session is a step of, when the engine started it. */
  runTitle?: string
}

/**
 * The Live tab: every agent at work on this machine, and one of them up close.
 * Ad-hoc sessions and the engine's own steps (a playbook's builder, Autopilot)
 * are listed the same way, because both can be watched and steered the same way.
 */
export function Live({ active }: { active: boolean }): JSX.Element {
  const world = useWorld()
  const { runs } = useRuns()
  const nav = useNav()
  const control = useControl()
  const [picked, setPicked] = useState<string | null>(null)

  const entries = useMemo<Entry[]>(() => {
    const now = Date.now()
    const roomName = new Map(world.rooms.map((r) => [r.id, r.name]))
    const out: Entry[] = []
    const seen = new Set<string>()

    // The engine's running steps first: they are the long, unattended ones.
    for (const run of runs) {
      if (!isActive(run.status) || !run.currentNodeId) continue
      const node = run.nodes[run.currentNodeId]
      if (!node?.sessionId || seen.has(node.sessionId)) continue
      seen.add(node.sessionId)
      const step = run.blueprint.nodes.find((n) => n.id === run.currentNodeId)
      out.push({
        sessionId: node.sessionId,
        title: askedOf(run) || run.blueprint.name,
        subtitle: `${run.projectName} · ${step?.label || 'step'}`,
        role: 'Playbook',
        status: run.status === 'awaiting' ? 'waiting for your approval' : step?.label || 'working',
        working: run.status === 'running',
        needsInput: run.status === 'awaiting',
        waitingFor: '',
        live: true,
        lastActive: run.steps.filter((s) => s.nodeId === run.currentNodeId).pop()?.startedAt ?? run.startedAt,
        runTitle: run.blueprint.name
      })
    }

    for (const a of world.agents) {
      if (seen.has(a.sessionId) || a.key !== a.sessionId) continue
      if (!a.live && now - a.lastActive > RECENT_MS) continue
      seen.add(a.sessionId)
      const act = sessionActivity({ status: a.procStatus, state: a.procState, waitingFor: a.waitingFor, lastHookAt: a.lastHookAt, lastHookEvent: a.lastHookEvent, now })
      out.push({
        sessionId: a.sessionId,
        title: a.name,
        subtitle: roomName.get(a.roomId) ?? '',
        role: a.role,
        status: act.needsInput ? `waiting: ${act.waitingFor || 'input'}` : act.working ? a.status : a.live ? 'idle' : `last active ${formatAgo(a.lastActive)}`,
        working: act.working,
        needsInput: act.needsInput,
        waitingFor: act.waitingFor,
        live: a.live,
        lastActive: a.lastActive,
        contextLimit: a.contextLimit
      })
    }

    // Only what waits on a person moves up. Everything else keeps a fixed order:
    // a list that reshuffles as agents work moves rows out from under the cursor.
    const waiting = (e: Entry): number => (control.states.get(e.sessionId)?.paused || e.needsInput ? 1 : 0)
    return out.sort((x, y) => waiting(y) - waiting(x) || Number(Boolean(y.runTitle)) - Number(Boolean(x.runTitle)) || x.title.localeCompare(y.title))
  }, [world.agents, world.rooms, runs, control.states])

  // Asked to watch one session (from the board): pick it.
  const { liveFocus, clearLiveFocus } = nav
  useEffect(() => {
    if (!liveFocus) return
    setPicked(liveFocus.sessionId)
    clearLiveFocus()
  }, [liveFocus, clearLiveFocus])

  const current = entries.find((e) => e.sessionId === picked) ?? entries[0] ?? null
  const working = entries.filter((e) => e.working).length
  const needs = entries.filter((e) => e.needsInput || control.states.get(e.sessionId)?.paused).length

  return (
    <div className="lv">
      <header className="lv-top">
        <h1>Live</h1>
        <span className="lv-count">
          <span className="fl-lane-dot fl-lane-dot-running" /> {working} working
        </span>
        {needs > 0 && (
          <span className="lv-count lv-count-needs">
            <span className="fl-lane-dot fl-lane-dot-needs" /> {needs} waiting on you
          </span>
        )}
        <span className="lv-explain">Watch what each agent is doing, send it a note, pause it before its next action, or stop it.</span>
      </header>

      <div className="lv-body">
        <nav className="lv-list" aria-label="Agents">
          {entries.length === 0 && (
            <div className="lv-none">
              <Pip state="waving" size={72} title="Pip is waiting for work" />
              <strong>No agents at work</strong>
              <span>Start a task on the board, or run claude in a project. It appears here the moment it acts.</span>
            </div>
          )}
          {entries.map((e) => {
            const st = control.states.get(e.sessionId)
            return (
              <button
                key={e.sessionId}
                type="button"
                className={`lv-item${current?.sessionId === e.sessionId ? ' lv-item-on' : ''}`}
                onClick={() => setPicked(e.sessionId)}
              >
                <PipBadge {...livePip(e, Boolean(st?.paused))} size={38} crew={colorFor(e.sessionId).body} dim={!e.live && !e.working} />
                <span className="lv-item-text">
                  <strong>{e.title}</strong>
                  <span className="lv-item-sub">{e.subtitle}</span>
                  <span className={`lv-item-status${st?.paused ? ' lv-paused' : e.needsInput ? ' lv-needs' : e.working ? ' lv-working' : ''}`}>
                    {st?.paused ? (st.pending.length ? 'Paused, waiting for you' : 'Pausing…') : e.status}
                  </span>
                </span>
                {(st?.queued.length ?? 0) > 0 && (
                  <span className="lv-queued" title="Notes waiting for its next step">
                    {st!.queued.length}
                  </span>
                )}
              </button>
            )
          })}
        </nav>

        <main className="lv-main">{current ? <MindPanel key={current.sessionId} subject={current} active={active} /> : <div className="lv-empty-main" />}</main>
      </div>
    </div>
  )
}
