import type { JSX } from 'react'
import { STEP_HINT, STEP_LABEL, type Journey as JourneyModel, type JourneyStep } from '../../../shared/plan/journey'
import { Icon } from '../components/Icon'

/**
 * The six steps of a project, Describe to Use it, as one line of dots. Only the step it is on says its name; the
 * others say theirs when pointed at, and each opens the screen that belongs to it.
 */
export function Journey({ journey, onStep }: { journey: JourneyModel; onStep?: (s: JourneyStep) => void }): JSX.Element {
  return (
    <ol className="jr" aria-label="Where this project is">
      {journey.steps.map((s) => (
        <li key={s.id}>
          <button
            type="button"
            className={`jr-step jr-${s.state}${s.state === 'now' && journey.live ? ' jr-live' : ''}`}
            aria-current={s.state === 'now' ? 'step' : undefined}
            disabled={!onStep}
            title={STEP_HINT[s.id]}
            onClick={() => onStep?.(s.id)}
          >
            <span className="jr-n" aria-hidden="true">
              {s.state === 'done' && <Icon name="check" size={9} strokeWidth={3.5} />}
            </span>
            <span className="jr-name">{STEP_LABEL[s.id]}</span>
          </button>
        </li>
      ))}
    </ol>
  )
}
