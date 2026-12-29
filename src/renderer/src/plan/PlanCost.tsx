import { useEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import { estimateLine, estimateShort, limitTooLow, usdRange, type PlanEstimate } from '../../../shared/plan/estimate'
import { QUALITIES, type Quality } from '../../../shared/models/router'
import { Icon } from '../components/Icon'

const META: Record<Quality, { label: string; line: string }> = {
  fast: { label: 'Fast', line: 'Lighter models. Good for trying an idea.' },
  balanced: { label: 'Balanced', line: 'The strongest model where it counts.' },
  best: { label: 'Best', line: 'The strongest model everywhere.' }
}

/**
 * What the plan will cost, and the only two things about it that are the person's to decide: how good, and how much at
 * most. The rest of a build follows from how much they hand over, or is worked out by the app.
 */
export function PlanCost({
  quality,
  estimates,
  limit,
  suggested,
  typed,
  onQuality,
  onLimit
}: {
  quality: Quality
  estimates: Record<Quality, PlanEstimate>
  limit: number
  suggested: number
  /** The person chose the limit themselves. */
  typed: boolean
  onQuality: (q: Quality) => void
  /** Null: back to the suggested one. */
  onLimit: (usd: number | null) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const estimate = estimates[quality]
  const tooLow = limitTooLow(estimate, limit)
  // The slider keeps its length while it is dragged: only the plan and the quality change it.
  const most = Math.max(10, limit, suggested, Math.ceil((estimate.highUsd + estimate.polishUsd + (estimate.checkUsd ?? 0)) * 1.15))
  const at = (usd: number): string => `${Math.min(100, Math.max(0, ((usd - 1) / (most - 1)) * 100))}%`

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    // Before the plan's own Escape, which would close the whole plan.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      setOpen(false)
      root.current?.querySelector('button')?.focus()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div ref={root} className="pc">
      <button type="button" className={`pc-pill${tooLow ? ' pc-low' : ''}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} title={estimateLine(estimate)}>
        <Icon name={tooLow ? 'alert' : 'receipt'} size={13} />
        <b>{META[quality].label}</b>
        <span>
          {estimateShort(estimate)}, at most ${limit}
        </span>
        <Icon name="chevron" size={13} className="pc-chev" />
      </button>
      {open && (
        <div className="pc-card" role="dialog" aria-label="Quality and spending">
          <div className="pc-options" role="radiogroup" aria-label="Quality">
            {QUALITIES.map((q, i) => (
              <button key={q} type="button" role="radio" aria-checked={q === quality} className={`pc-option${q === quality ? ' pc-option-on' : ''}`} onClick={() => onQuality(q)}>
                <span className="pc-bars" aria-hidden="true">
                  {[0, 1, 2].map((n) => (
                    <i key={n} className={n <= i ? 'pc-bar-on' : ''} />
                  ))}
                </span>
                <span className="pc-words">
                  <b>{META[q].label}</b>
                  <small>{META[q].line}</small>
                </span>
                <span className="pc-price">{usdRange(estimates[q])}</span>
              </button>
            ))}
          </div>

          <div className="pc-limit">
            <span className="pc-limit-head">
              <span>Never spend more than</span>
              {typed && limit !== suggested && (
                <button type="button" className="pc-back" onClick={() => onLimit(null)}>
                  Back to ${suggested}
                </button>
              )}
              <output className={tooLow ? 'pc-low-ink' : ''}>${limit}</output>
            </span>
            <span className="pc-slide" style={{ '--at': at(limit), '--low': at(estimate.lowUsd), '--high': at(estimate.highUsd) } as CSSProperties}>
              <input type="range" min={1} max={most} step={1} value={limit} aria-label="Spending limit in dollars" onChange={(e) => onLimit(Number(e.target.value))} />
            </span>
            <small className={tooLow ? 'pc-low-ink' : ''}>{tooLow ? 'This will probably stop it before the plan is built.' : 'It pauses there and asks you. The green stretch is what it will likely need.'}</small>
          </div>
          <p className="pc-foot">On a Pro or Max plan this counts as usage, not money.</p>
        </div>
      )}
    </div>
  )
}
