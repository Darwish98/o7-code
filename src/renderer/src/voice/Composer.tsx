import { useRef, type CSSProperties, type JSX, type ReactNode, type RefObject } from 'react'
import { Ink } from './Ink'
import { useVoice } from './voice'
import { VoiceButton, withSpoken } from './VoiceButton'

const LIVE = new Set(['listening', 'hearing', 'writing'])
/** A fixed, uneven profile for the wave, so it looks like a voice and not a bar chart. */
const WAVE = [0.35, 0.6, 0.9, 0.55, 1, 0.7, 0.45, 0.8, 0.6, 0.95, 0.5, 0.75, 0.4, 0.85, 0.65, 0.3, 0.7, 0.9, 0.5, 0.6, 0.35, 0.8, 0.55, 0.4, 0.7, 1, 0.6, 0.85, 0.45, 0.75, 0.5, 0.9, 0.4, 0.65, 0.3, 0.55]

/**
 * A text box you can type into or talk into. The talk bar sits under the text, inside the same box: one button
 * to talk, and while it listens the box glows with your voice, a wave runs along the bar, and the words appear
 * in the text as you say them.
 */
export function Composer({
  id,
  value,
  onChange,
  placeholder,
  rows = 4,
  autoFocus,
  disabled,
  onSubmit,
  fieldRef,
  ariaLabel,
  end,
  enterSends
}: {
  /** Which mic this is: one box at a time listens. */
  id: string
  value: string
  onChange: (next: string | ((prev: string) => string)) => void
  placeholder?: string
  rows?: number
  autoFocus?: boolean
  disabled?: boolean
  /** Ctrl+Enter (or Cmd+Enter). */
  onSubmit?: () => void
  fieldRef?: RefObject<HTMLTextAreaElement | null>
  ariaLabel?: string
  /** The right end of the talk bar: a hint or a Send button. */
  end?: ReactNode
  /** Plain Enter submits (Shift+Enter is a new line), for short notes. */
  enterSends?: boolean
}): JSX.Element {
  const own = useRef<HTMLTextAreaElement>(null)
  const field = fieldRef ?? own
  const v = useVoice()
  const mine = v.owner === id
  const live = mine && LIVE.has(v.phase)
  const status = !mine
    ? null
    : v.phase === 'loading'
      ? 'Getting ready to listen…'
      : v.phase === 'hearing'
        ? null
        : v.phase === 'listening'
          ? 'Listening. Go ahead'
          : v.phase === 'writing'
            ? 'Writing it down…'
            : null
  return (
    <div
      className={`cmp${live ? ' cmp-live' : ''}${mine && v.phase === 'hearing' ? ' cmp-hearing' : ''}${disabled ? ' cmp-off' : ''}`}
      style={live ? ({ '--lv': v.level.toFixed(2) } as CSSProperties) : undefined}
      onMouseDown={(e) => {
        // A click on the box's padding or bar background still lands in the text.
        if (!(e.target as HTMLElement).closest('textarea, button, a, input, select')) {
          e.preventDefault()
          field.current?.focus()
        }
      }}
    >
      <textarea
        ref={field}
        className="cmp-field"
        rows={rows}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (onSubmit && e.key === 'Enter' && (e.ctrlKey || e.metaKey || (enterSends && !e.shiftKey))) {
            e.preventDefault()
            onSubmit()
          }
        }}
      />
      <Ink id={id} value={value} field={field} />
      <div className="cmp-bar">
        <VoiceButton id={id} labelled disabled={disabled} onText={(t) => onChange((d) => withSpoken(d, t))} />
        {mine && v.phase === 'hearing' ? (
          <span className="cmp-wave" aria-hidden="true">
            {WAVE.map((h, i) => (
              <i key={i} style={{ '--h': h, animationDelay: `${(i % 6) * -0.13}s` } as CSSProperties} />
            ))}
          </span>
        ) : (
          <span className="cmp-status">{status ?? (live ? '' : 'Click to talk, or hold while you speak')}</span>
        )}
        {end && <span className="cmp-end">{end}</span>}
      </div>
    </div>
  )
}
