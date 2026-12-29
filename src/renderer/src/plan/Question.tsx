import { useEffect, type CSSProperties, type JSX } from 'react'
import type { InterviewOption } from '../../../shared/plan/interview'
import { detailParts, type Asked } from '../../../shared/plan/interviewTalk'
import { Icon } from '../components/Icon'
import { OptionPreview } from './OptionPreview'

/** The one question on the table: large, with what leads up to it above in a quieter voice. */
export function Question({ asked }: { asked: Asked }): JSX.Element {
  const lead = asked.lead.map((p, i) => (
    <p key={i} className="ivq-lead">
      {p.split('\n').map((line, j) => {
        const item = /^\s*[-*]\s+/.test(line)
        return (
          <span key={j} className={item ? 'ivq-item' : undefined}>
            {line.replace(/^\s*[-*]\s+/, '')}
          </span>
        )
      })}
    </p>
  ))
  return (
    <div className="ivq">
      {lead}
      {asked.ask && <h2>{asked.ask}</h2>}
      {asked.sources.length > 0 && (
        <p className="ivq-sources">
          Read:{' '}
          {asked.sources.map((s) => (
            <button key={s.url} type="button" title={s.url} onClick={() => window.open(s.url)}>
              {s.title}
            </button>
          ))}
        </p>
      )}
    </div>
  )
}

/**
 * The options, side by side and wide enough to read: a picture where there is one, the name, and its parts. A
 * click picks one, and so does its number when nothing is being typed.
 */
export function Options({ options, onPick }: { options: InterviewOption[]; onPick: (o: InterviewOption) => void }): JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null
      if (e.ctrlKey || e.metaKey || e.altKey || t?.closest('input, textarea, [contenteditable]') || document.querySelector('.modal')) return
      const o = options[Number(e.key) - 1]
      if (!o) return
      e.preventDefault()
      onPick(o)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [options, onPick])
  return (
    <div className="ivo" role="group" aria-label="Options" style={{ '--n': options.length } as CSSProperties}>
      {options.map((o, i) => (
        <button
          key={o.label}
          type="button"
          className={`iv-option${o.recommended ? ' iv-option-rec' : ''}`}
          aria-label={`${o.label}${o.recommended ? ' (recommended)' : ''}${o.detail ? `. ${o.detail}` : ''}`}
          onClick={() => onPick(o)}
        >
          {o.preview && <OptionPreview preview={o.preview} />}
          <span className="ivo-head">
            <strong>{o.label}</strong>
            <kbd title={`Press ${i + 1}`}>{i + 1}</kbd>
          </span>
          {o.recommended && (
            <em>
              <Icon name="sparkle" size={11} /> Recommended
            </em>
          )}
          {detailParts(o.detail).map((p, j) => (
            <span key={j} className="ivo-part">
              {p.name && <b>{p.name}</b>}
              {p.text}
            </span>
          ))}
        </button>
      ))}
    </div>
  )
}
