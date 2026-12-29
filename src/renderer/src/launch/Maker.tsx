import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import { FILM, PICTURE } from '../../../../config/limits'
import { STUDIO_STEPS, type Kind } from '../../../shared/film/film'
import type { LaunchStory } from '../../../shared/launch'
import { ask } from '../components/Confirm'
import { Icon } from '../components/Icon'
import { Pip } from '../components/Pip'
import { kept, keep } from './keep'
import { useStudio } from './useStudio'

const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

const WORDS = {
  film: { thing: 'video', make: 'Make the video', making: 'Making the video', change: 'Change something… “slower opening, end on the map”', wish: 'Anything it must show? (optional)', limits: FILM },
  picture: { thing: 'picture', make: 'Design it', making: 'Designing the picture', change: 'Change something… “bigger name, darker”', wish: 'Anything it must say? (optional)', limits: PICTURE }
} as const

/**
 * One thing an agent makes to show the product with: the demo video, or the picture to share. One button starts it;
 * while the agent works the screen shows what it is doing and how it looks so far. Afterwards it is shown here, and a
 * change is asked for in words. `empty` is what stands there before there is one; `tools` are its own extra buttons.
 */
export function Maker({ kind, projectId, story, empty, tools, wish, wishFrom = 0 }: { kind: Kind; projectId: string; story: LaunchStory; empty: ReactNode; tools?: ReactNode; /** Words put in the box for the person, when there is a reason to change it: something of theirs newer than what was made. */ wish?: string; wishFrom?: number }): JSX.Element {
  const { state, src } = useStudio(kind, projectId)
  const [note, setNote] = useState(() => kept(projectId, kind))
  const [saved, setSaved] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  const w = WORDS[kind]
  const made = state?.made ?? null
  const busy = state?.busy ?? null
  const hint = made && wish && wishFrom > made.madeAt ? wish : ''
  const words = note.trim() || hint

  const write = (v: string): void => {
    keep(projectId, kind, v)
    setNote(v)
  }
  async function make(change: boolean): Promise<void> {
    if (!change && made && !(await ask({ title: `Make a new ${w.thing}?`, body: `A new one is designed from the start, with up to $${w.limits.maxUsd} of your usage. You can go back to this one.`, ok: 'Make a new one' }))) return
    if (change && !words) return field.current?.focus()
    const started = await window.agentShip.studioMake({ kind, projectId, name: story.name, line: story.line, goals: story.goals.filter((g) => g.works).map((g) => g.title), link: story.link, shot: kept(projectId, 'shot'), note: words, change })
    if (started) write('')
  }
  useEffect(() => setSaved(0), [projectId])

  const steps = STUDIO_STEPS[kind]
  const at = busy ? steps.findIndex((s) => s.id === busy.step) : -1
  const isSaved = made !== null && saved === made.madeAt
  const save = made && (
    <button type="button" className={`btn lf-save${words ? '' : ' btn-primary'}`} onClick={() => void window.agentShip.studioSave(kind, projectId, story.name).then((file) => file && setSaved(made.madeAt))}>
      <Icon name={isSaved ? 'check' : 'download'} size={14} /> {isSaved ? 'Saved' : `Save ${w.thing}`}
    </button>
  )
  return (
    <div className={`lf lf-${kind}`}>
      <div className={`lf-screen${busy ? ' lf-on' : ''}`}>
        {busy ? (
          <>
            {busy.frame ? <img src={busy.frame} alt="" /> : <Pip state="working" size={kind === 'film' ? 132 : 96} hd title={`Pip: ${w.making}`} />}
            <div className="lf-now" role="status" aria-live="polite">
              <span key={busy.line}>{busy.line}</span>
              {busy.step === 'film' && <b>{Math.round(busy.done * 100)}%</b>}
            </div>
          </>
        ) : made ? (
          src && (kind === 'film' ? <video key={src} src={src} controls loop playsInline aria-label={`The demo video of ${story.name}`} /> : <img key={src} className="lf-in" src={src} alt={`The picture to share ${story.name} with`} />)
        ) : (
          empty
        )}
      </div>

      {busy ? (
        <div className="lf-bar">
          <ol className="lf-steps" aria-label={w.making}>
            {steps.map((s, i) => (
              <li key={s.id} className={i < at ? 'lf-done' : i === at ? 'lf-at' : ''} aria-current={i === at ? 'step' : undefined}>
                <i>{i < at && <Icon name="check" size={10} strokeWidth={3.5} />}</i>
                {s.title}
              </li>
            ))}
          </ol>
          <button type="button" className="btn" onClick={() => void window.agentShip.studioStop(kind, projectId)}>
            <Icon name="stop" size={13} /> Stop
          </button>
        </div>
      ) : (
        <>
          <form
            className="lf-bar"
            onSubmit={(e) => {
              e.preventDefault()
              void make(made !== null)
            }}
          >
            <input ref={field} value={note} maxLength={2000} placeholder={made ? hint || w.change : w.wish} aria-label={made ? `What to change about the ${w.thing}` : `What the ${w.thing} must show`} onChange={(e) => write(e.target.value)} />
            <button type="submit" className={`btn${made && !words ? '' : ' btn-primary'}`} disabled={!state || (made !== null && !words)} title={`Uses up to $${made ? w.limits.changeUsd : w.limits.maxUsd} of your usage`}>
              <Icon name="sparkle" size={14} /> {made ? 'Change it' : w.make}
            </button>
            {!tools && save}
          </form>
          {tools && (
            <div className="lf-bar">
              {tools}
              {save}
            </div>
          )}
          <p className="lf-foot">
            {made ? (
              <>
                <span title="At API prices">
                  {kind === 'film' && `${clock(made.length)} · 1080p · `}${made.costUsd.toFixed(2)} used
                </span>
                {made.undo && (
                  <button type="button" onClick={() => void window.agentShip.studioUndo(kind, projectId)} title="Swap with the version before it">
                    <Icon name="undo" size={12} /> Other version
                  </button>
                )}
                <button type="button" onClick={() => void make(false)}>
                  <Icon name="retry" size={12} /> Start over
                </button>
              </>
            ) : (
              <span>Never more than ${w.limits.maxUsd} of your usage. Nothing is posted.</span>
            )}
          </p>
        </>
      )}
      {state?.error && !busy && (
        <p className="lh-error" role="alert">
          {state.error}
        </p>
      )}
    </div>
  )
}
