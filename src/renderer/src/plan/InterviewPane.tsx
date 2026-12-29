import { ErrorNote } from '../components/SignIn'
import { InterviewerPip } from './InterviewerPip'
import { Composer } from '../voice/Composer'
import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { askedIn, decidedIn } from '../../../shared/plan/interviewTalk'
import { AssumptionList } from './AssumptionList'
import { DOC_LABEL, PlanSoFar } from './PlanSoFar'
import { Options, Question } from './Question'
import { Trail } from './Trail'
import { Pip } from '../components/Pip'
import { Icon } from '../components/Icon'
import { guessesOf, type AssumptionChange, type InterviewOption, type InterviewState, type PackageFile } from '../../../shared/plan/interview'

type Phase = 'intro' | 'chat' | 'preview'

/**
 * The planning interview: one question at a time fills the stage, with what the
 * person decided on its left and the plan filling in on its right, and at the end the whole package is previewed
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
  onPhase?: (phase: Phase, planned: boolean) => void
}): JSX.Element {
  const [phase, setPhase] = useState<Phase>('intro')
  const [idea, setIdea] = useState('')
  const [st, setSt] = useState<InterviewState | null>(null)
  const planned = Boolean(st?.planned)
  useEffect(() => onPhase?.(phase, planned), [phase, planned, onPhase])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  /** The lead planner's closing pass is running: it takes minutes, not seconds, so say what it is doing. */
  const [planning, setPlanning] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null)
  const [preview, setPreview] = useState<{ files: PackageFile[]; warnings: string[] } | null>(null)
  const [existing, setExisting] = useState<string[]>([])
  const idRef = useRef<string | null>(null)
  const sceneRef = useRef<HTMLDivElement>(null)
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
    sceneRef.current?.scrollTo({ top: 0 })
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

  // One stable function, so the number keys are bound once per question.
  const sendRef = useRef(send)
  sendRef.current = send
  const pick = useCallback((o: InterviewOption) => void sendRef.current(o.detail ? `${o.label} - ${o.detail}` : o.label), [])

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
        <h2>Say what you want, in your own words.</h2>
        <p className="ivh-lead">One question at a time. Every answer is written down.</p>
        <div className="ivh-field">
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
          <h2>Read it over, then save it.</h2>
          <p className="ivh-lead">Nothing is saved or built until you say so.</p>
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
  const messages = st?.messages ?? []
  const decided = decidedIn(messages)
  // While it thinks, the answer just given is what is on the table.
  const question = messages.findLast((m) => m.role === 'agent')
  const options: InterviewOption[] = canAnswer && messages.at(-1)?.role === 'agent' ? (question?.options ?? []) : []
  // Once the plan is laid out, what it guessed takes the stage: the person can settle every guess.
  const settling = Boolean(st?.planned) && !pending
  const assumptionList = st && st.assumptions.length > 0 && (
    <AssumptionList assumptions={st.assumptions} settled={st.settled ?? []} disabled={pending || ended} onSettle={settle} />
  )

  return (
    <div className="iv">
      <Trail decided={decided} asking={pending || canAnswer} />

      <section className="iv-stage" aria-label="The interview">
        <div className="iv-scene" ref={sceneRef}>
          {pending ? (
            <div className="iv-wait" role="status" aria-live="polite">
              <Pip state="review" size={120} hd title="Pip is thinking" />
              {decided.length > 0 && <strong>{decided.at(-1)!.answer}</strong>}
              <span key={doing} className="iv-doing-line">
                {doing || (planning ? 'The lead planner is laying out the build' : 'Thinking it over')}
              </span>
              {planning && <small>This takes a few minutes</small>}
            </div>
          ) : (
            <div key={messages.length} className="iv-turn">
              {question && <Question asked={askedIn(question.text)} />}
              {settling && assumptionList}
              {options.length > 0 && <Options options={options} onPick={pick} />}
            </div>
          )}
        </div>
        <div className={`iv-seat${pending ? ' iv-seat-off' : ''}`}>
          <InterviewerPip owner={`answer:${projectId}`} pending={pending} doing={planning ? 'Laying out the build' : ''} draft={draft} asked={messages.filter((m) => m.role === 'agent').length} ended={ended} options={options.length > 0} />
          <Composer
            id={`answer:${projectId}`}
            value={draft}
            onChange={setDraft}
            fieldRef={answerRef}
            rows={options.length || settling ? 1 : 3}
            disabled={!canAnswer}
            ariaLabel="Your answer"
            placeholder={ended ? 'This interview has ended.' : options.length ? 'Or say it in your own words…' : settling ? 'Anything to change?' : 'Your answer…'}
            onSubmit={() => void send(draft)}
            end={
              <button type="button" className="btn btn-primary btn-sm iv-send" disabled={!canAnswer || !draft.trim()} onClick={() => void send(draft)} title="Send (Ctrl+Enter)">
                <Icon name="arrow" size={13} /> Send
              </button>
            }
          />
        </div>
        {error && <ErrorNote text={error} />}
      </section>

      <PlanSoFar
        st={st}
        ended={ended}
        pending={pending}
        editing={editing}
        setEditing={setEditing}
        onSave={() => void saveEdit()}
        foot={
          <>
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
                Review the plan <Icon name="arrow" size={14} />
              </button>
            )}
          </>
        }
      >
        {!settling && assumptionList}
      </PlanSoFar>
    </div>
  )
}
