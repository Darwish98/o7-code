import { ErrorNote } from '../components/SignIn'
import { InterviewerPip } from './InterviewerPip'
import { Composer } from '../voice/Composer'
import { useEffect, useRef, useState, type JSX } from 'react'
import { PLAN_TEMPLATE } from '../../../shared/plan/planTemplate'
import { OptionPreview } from './OptionPreview'
import { AssumptionList } from './AssumptionList'
import { Icon } from '../components/Icon'
import { guessesOf, type AssumptionChange, type InterviewOption, type InterviewState, type PackageFile, type SectionState } from '../../../shared/plan/interview'

type Phase = 'intro' | 'chat' | 'preview'

const STATUS_LABEL: Record<SectionState['status'], string> = { empty: 'Not yet', partial: 'In progress', ready: 'Settled' }

/** The plan's documents, named for what they hold rather than their file names. */
const DOC_LABEL: Record<string, string> = { overview: 'What it is', direction: 'How it looks and feels', design: 'How it is built', plan: 'The tasks' }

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

/**
 * The planning interview: an agent interviews the person, a "plan so far"
 * panel fills in as they talk, and at the end the whole package is previewed
 * before anything is written. All the logic lives in the main process; this
 * only shows its state and sends the person's answers and edits.
 */
export function InterviewPane({
  projectId,
  projectName,
  onBusy,
  onWritten,
  onClose,
  onPhase
}: {
  projectId: string
  projectName: string
  /** True while anything is in flight, so the dialog cannot be closed from under it. */
  onBusy: (busy: boolean) => void
  onWritten: () => void
  onClose: () => void
  /** Which step of the journey this is: describing, picking, or looking at the plan before it is written. */
  onPhase?: (phase: Phase) => void
}): JSX.Element {
  const [phase, setPhase] = useState<Phase>('intro')
  const [idea, setIdea] = useState('')
  const [st, setSt] = useState<InterviewState | null>(null)
  const planned = Boolean(st?.planned)
  useEffect(() => onPhase?.(phase === 'chat' && planned ? 'preview' : phase), [phase, planned, onPhase])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  /** The lead planner's closing pass is running: it takes minutes, not seconds, so say what it is doing. */
  const [planning, setPlanning] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null)
  const [preview, setPreview] = useState<{ files: PackageFile[]; warnings: string[] } | null>(null)
  const [existing, setExisting] = useState<string[]>([])
  const idRef = useRef<string | null>(null)
  const logRef = useRef<HTMLDivElement>(null)
  const ideaRef = useRef<HTMLTextAreaElement>(null)
  const answerRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => onBusy(pending), [pending, onBusy])
  /** What the interviewer is doing this moment, as it streams in. */
  const [doing, setDoing] = useState('')
  useEffect(
    () =>
      window.agentShip.onInterviewActivity((a) => {
        if (!idRef.current || a.id === idRef.current) setDoing(a.line)
      }),
    []
  )
  useEffect(() => {
    if (!pending) setDoing('')
  }, [pending])
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [st?.messages.length, pending])
  // Leaving with a turn running must not leave a session spending money.
  useEffect(
    () => () => {
      if (idRef.current) void window.agentShip.interviewCancel(idRef.current)
    },
    []
  )

  function take(next: InterviewState | null): InterviewState | null {
    if (!next) {
      setError('The interview could not be reached.')
      return null
    }
    idRef.current = next.id || idRef.current
    setSt(next)
    setError(next.error ?? '')
    return next
  }

  async function begin(): Promise<void> {
    setPending(true)
    setError('')
    setPhase('chat')
    take(await window.agentShip.interviewStart(projectId, idea))
    setPending(false)
  }

  async function send(text: string): Promise<void> {
    if (!st || pending || !text.trim()) return
    setPending(true)
    setError('')
    const before = st.messages.length
    // Show the answer straight away; the state that comes back replaces it.
    setSt({ ...st, messages: [...st.messages, { role: 'user', text: text.trim() }] })
    setDraft('')
    const next = take(await window.agentShip.interviewAnswer(st.id, text))
    // A turn that failed leaves the answer unsent: put it back to send again.
    if (next && next.messages.length <= before) setDraft(text)
    setPending(false)
  }

  async function enough(): Promise<void> {
    if (!st || pending) return
    setPending(true)
    setPlanning(true)
    setError('')
    const next = take(await window.agentShip.interviewFinish(st.id))
    setPending(false)
    setPlanning(false)
    // With guesses left, the person stays here to settle them first (or goes on with Review the plan).
    if (next && !next.error && !guessesOf(next.assumptions, next.settled).length) void review()
  }

  /** Keeping an assumption is instant; a change has the interviewer update the plan, which takes a turn. */
  async function settle(changes: AssumptionChange[]): Promise<void> {
    if (!st || pending || !changes.length) return
    const turn = changes.some((c) => !('keep' in c))
    if (turn) setPending(true)
    setError('')
    take(await window.agentShip.interviewSettle(st.id, changes))
    if (turn) setPending(false)
  }

  async function saveEdit(): Promise<void> {
    if (!st || !editing) return
    const next = await window.agentShip.interviewEdit(st.id, editing.key, editing.text)
    setEditing(null)
    take(next)
  }

  async function review(): Promise<void> {
    if (!st && !idRef.current) return
    const p = await window.agentShip.interviewPreview(idRef.current!)
    if (!p) {
      setError('The interview could not be reached.')
      return
    }
    setPreview(p)
    setExisting([])
    setPhase('preview')
  }

  async function write(overwrite: boolean): Promise<void> {
    if (!idRef.current) return
    setPending(true)
    setError('')
    const r = await window.agentShip.interviewWrite(idRef.current, overwrite)
    setPending(false)
    if (r.ok) {
      idRef.current = null // written: nothing left to cancel
      onWritten()
    } else if (r.existing?.length) {
      setExisting(r.existing)
    } else {
      setError(r.error)
    }
  }

  if (phase === 'intro') {
    return (
      <div className="ivh">
        <p className="ivh-kicker">1 · Describe it</p>
        <h2>Say what you want, in your own words.</h2>
        <p className="ivh-lead">No prompt craft. Agent Ship asks one question at a time and writes every answer down, so the builders never guess in silence.</p>
        <div className="ivh-field">
          <span id="ivh-idea-label">What do you want {projectName} to be?</span>
          <Composer id={`idea:${projectId}`} value={idea} onChange={setIdea} fieldRef={ideaRef} rows={4} autoFocus ariaLabel={`What do you want ${projectName} to be?`} placeholder="As rough as you like. e.g. A to-do list that feels like a paper notebook." />
        </div>
        <div className="ivh-go">
          <button type="button" className="btn btn-primary btn-lg" disabled={!idea.trim()} onClick={() => void begin()}>
            Start the interview <Icon name="arrow" size={15} />
          </button>
          <span>Usually $1 to $3 of your usage, never more than $8. Nothing is written until you approve it.</span>
        </div>
      </div>
    )
  }

  if (phase === 'preview' && preview) {
    return (
      <>
        <div className="ivr-head">
          <p className="ivh-kicker">3 · Your plan</p>
          <h2>Read it over, then save it.</h2>
          <p className="ivh-lead">This is exactly what goes into the project. Nothing is saved, and nothing is built, until you say so.</p>
        </div>
        {preview.warnings.length > 0 && (
          <div className="iv-warn">
            <strong>Still open:</strong>
            <ul>
              {preview.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
            They are marked in the plan. Go back and keep talking, or save it as it is.
          </div>
        )}
        <div className="ivr-files">
          {preview.files.map((f) => {
            const doc = /(OVERVIEW|DIRECTION|DESIGN|PLAN)\.md$/i.exec(f.path)?.[1]?.toLowerCase()
            return (
              <details key={f.path} className="ivr-file" open={f.path.endsWith('PLAN.md')}>
                <summary>
                  <Icon name="file" size={14} />
                  <strong>{(doc && DOC_LABEL[doc]) || f.path}</strong>
                  <code>{f.path}</code>
                  <Icon name="chevron" size={12} className="iv-doc-chev" />
                </summary>
                <div className="ivr-body">{f.content.replace(/^#+\s*/gm, '').replace(/\*\*/g, '')}</div>
              </details>
            )
          })}
        </div>
        {existing.length > 0 && (
          <div className="modal-error">
            {existing.join(', ')} already {existing.length === 1 ? 'exists' : 'exist'} in this project. Writing replaces {existing.length === 1 ? 'it' : 'them'}.
          </div>
        )}
        {error && <ErrorNote text={error} />}
        <div className="modal-actions">
          <button type="button" className="btn" disabled={pending} onClick={() => setPhase('chat')}>
            Back to the interview
          </button>
          {existing.length > 0 ? (
            <button type="button" className="btn btn-primary" disabled={pending} onClick={() => void write(true)}>
              Replace and save
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={pending} onClick={() => void write(false)}>
              {pending ? 'Saving…' : 'Save the plan'}
            </button>
          )}
        </div>
      </>
    )
  }

  const ended = st?.status === 'stopped' || st?.status === 'finished'
  const canAnswer = !!st && !pending && !ended
  const required = st?.sections.filter((s) => s.required) ?? []
  const readyCount = required.filter((s) => s.status === 'ready').length
  const last = st?.messages.at(-1)
  const options: InterviewOption[] = !pending && last?.role === 'agent' ? (last.options ?? []) : []
  // Once the plan is laid out, what it guessed comes first: the person can settle every guess.
  const assumptionList = st && st.assumptions.length > 0 && (
    <AssumptionList assumptions={st.assumptions} settled={st.settled ?? []} disabled={pending || ended} onSettle={settle} />
  )

  return (
    <>
      <div className="iv">
        <div className="iv-chat">
          <div className="iv-log" ref={logRef}>
            {st?.messages.map((m, i) => (
              <div key={i} className={`iv-msg iv-${m.role}`}>
                {m.text}
              </div>
            ))}
            {pending && (
              <div className="iv-msg iv-agent iv-thinking" role="status" aria-live="polite">
                <span className="iv-doing">
                  <span key={doing} className="iv-doing-line">
                    {doing || (planning ? 'The lead planner is laying out the build' : 'Thinking it over')}
                  </span>
                  {planning && <small>This takes a few minutes</small>}
                </span>
              </div>
            )}
          </div>
          {options.length > 0 && canAnswer && (
            <div className={`iv-options${options.some((o) => o.preview) ? ' iv-options-visual' : ''}`} role="group" aria-label="Options">
              {options.map((o) => (
                <button
                  key={o.label}
                  type="button"
                  className={`iv-option${o.preview ? ' iv-option-visual' : ''}${o.recommended ? ' iv-option-rec' : ''}`}
                  title={o.detail}
                  aria-label={`${o.label}${o.recommended ? ' (recommended)' : ''}${o.detail ? `. ${o.detail}` : ''}`}
                  onClick={() => void send(o.detail ? `${o.label} - ${o.detail}` : o.label)}
                >
                  {o.preview && <OptionPreview preview={o.preview} />}
                  <span className="iv-option-text">
                    <strong>{o.label}</strong>
                    {o.recommended && <em>Recommended</em>}
                    {o.detail && <small>{o.detail}</small>}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="iv-seat">
          <InterviewerPip owner={`answer:${projectId}`} pending={pending} doing={planning ? 'Laying out the build' : ''} draft={draft} asked={st?.messages.filter((m) => m.role === 'agent').length ?? 0} ended={ended} />
          <Composer
            id={`answer:${projectId}`}
            value={draft}
            onChange={setDraft}
            fieldRef={answerRef}
            rows={2}
            disabled={!canAnswer}
            ariaLabel="Your answer"
            placeholder={ended ? 'This interview has ended.' : options.length ? 'Or say it in your own words…' : 'Your answer…'}
            onSubmit={() => void send(draft)}
            end={
              <button type="button" className="btn btn-primary btn-sm iv-send" disabled={!canAnswer || !draft.trim()} onClick={() => void send(draft)} title="Send (Ctrl+Enter)">
                <Icon name="arrow" size={13} /> Send
              </button>
            }
          />
          </div>
        </div>

        <div className="iv-plan" aria-label="Your plan so far">
          <h3 className="iv-plan-title">Your plan so far</h3>
          <div className="iv-meter" title="Parts of the plan settled">
            <div className="iv-meter-fill" style={{ width: `${Math.round((st?.readiness ?? 0) * 100)}%` }} />
          </div>
          <div className="iv-meter-label">
            {st?.buildable ? 'Ready to build: every part is settled' : `${readyCount} of ${required.length} parts settled`}
            {st ? <span title="What this interview has used so far, at API prices">{` · $${st.spentUsd.toFixed(2)} used`}</span> : ''}
          </div>
          {st?.planned && assumptionList}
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
                          <button type="button" className="btn btn-primary" onClick={() => void saveEdit()}>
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
          {!st?.planned && assumptionList}
        </div>
      </div>

      {error && <ErrorNote text={error} />}
      <div className="modal-actions">
        {!ended && !st?.buildable && (
          <button type="button" className="btn" disabled={pending || !st?.turns} onClick={() => void enough()} title="The interviewer fills every remaining gap and marks what it assumed.">
            Write the rest for me
          </button>
        )}
        {(st?.buildable || ended) && (
          <button
            type="button"
            className={`btn${st?.buildable ? ' btn-primary' : ''}`}
            disabled={pending}
            onClick={() => void (st?.planned || st?.status === 'finished' ? review() : enough())}
            title={st?.planned ? undefined : 'The lead planner first lays the build out from everything said.'}
          >
            Review the plan
          </button>
        )}
      </div>
    </>
  )
}
