import { useEffect, useRef, type CSSProperties, type JSX } from 'react'
import { gap } from '../../../shared/speech'
import { Icon } from '../components/Icon'
import { useVoice, voice } from './voice'

const LIVE = new Set(['listening', 'hearing', 'writing', 'loading'])
/** Held longer than this, the mic is push-to-talk: it stops when let go. */
const HOLD_MS = 450

/**
 * The mic for one text box: click, talk, and the words appear as you speak. The first time, it asks before
 * downloading the speech model; voice never leaves the computer.
 */
export function VoiceButton({ id, onText, disabled, size = 'sm', labelled }: { id: string; onText: (text: string) => void; disabled?: boolean; size?: 'sm' | 'md'; labelled?: boolean }): JSX.Element {
  const v = useVoice()
  const mine = v.owner === id
  const live = mine && LIVE.has(v.phase)
  // The latest handler, so text from a piece still being written lands in the box as it is now.
  const handler = useRef(onText)
  handler.current = onText
  const say = (t: string): void => handler.current(t)
  const pressed = useRef<{ at: number; wasLive: boolean } | null>(null)

  // Stop listening when the box goes away.
  useEffect(() => () => (voice.get().owner === id && voice.get().phase !== 'downloading' ? voice.stop() : undefined), [id])

  const title = !mine
    ? 'Talk instead of typing. Click to start, or hold to talk.'
    : v.phase === 'loading'
      ? 'Getting ready to listen…'
      : v.phase === 'hearing'
        ? 'Listening. Words appear as you talk. Click to stop.'
        : v.phase === 'writing'
          ? 'Settling the last words…'
          : v.phase === 'listening'
            ? 'Listening. Click to stop.'
            : v.phase === 'error'
              ? v.error
              : 'Talk instead of typing'

  return (
    <span className="vb-wrap">
      <button
        type="button"
        className={`vb vb-${size}${labelled ? ' vb-pill' : ''}${live ? ` vb-live vb-${v.phase}` : ''}${mine && v.phase === 'error' ? ' vb-error' : ''}`}
        disabled={disabled && !live}
        aria-pressed={live}
        aria-label={title}
        title={title}
        style={live ? ({ '--lv': v.level.toFixed(2) } as CSSProperties) : undefined}
        // A click turns listening on or off. Held down, it listens only while held, like Claude Code's hold to talk.
        onPointerDown={(e) => {
          if (e.button !== 0) return
          pressed.current = { at: Date.now(), wasLive: live }
          if (!live) void voice.start(id, say)
        }}
        onPointerUp={() => {
          const p = pressed.current
          pressed.current = null
          if (!p) return
          if (p.wasLive) voice.stop()
          else if (Date.now() - p.at > HOLD_MS) voice.stop()
        }}
        onPointerLeave={() => {
          const p = pressed.current
          if (p && !p.wasLive && Date.now() - p.at > HOLD_MS) {
            pressed.current = null
            voice.stop()
          }
        }}
        onClick={(e) => {
          // Keyboard (Enter or Space) has no pointer: it toggles.
          if (e.detail === 0) live ? voice.stop() : void voice.start(id, say)
        }}
      >
        {live && v.phase !== 'loading' ? (
          <span className="vb-bars" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
        ) : (
          <Icon name="mic" size={size === 'md' ? 16 : 14} />
        )}
        {labelled && <span className="vb-label">{!live ? 'Talk' : v.phase === 'loading' ? 'Starting' : 'Stop'}</span>}
      </button>
      {mine && v.phase === 'need-model' && (
        <span className="vb-pop" role="dialog" aria-label="Talk instead of typing">
          <strong>
            <Icon name="mic" size={14} /> Talk instead of typing
          </strong>
          <span>Agent Ship writes down what you say, on this computer. Your voice never leaves it.</span>
          <span className="vb-pop-small">This needs a speech model: {v.mb} MB, downloaded once from Hugging Face.</span>
          <span className="vb-pop-actions">
            <button type="button" className="btn btn-sm" onClick={() => voice.cancel()}>
              Not now
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void voice.download(id, say)}>
              Download {v.mb} MB
            </button>
          </span>
        </span>
      )}
      {mine && v.phase === 'downloading' && (
        <span className="vb-pop" role="status">
          <strong>Getting the speech model…</strong>
          <span className="vb-progress">
            <span style={{ width: `${Math.round(v.progress * 100)}%` }} />
          </span>
          <span className="vb-pop-actions">
            <span className="vb-pop-small">{Math.round(v.progress * 100)}%</span>
            <button type="button" className="btn btn-sm" onClick={() => voice.cancel()}>
              Stop
            </button>
          </span>
        </span>
      )}
      {mine && v.phase === 'error' && (
        <span className="vb-pop vb-pop-error" role="alert">
          <span>{v.error}</span>
          <span className="vb-pop-actions">
            <button type="button" className="btn btn-sm" onClick={() => voice.cancel()}>
              OK
            </button>
          </span>
        </span>
      )}
    </span>
  )
}

/** Adds spoken words to what is already typed, with a space between where the language has them. */
export const withSpoken = (typed: string, spoken: string): string => (typed.trim() ? `${typed.trimEnd()}${gap(typed.trimEnd(), spoken)}${spoken}` : spoken)
