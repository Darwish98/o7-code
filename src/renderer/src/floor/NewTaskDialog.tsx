import { useEffect, useRef, useState, type JSX } from 'react'
import { slugify } from '../../../shared/blueprint'
import { fromPattern, PATTERNS } from '../../../shared/patterns'
import type { Blueprint } from '../../../shared/schema'
import { Icon, type IconName } from '../components/Icon'
import { Pip } from '../components/Pip'
import { useWorld } from '../hooks/world'
import { useNav } from '../nav'
import type { Room } from '../types'

interface Mode {
  id: 'verified' | 'best' | 'quick'
  title: string
  blurb: string
  icon: IconName
  /** The playbook that runs it; none for a plain session. */
  pattern?: Blueprint
}

const MODES: Mode[] = [
  { id: 'verified', title: 'Verified', blurb: 'Own branch. Your tests must pass, then a reviewer signs off.', icon: 'shield', pattern: PATTERNS[2] },
  { id: 'best', title: 'Best of 3', blurb: 'Three agents compete. A judge keeps the best passing branch.', icon: 'trophy', pattern: PATTERNS[3] },
  { id: 'quick', title: 'Quick', blurb: 'A plain Claude Code session. No branch, gate or limit.', icon: 'terminal' }
]

/**
 * The front door for work: say what you want, pick how sure you need to be.
 * Playbooks stay underneath; a verified or best-of task still goes through the
 * normal run confirmation, which states exactly what will execute.
 */
export function NewTaskDialog({ rooms, projectId, onClose }: { rooms: Room[]; projectId: string | null; onClose: () => void }): JSX.Element {
  const world = useWorld()
  const nav = useNav()
  const [project, setProject] = useState(projectId ?? rooms.find((r) => !r.ephemeral)?.id ?? rooms[0]?.id ?? '')
  const [task, setTask] = useState('')
  const [mode, setMode] = useState<Mode['id']>('verified')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)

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

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="New task" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box nt">
        <div className="nt-head">
          <Pip state="waving" size={58} title="Pip is ready" />
          <div>
            <h3>New task</h3>
            <div className="modal-subtitle">Describe the outcome. Agent Ship runs it, proves it and prices it.</div>
          </div>
        </div>

        <label className="modal-field">
          Project
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.ephemeral ? ' (not added yet)' : ''}
              </option>
            ))}
          </select>
        </label>

        <label className="modal-field">
          What should get done?
          <textarea
            ref={field}
            rows={4}
            value={task}
            placeholder="e.g. Add rate limiting to the login route, with tests"
            onChange={(e) => setTask(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit()
            }}
          />
        </label>

        <div className="nt-modes" role="radiogroup" aria-label="How sure do you need to be?">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              className={`nt-mode${mode === m.id ? ' nt-mode-on' : ''}`}
              onClick={() => setMode(m.id)}
            >
              <span className="nt-mode-head">
                <Icon name={m.icon} size={15} />
                {m.title}
              </span>
              <span className="nt-mode-blurb">{m.blurb}</span>
            </button>
          ))}
        </div>

        {error && <div className="modal-error">{error}</div>}

        <div className="modal-actions">
          <span className="nt-hint">
            <span className="kbd">Ctrl</span> <span className="kbd">Enter</span>
          </span>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy || !rooms.length}>
            {busy ? 'Starting…' : mode === 'quick' ? 'Start session' : 'Review & run'}
            {!busy && <Icon name="arrow" size={14} />}
          </button>
        </div>
      </div>
    </div>
  )
}
