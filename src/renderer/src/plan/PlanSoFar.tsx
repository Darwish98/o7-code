import type { JSX, ReactNode } from 'react'
import type { InterviewState, SectionState } from '../../../shared/plan/interview'
import { PLAN_TEMPLATE } from '../../../shared/plan/planTemplate'
import { Icon } from '../components/Icon'

const STATUS_LABEL: Record<SectionState['status'], string> = { empty: 'Not yet', partial: 'In progress', ready: 'Settled' }

/** The plan's documents, named for what they hold rather than their file names. */
export const DOC_LABEL: Record<string, string> = { overview: 'What it is', direction: 'How it looks and feels', design: 'How it is built', plan: 'The tasks' }

/** A part's name in plain words; the plan files keep their own headings. */
const PART_LABEL: Record<string, string> = {
  'Non-goals': 'Not doing',
  'Done when': 'Finished when',
  Roadmap: 'Phases',
  Assumptions: 'Guesses to confirm',
  'Signature moments': 'Moments people remember',
  'First minute': 'The first minute',
  Stack: 'Tools and tech',
  Constraints: 'Limits',
  Items: 'Tasks',
  'Not part of this build loop': 'Left for you to do'
}
const partName = (title: string): string => PART_LABEL[title] ?? title

/** The plan as it fills in beside the interview: each document, its parts, and any part open to edit by hand. */
export function PlanSoFar({
  st,
  ended,
  pending,
  editing,
  setEditing,
  onSave,
  children,
  foot
}: {
  st: InterviewState | null
  ended: boolean
  pending: boolean
  editing: { key: string; text: string } | null
  setEditing: (e: { key: string; text: string } | null) => void
  onSave: () => void
  children?: ReactNode
  /** The way on, held at the bottom. */
  foot?: ReactNode
}): JSX.Element {
  const required = st?.sections.filter((s) => s.required) ?? []
  const readyCount = required.filter((s) => s.status === 'ready').length
  return (
    <div className="iv-plan" aria-label="Your plan so far">
      <h3 className="iv-plan-title">Your plan so far</h3>
      <div className="iv-meter" title="Parts of the plan settled">
        <div className="iv-meter-fill" style={{ width: `${Math.round((st?.readiness ?? 0) * 100)}%` }} />
      </div>
      <div className="iv-meter-label">
        {st?.buildable ? 'Ready to build: every part is settled' : `${readyCount} of ${required.length} parts settled`}
        {st ? <span title="What this interview has used so far, at API prices">{` · $${st.spentUsd.toFixed(2)} used`}</span> : ''}
      </div>
      {PLAN_TEMPLATE.filter((doc) => st?.sections.some((x) => x.doc === doc.id && (x.content || editing?.key === x.key))).map((doc) => {
        const mine = (st?.sections ?? []).filter((x) => x.doc === doc.id)
        const settled = mine.filter((x) => x.status === 'ready').length
        // A document whose every part is settled folds to one line; open it to read or edit.
        const done = mine.every((x) => !x.required || x.status === 'ready') && !mine.some((x) => editing?.key === x.key)
        return (
        <details key={`${doc.id}:${done}`} className="iv-doc" open={!done}>
          <summary className="iv-doc-head">
            <h4>{DOC_LABEL[doc.id] ?? doc.title}</h4>
            <span>{done ? `${settled} settled` : `${settled} of ${mine.length} settled`}</span>
            <Icon name="chevron" size={12} className="iv-doc-chev" />
          </summary>
          {st?.sections
            .filter((x) => x.doc === doc.id && (x.content || editing?.key === x.key))
            .map((x) => (
              <div key={x.key} className={`iv-sec iv-${x.status}`}>
                <div className="iv-sec-head">
                  <span className="iv-dot" aria-hidden />
                  <span className="iv-sec-title">
                    {partName(x.title)}
                    {x.required ? '' : ' (optional)'}
                  </span>
                  <span className="iv-sec-status">{x.edited ? 'Yours' : STATUS_LABEL[x.status]}</span>
                  {!ended && editing?.key !== x.key && (
                    <button type="button" className="iv-edit" disabled={pending} onClick={() => setEditing({ key: x.key, text: x.content })}>
                      Edit
                    </button>
                  )}
                </div>
                {editing?.key === x.key ? (
                  <div className="iv-editor">
                    <textarea rows={5} value={editing.text} onChange={(e) => setEditing({ key: x.key, text: e.target.value })} />
                    <div className="iv-editor-actions">
                      <button type="button" className="btn" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                      <button type="button" className="btn btn-primary" onClick={() => onSave()}>
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  x.content && <div className="iv-sec-body">{x.content}</div>
                )}
              </div>
            ))}
        </details>
        )
      })}
      {(() => {
        const left = (st?.sections ?? []).filter((x) => !x.content && editing?.key !== x.key)
        if (!left.length) return null
        return (
          <details className="iv-left">
            <summary>
              {(() => {
                const need = left.filter((x) => x.required).length
                const extra = left.length - need
                return need ? `${need} part${need === 1 ? '' : 's'} not started yet${extra ? ` · ${extra} optional` : ''}` : `${extra} optional part${extra === 1 ? '' : 's'} left`
              })()}
              <span>{left.some((x) => x.required) ? 'The interview asks about these, or write one yourself' : 'Not needed to build. Write one in if you like'}</span>
            </summary>
            <p className="iv-open">
              {left.map((x) => (
                <button key={x.key} type="button" className="iv-open-chip" disabled={pending || ended} title="Write this part yourself" onClick={() => setEditing({ key: x.key, text: '' })}>
                  {partName(x.title)}
                </button>
              ))}
            </p>
          </details>
        )
      })()}
      {children}
      {foot && <div className="iv-foot">{foot}</div>}
    </div>
  )
}
