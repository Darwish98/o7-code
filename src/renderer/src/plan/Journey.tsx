import type { JSX } from 'react'
import { STEP_HINT, STEP_LABEL, type Journey as JourneyModel, type JourneyStep } from '../../../shared/plan/journey'
import { Icon } from '../components/Icon'

/**
 * The six steps of a project, Describe to Preview, as one bar: what is done carries a tick, the step it is on
 * is filled, and each step opens the screen that belongs to it. `compact` is the same journey as six dots,
 * for a list of projects.
 */
export function Journey({ journey, onStep, compact = false }: { journey: JourneyModel; onStep?: (s: JourneyStep) => void; compact?: boolean }): JSX.Element {
  if (compact) {
    const i = journey.steps.findIndex((s) => s.state === 'now')
    return (
      <span className="jr-dots" role="img" aria-label={`Step ${i + 1} of 6: ${STEP_LABEL[journey.at]}`} title={`Step ${i + 1} of 6: ${STEP_LABEL[journey.at]}`}>
        {journey.steps.map((s) => (
          <i key={s.id} className={`jr-dot jr-dot-${s.state}${s.state === 'now' && journey.live ? ' jr-live' : ''}`} />
        ))}
      </span>
    )
  }
  return (
    <ol className="jr" aria-label="Where this project is">
      {journey.steps.map((s, i) => (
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
              {s.state === 'done' ? <Icon name="check" size={11} strokeWidth={3} /> : i + 1}
            </span>
            {STEP_LABEL[s.id]}
          </button>
        </li>
      ))}
    </ol>
  )
}
