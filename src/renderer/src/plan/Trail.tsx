import { useEffect, useRef, type JSX } from 'react'
import type { Decided } from '../../../shared/plan/interviewTalk'

/** What the person decided so far, top to bottom: one line each, the whole answer on a click. */
export function Trail({ decided, asking }: { decided: Decided[]; asking: boolean }): JSX.Element {
  const box = useRef<HTMLOListElement>(null)
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight })
  }, [decided.length])
  return (
    <section className="ivt" aria-label="What you decided">
      <h3>You decided</h3>
      <ol ref={box}>
        {decided.map((d, i) => (
          <li key={i} className={i ? '' : 'ivt-idea'}>
            <small>{i === 0 && !d.asked ? 'Your idea' : d.asked || 'You changed'}</small>
            {d.full.length > d.answer.length ? (
              <details>
                <summary title="Read all of it">{d.answer}</summary>
                <p>{d.full.startsWith(`${d.answer} - `) ? d.full.slice(d.answer.length + 3) : d.full}</p>
              </details>
            ) : (
              <b>{d.answer}</b>
            )}
          </li>
        ))}
        {asking && <li className="ivt-now" aria-hidden="true" />}
      </ol>
    </section>
  )
}
