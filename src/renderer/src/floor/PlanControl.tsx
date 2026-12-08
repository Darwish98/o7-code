import type { JSX } from 'react'
import { canContinue, landedOf, statusLine, type PlanRunState } from '../../../shared/planRun'
import { Icon } from '../components/Icon'

/** Where the plan stands, in a few words and a colour. */
function stateOf(run: PlanRunState | null): { tone: 'idle' | 'live' | 'needs' | 'paused' | 'done'; text: string } {
  if (!run) return { tone: 'idle', text: '' }
  const of = `${landedOf(run)} of ${run.tasks.length}`
  if (run.qa?.status === 'review') return { tone: 'needs', text: 'fixes to pick' }
  if (run.status === 'finished') return { tone: 'done', text: `all ${run.tasks.length} landed` }
  if (canContinue(run)) return { tone: 'paused', text: `${of} · paused` }
  if (run.status === 'blocked') return { tone: 'needs', text: `${of} · needs you` }
  if (run.status === 'running') return { tone: 'live', text: run.qa?.status === 'running' ? 'trying it out' : `${of} · building` }
  return { tone: 'idle', text: of }
}

/**
 * The project's plan, as one control: it says where the plan stands, opens the map (or the
 * interview, when there is no plan yet), and offers Continue right beside it when the plan
 * stopped short. Starting new work is New task's job, not this one's.
 */
export function PlanControl({ run, onOpen, onContinue }: { run: PlanRunState | null; onOpen: () => void; onContinue: () => void }): JSX.Element {
  const s = stateOf(run)
  const paused = s.tone === 'paused'
  return (
    <span className={`fl-plan fl-plan-${s.tone}`}>
      <button type="button" className="btn btn-sm fl-plan-open" onClick={onOpen} title={run ? `${statusLine(run)}. Open the plan.` : 'See the plan, or make one with an interview'}>
        {s.tone === 'done' ? <Icon name="check" size={13} /> : s.tone === 'idle' ? <Icon name="list" size={13} /> : <span className="fl-plan-dot" aria-hidden />}
        Plan
        {s.text && <span className="fl-plan-state">{s.text}</span>}
      </button>
      {paused && (
        <button type="button" className="btn btn-sm btn-primary fl-plan-go" onClick={onContinue} title={run?.status === 'budget' ? 'The work limit is used up: raise it in the plan to continue' : 'Pick the plan up where it stopped'}>
          <Icon name="play" size={13} /> Continue
        </button>
      )}
    </span>
  )
}
