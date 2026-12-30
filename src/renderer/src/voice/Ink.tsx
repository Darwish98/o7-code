import { useEffect, useLayoutEffect, useRef, useState, type JSX, type RefObject } from 'react'
import { gap } from '../../../shared/speech'
import { useVoice } from './voice'

const ON = new Set(['listening', 'hearing', 'writing'])
/** Styles copied from the field, so the overlay's words sit exactly where the field's would. */
const MIRROR = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textAlign', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing', 'textIndent'] as const

/**
 * Live words in a text box, while its mic is on. Draws over the field: what is typed, then the words being heard,
 * which arrive soft and light, sharpen as they are heard again, and settle into ink when the pause comes and they
 * are written properly. The field underneath keeps the caret and keeps working; only its text is hidden meanwhile.
 */
export function Ink({ id, value, field }: { id: string; value: string; field: RefObject<HTMLTextAreaElement | HTMLInputElement | null> }): JSX.Element | null {
  const v = useVoice()
  const on = v.owner === id && ON.has(v.phase)
  const draft = on ? v.draft : ''
  // Stays a moment after the mic stops, so the last words are seen settling.
  const [linger, setLinger] = useState(false)
  useEffect(() => {
    if (on) return setLinger(true)
    const t = setTimeout(() => setLinger(false), 900)
    return () => clearTimeout(t)
  }, [on])
  const shown = on || linger

  // The text before the words that settled last, to mark those as fresh ink (not single typed letters).
  const before = useRef(value)
  const [since, setSince] = useState<string | null>(null)
  useEffect(() => {
    const prev = before.current
    before.current = value
    setSince(shown && value.startsWith(prev) && value.length - prev.length > 2 ? prev : null)
  }, [value, shown])

  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const f = field.current
    const b = box.current
    if (!f) return
    f.classList.toggle('is-inking', shown)
    if (!shown || !b) return
    const cs = getComputedStyle(f)
    for (const k of MIRROR) b.style[k] = cs[k]
    b.style.left = `${f.offsetLeft}px`
    b.style.top = `${f.offsetTop}px`
    b.style.width = `${f.offsetWidth}px`
    b.style.height = `${f.offsetHeight}px`
    // Follow the newest words, as the field would.
    if (f instanceof HTMLInputElement) b.scrollLeft = b.scrollWidth
    else b.scrollTop = b.scrollHeight
  })
  useEffect(() => () => field.current?.classList.remove('is-inking'), [field])

  if (!shown) return null
  const settled = since !== null && value.startsWith(since) ? since : value
  const fresh = value.slice(settled.length)
  const words = draft ? draft.split(' ') : []
  const single = field.current instanceof HTMLInputElement
  return (
    <div ref={box} className={`ink${single ? ' ink-line' : ''}`} aria-hidden="true">
      {settled}
      {fresh && (
        <span key={value.length} className="ink-fresh">
          {fresh}
        </span>
      )}
      {gap(value, draft)}
      {words.map((w, i) => (
        // A word that changes is a new word: it arrives again, softly.
        <span key={`${i}:${w}`} className="ink-w">
          {w}
          {i < words.length - 1 ? ' ' : ''}
        </span>
      ))}
      {on && v.phase === 'hearing' && <span className="ink-caret" />}
    </div>
  )
}
