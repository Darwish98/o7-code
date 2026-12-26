import { useState, type JSX } from 'react'
import { Icon } from '../components/Icon'
import { assumptionKnob, guessesOf, settleKey, type AssumptionChange } from '../../../shared/plan/interview'

/** A change the person has lined up, not sent yet: another option, or their own words. */
type Staged = { option: string } | { text: string }

/**
 * The plan's assumptions, each one settled or still a guess. Keeping one is instant and free; another
 * option, or the person's own words, is lined up and sent together, so the interviewer updates the plan
 * once. The goal it shows is zero guesses, if the person wants that.
 */
export function AssumptionList({
  assumptions,
  settled,
  disabled,
  onSettle
}: {
  assumptions: string[]
  settled: string[]
  disabled: boolean
  onSettle: (changes: AssumptionChange[]) => Promise<void>
}): JSX.Element {
  const [staged, setStaged] = useState<Record<string, Staged>>({})
  const [writing, setWriting] = useState<{ assumption: string; text: string } | null>(null)
  const mine = new Set(settled)
  const guesses = guessesOf(assumptions, settled)
  const lined = Object.entries(staged).filter(([a]) => assumptions.includes(a))
  const unstaged = guesses.filter((a) => !(a in staged))

  const stage = (a: string, s: Staged | null): void =>
    setStaged((all) => {
      const next = { ...all }
      if (s) next[a] = s
      else delete next[a]
      return next
    })

  async function apply(): Promise<void> {
    const changes: AssumptionChange[] = lined.map(([assumption, s]) => ({ assumption, ...s }))
    await onSettle(changes)
    setStaged({})
  }

  return (
    <div className="iv-doc iv-as" aria-label="Guesses to confirm">
      <div className="iv-as-head">
        <h4>Guesses to confirm</h4>
        <span className={`iv-as-count${guesses.length ? '' : ' iv-as-none'}`} title="Guesses are things the AI decided without asking you.">
          {guesses.length ? (
            `${guesses.length} left`
          ) : (
            <>
              <Icon name="check" size={11} /> all confirmed
            </>
          )}
        </span>
      </div>
      <ul className="iv-as-list">
        {assumptions.map((a) => {
          const knob = assumptionKnob(a)
          const isMine = mine.has(settleKey(a))
          const s = staged[a]
          return (
            <li key={a} className={`iv-as-row${isMine ? ' iv-as-mine' : ''}${s ? ' iv-as-staged' : ''}`}>
              <span className="iv-as-mark" title={isMine ? 'Settled by you' : 'Guessed'} aria-label={isMine ? 'Settled by you' : 'Guessed'}>
                {isMine ? <Icon name="check" size={11} strokeWidth={3} /> : '?'}
              </span>
              <span className="iv-as-body">
                {knob ? (
                  <>
                    <span className="iv-as-name">{knob.name}</span>
                    {s && 'text' in s ? (
                      <span className="iv-as-new">{s.text}</span>
                    ) : (
                      <span className="pm-seg iv-as-seg">
                        {knob.options.map((o) => {
                          const on = s && 'option' in s ? s.option === o : knob.value === o
                          return (
                            <button
                              key={o}
                              type="button"
                              disabled={disabled}
                              aria-pressed={on}
                              className={`${on ? 'pm-seg-on' : ''}${s && 'option' in s && s.option === o ? ' pm-seg-try' : ''}`}
                              title={o === knob.value ? (isMine ? 'Your choice' : 'Keep this') : 'Change to this'}
                              onClick={() => {
                                if (o === knob.value) {
                                  stage(a, null)
                                  if (!isMine) void onSettle([{ assumption: a, keep: true }])
                                } else stage(a, { option: o })
                              }}
                            >
                              {o}
                            </button>
                          )
                        })}
                      </span>
                    )}
                  </>
                ) : s && 'text' in s ? (
                  <>
                    <s className="iv-as-old">{a}</s>
                    <span className="iv-as-new">{s.text}</span>
                  </>
                ) : (
                  <span className="iv-as-text">{a}</span>
                )}
                {writing?.assumption === a && (
                  <span className="iv-as-write">
                    <input
                      autoFocus
                      value={writing.text}
                      placeholder="What should it be instead?"
                      maxLength={500}
                      onChange={(e) => setWriting({ assumption: a, text: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && writing.text.trim()) {
                          stage(a, { text: writing.text.trim() })
                          setWriting(null)
                        } else if (e.key === 'Escape') setWriting(null)
                      }}
                    />
                    <button
                      type="button"
                      className="iv-as-btn"
                      disabled={!writing.text.trim()}
                      title="Line it up"
                      onClick={() => {
                        stage(a, { text: writing.text.trim() })
                        setWriting(null)
                      }}
                    >
                      <Icon name="check" size={12} />
                    </button>
                  </span>
                )}
              </span>
              <span className="iv-as-acts">
                {s ? (
                  <button type="button" className="iv-as-btn" disabled={disabled} title="Undo" aria-label="Undo" onClick={() => stage(a, null)}>
                    <Icon name="undo" size={12} />
                  </button>
                ) : (
                  <>
                    {!knob && !isMine && (
                      <button type="button" className="iv-as-btn iv-as-keep" disabled={disabled} title="Keep this" aria-label="Keep this" onClick={() => void onSettle([{ assumption: a, keep: true }])}>
                        <Icon name="check" size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="iv-as-btn"
                      disabled={disabled}
                      title={knob ? 'Something else' : 'Change this'}
                      aria-label={knob ? 'Something else' : 'Change this'}
                      onClick={() => setWriting(writing?.assumption === a ? null : { assumption: a, text: '' })}
                    >
                      <Icon name="pencil" size={12} />
                    </button>
                  </>
                )}
              </span>
            </li>
          )
        })}
      </ul>
      {(lined.length > 0 || unstaged.length > 1) && (
        <div className="iv-as-foot">
          {unstaged.length > 1 && (
            <button type="button" className="btn btn-sm" disabled={disabled} title="Every remaining guess becomes your decision, as it is." onClick={() => void onSettle(unstaged.map((a) => ({ assumption: a, keep: true })))}>
              Keep the rest
            </button>
          )}
          {lined.length > 0 && (
            <button type="button" className="btn btn-sm btn-primary" disabled={disabled} title="The interviewer updates the plan to match, in one short turn." onClick={() => void apply()}>
              Apply {lined.length} change{lined.length === 1 ? '' : 's'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
