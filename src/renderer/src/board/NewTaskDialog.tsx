import { ErrorNote } from '../components/SignIn'
import { Composer } from '../voice/Composer'
import { useEffect, useRef, useState, type JSX } from 'react'
import { slugify } from '../../../shared/flows/blueprint'
import { fromPattern, PATTERNS } from '../../../shared/flows/patterns'
import type { Blueprint } from '../../../shared/flows/schema'
import type { FlowSummary } from '../../../preload'
import { Icon, type IconName } from '../components/Icon'
import { Pip } from '../components/Pip'
import { useWorld } from '../lib/world'
import { useNav } from '../nav'
import type { Room } from '../types'

interface Mode {
  id: 'plan' | 'verified' | 'best' | 'quick' | 'playbook'
  title: string
  blurb: string
  icon: IconName
  /** The playbook that runs it; none for a plain session. */
  pattern?: Blueprint
}

/** Offered only for a project with a plan, and chosen first there: the work belongs with the rest. */
const PLAN_MODE: Mode = { id: 'plan', title: 'Into the plan', blurb: 'built with the rest', icon: 'list' }

const MODES: Mode[] = [
  { id: 'verified', title: 'Verified', blurb: 'tests must pass, then a review', icon: 'shield', pattern: PATTERNS[2] },
  { id: 'best', title: 'Best of 3', blurb: 'three try, the best one is kept', icon: 'trophy', pattern: PATTERNS[3] },
  { id: 'quick', title: 'Quick', blurb: 'a plain session, no checks', icon: 'terminal' }
]

/**
 * The front door for work: say what you want, pick how sure you need to be.
 * Playbooks stay underneath; a verified or best-of task still goes through the
 * normal run confirmation, which states exactly what will execute.
 */
export function NewTaskDialog({
  rooms,
  projectId,
  asGoal = false,
  words = '',
  onClose,
  onAdded,
  onOpenPlan
}: {
  rooms: Room[]
  projectId: string | null
  /** Opened as "something you want": it goes into the plan as a new goal, with the task that builds it. */
  asGoal?: boolean
  /** What it starts out saying, for the person to read and change. */
  words?: string
  onClose: () => void
  /** A plan was changed. */
  onAdded?: () => void
  onOpenPlan: (projectId: string) => void
}): JSX.Element {
  const world = useWorld()
  const nav = useNav()
  const [project, setProject] = useState(projectId ?? rooms.find((r) => !r.ephemeral)?.id ?? rooms[0]?.id ?? '')
  const [task, setTask] = useState(words)
  const [mode, setMode] = useState<Mode['id']>('verified')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  /** The chosen project has a plan, so a task can go into it. */
  const [hasPlan, setHasPlan] = useState(false)
  const picked = useRef(false)
  /** What the planner is doing while it places the task, then what it did. */
  const [doing, setDoing] = useState('')
  const [placed, setPlaced] = useState<{ id: string; title: string; summary: string; action: 'added' | 'extended'; goal?: string } | null>(null)
  /** Into the plan as one of the person's goals (its own line on the plan, its own card on the board), not only a task. */
  const [goal, setGoal] = useState(asGoal)
  /** The ways besides the default, shown on request. */
  const [more, setMore] = useState(false)

  useEffect(() => {
    const room = rooms.find((r) => r.id === project)
    if (!room || room.ephemeral) return setHasPlan(false)
    let live = true
    void window.agentShip.checkPlan(room.id).then((p) => {
      if (!live) return
      setHasPlan(p.exists)
      if (!picked.current) setMode(p.exists ? 'plan' : 'verified')
    })
    return () => {
      live = false
    }
  }, [project, rooms])
  useEffect(() => window.agentShip.onPlanAddActivity((a) => a.projectId === project && setDoing(a.line)), [project])
  const modes = hasPlan ? [PLAN_MODE, ...MODES] : MODES
  /** The project's own saved playbooks, beyond the ones the cards above already run. */
  const [playbooks, setPlaybooks] = useState<FlowSummary[]>([])
  const [playbook, setPlaybook] = useState('')
  useEffect(() => {
    const room = rooms.find((r) => r.id === project)
    if (!room || room.ephemeral) return setPlaybooks([])
    const built = new Set(MODES.flatMap((m) => (m.pattern ? [slugify(m.pattern.name)] : [])))
    let live = true
    void window.agentShip.listFlows(room.id).then((list) => live && setPlaybooks(list.filter((f) => !f.error && !built.has(f.slug) && !f.slug.startsWith('__'))))
    return () => {
      live = false
    }
  }, [project, rooms])

  useEffect(() => {
    field.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function submit(): Promise<void> {
    const room = rooms.find((r) => r.id === project)
    if (!room) return setError('Pick a project.')
    if (!task.trim()) return setError('Say what should get done.')
    setBusy(true)
    setError('')
    try {
      let id = room.id
      // A folder only discovered from Claude sessions joins Agent Ship first.
      if (room.ephemeral) {
        const norm = (p: string): string => p.replace(/[\\/]+/g, '/').toLowerCase()
        const added = (await window.agentShip.addProjectPath(room.path)).find((p) => norm(p.path) === norm(room.path))
        if (!added) return setError(`${room.path} is not a git repository Agent Ship can use.`)
        await world.refreshProjects()
        id = added.id
      }
      if (mode === 'plan') {
        setDoing('Reading the plan')
        if (goal) {
          const r = await window.agentShip.addGoal(id, task.trim())
          if (!r.ok) return setError(r.error)
          setPlaced({ id: r.id, title: r.title, summary: r.summary, action: 'added', goal: r.goal })
        } else {
          const r = await window.agentShip.addTaskToPlan(id, task.trim())
          if (!r.ok) return setError(r.error)
          setPlaced(r)
        }
        onAdded?.()
        return
      }
      if (mode === 'playbook') {
        if (!playbook) return setError('Pick a playbook.')
        onClose()
        nav.requestRun(id, playbook, { task: task.trim() })
        return
      }
      const chosen = MODES.find((m) => m.id === mode)!
      if (!chosen.pattern) {
        const r = await window.agentShip.spawnAgent(room.path, '', task.trim())
        if (!r.ok) return setError(r.error ?? 'Could not start the session.')
        onClose()
        return
      }
      // The playbook is saved into the repo once; a copy already there (maybe
      // edited) is used as it is.
      const slug = slugify(chosen.pattern.name)
      await window.agentShip.saveFlow(id, slug, fromPattern(chosen.pattern), null)
      onClose()
      nav.requestRun(id, slug, { task: task.trim() })
    } finally {
      setBusy(false)
    }
  }

  if (placed) {
    return (
      <div className="modal" role="dialog" aria-modal="true" aria-label="Added to the plan" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal-box nt">
          <div className="nt-head">
            <Pip state="jumping" size={58} title="Pip placed it in the plan" />
            <div>
              <h3>{placed.goal ? `A new goal, built by task ${placed.id}` : placed.action === 'added' ? `Added as task ${placed.id}` : `Folded into task ${placed.id}`}</h3>
              <div className="modal-subtitle">{placed.title}</div>
            </div>
          </div>
          {placed.summary && <p className="nt-placed">{placed.summary}</p>}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>
              Done
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                onClose()
                onOpenPlan(project)
              }}
            >
              <Icon name="list" size={14} /> Open the plan
            </button>
          </div>
        </div>
      </div>
    )
  }

  const current = mode === 'playbook' ? null : (modes.find((m) => m.id === mode) ?? modes[0])
  const pickMode = (id: Mode['id']): void => {
    picked.current = true
    setMode(id)
  }
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="New task" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal-box nt">
        <div className="nt-head">
          <Pip state={task.trim() ? 'review' : 'waving'} size={54} title="Pip is ready" />
          <div className="nt-head-text">
            <h3>{asGoal ? 'Something you want' : 'New task'}</h3>
            <div className="modal-subtitle">{asGoal ? 'Say it your way. It becomes one of your goals.' : 'Say what you want done.'}</div>
          </div>
          <label className="nt-project" title="The project it is for">
            <Icon name="folder" size={13} />
            <select value={project} aria-label="Project" onChange={(e) => setProject(e.target.value)}>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.ephemeral ? ' (not added yet)' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>

        <Composer
          id="new-task"
          value={task}
          onChange={setTask}
          fieldRef={field}
          rows={4}
          ariaLabel={asGoal ? 'What you want' : 'What should get done'}
          placeholder={asGoal ? 'e.g. Export a list as a PDF' : 'e.g. Add rate limiting to the login route, with tests'}
          onSubmit={() => void submit()}
          end={
            <span className="nt-hint">
              <span className="kbd">Ctrl</span> <span className="kbd">Enter</span>
            </span>
          }
        />

        <div className="nt-how">
          <span className="nt-how-icon">
            <Icon name={current?.icon ?? 'playbook'} size={15} />
          </span>
          <span className="nt-how-text">
            <b>{current?.title ?? playbooks.find((f) => f.slug === playbook)?.name ?? 'Playbook'}</b>
            {current && <span> · {current.blurb}</span>}
          </span>
          {mode === 'plan' && (
            <button type="button" className={`nt-goal-chip${goal ? ' nt-goal-chip-on' : ''}`} aria-pressed={goal} onClick={() => setGoal((g) => !g)} title="One of your goals: its own line on the plan and its own card on the board">
              <Icon name={goal ? 'check' : 'flag'} size={12} strokeWidth={goal ? 3 : 2} /> As a goal
            </button>
          )}
          <button type="button" className="nt-how-more" aria-expanded={more} onClick={() => setMore((m) => !m)}>
            Other ways <Icon name="chevron" size={12} />
          </button>
        </div>

        {more && (
          <div className="nt-ways" role="radiogroup" aria-label="How should it be done?">
            {modes.map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} className={`nt-way${mode === m.id ? ' nt-way-on' : ''}`} title={m.blurb} onClick={() => pickMode(m.id)}>
                <Icon name={m.icon} size={14} /> {m.title}
              </button>
            ))}
            {playbooks.length > 0 && (
              <label className={`nt-way nt-way-select${mode === 'playbook' ? ' nt-way-on' : ''}`}>
                <Icon name="playbook" size={14} />
                <select
                  value={mode === 'playbook' ? playbook : ''}
                  aria-label="One of your playbooks"
                  onChange={(e) => {
                    picked.current = true
                    setPlaybook(e.target.value)
                    setMode(e.target.value ? 'playbook' : hasPlan ? 'plan' : 'verified')
                  }}
                >
                  <option value="">A playbook…</option>
                  {playbooks.map((f) => (
                    <option key={f.slug} value={f.slug}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        {busy && mode === 'plan' && (
          <div className="nt-working" role="status" aria-live="polite">
            <Pip state="working" size={34} />
            <span key={doing} className="iv-doing-line">
              {doing || 'Reading the plan'}
            </span>
          </div>
        )}
        {error && <ErrorNote text={error} />}

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy || !rooms.length}>
            {busy ? (mode === 'plan' ? 'Placing it…' : 'Starting…') : mode === 'quick' ? 'Start session' : mode === 'plan' ? (goal ? 'Add the goal' : 'Add to the plan') : 'Review & run'}
            {!busy && <Icon name="arrow" size={14} />}
          </button>
        </div>
      </div>
    </div>
  )
}
