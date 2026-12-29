import { useRef, useState, type JSX } from 'react'
import { monogram, type BoardAsk, type GoalCount, type RailProject } from '../../../shared/rail'
import { STEP_LABEL } from '../../../shared/plan/journey'
import { Icon } from '../components/Icon'
import { Above } from './Above'

const R = 19
const AROUND = 2 * Math.PI * R

/** How much of what was asked for is built, as a ring around the project's tile. */
function GoalsRing({ goals }: { goals: GoalCount }): JSX.Element {
  return (
    <svg className={`rail-goals${goals.built === goals.total ? ' rail-goals-all' : ''}`} width="42" height="42" viewBox="0 0 42 42" aria-hidden="true">
      <circle cx="21" cy="21" r={R} />
      {goals.built > 0 && <circle className="rail-goals-in" cx="21" cy="21" r={R} strokeDasharray={AROUND} strokeDashoffset={AROUND * (1 - goals.built / goals.total)} transform="rotate(-90 21 21)" />}
    </svg>
  )
}

/** The project the rail is about, and a way to turn to another from any screen, staying on that screen. */
export function ProjectSwitch({ project, projects, goals, onAsk }: { project: RailProject | null; projects: readonly RailProject[]; goals: GoalCount; onAsk: (a: BoardAsk) => void }): JSX.Element {
  const at = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const go = (a: BoardAsk): void => {
    setOpen(false)
    onAsk(a)
  }
  if (!project)
    return (
      <button type="button" className="rail-btn rail-mark" onClick={() => onAsk({ kind: 'start' })} title="Add a project: any folder, even an empty one" aria-label="Add a project">
        <span className="rail-tile rail-tile-new">
          <Icon name="plus" size={16} />
        </span>
      </button>
    )
  const built = goals.total ? `${goals.built} of ${goals.total} goals built` : ''
  const elsewhere = projects.some((p) => p.id !== project.id && p.needs > 0)
  return (
    <>
      <button
        ref={at}
        type="button"
        className={`rail-btn rail-mark${open ? ' rail-mark-on' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Project: ${project.name}.${built ? ` ${built}.` : ''} Switch project`}
        title={`${project.name}${built ? `: ${built}` : ''}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="rail-tile">
          {monogram(project.name)}
          {goals.total > 0 && <GoalsRing goals={goals} />}
          {elsewhere && <i className="rail-dot" title="Another project needs you" />}
        </span>
      </button>
      {open && (
        <Above anchor={at} onClose={() => setOpen(false)} label="Projects" className="sw">
          <div className="sw-list">
            {projects.map((p) => (
              <button key={p.id} type="button" className={`sw-row${p.id === project.id ? ' sw-on' : ''}`} aria-current={p.id === project.id || undefined} onClick={() => go({ kind: 'switch', projectId: p.id })}>
                <span className="rail-tile">{monogram(p.name)}</span>
                <span className="sw-text">
                  <strong>{p.name}</strong>
                  <small>{p.running ? `${p.running} building` : p.id === project.id && built ? built : STEP_LABEL[p.step]}</small>
                </span>
                {p.needs > 0 ? <span className="sw-needs">{p.needs}</span> : p.running > 0 ? <i className="sw-live" /> : p.id === project.id ? <Icon name="check" size={14} /> : null}
              </button>
            ))}
          </div>
          <div className="sw-foot">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => go({ kind: 'all' })}>
              <Icon name="layers" size={13} /> All projects
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => go({ kind: 'start' })}>
              <Icon name="plus" size={13} /> Add
            </button>
          </div>
        </Above>
      )}
    </>
  )
}
