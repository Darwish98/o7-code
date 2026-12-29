import { useEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import { formatUsd } from '../../../shared/flows/runs'
import { Icon } from './Icon'

type Answer = { ok: true } | { ok: false; error: string }

/**
 * What has been spent of the limit, and the limit itself, to change at any moment: while agents work, while it is
 * stopped, or to carry on what ran out. Never below what is already spent.
 */
export function SpendLimit({ spent, limit, note, carriesOn, onSet }: { spent: number; limit: number; /** What a change does, in one line. */ note: string; /** It stopped at the limit: raising it is the next step. */ carriesOn?: boolean; onSet: (usd: number) => Promise<Answer> }): JSX.Element {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const least = Math.max(1, Math.ceil(spent + (carriesOn ? 1 : 0.01)))
  // Where the slider ends stays put while it is dragged.
  const most = Math.max(20, Math.ceil(Math.max(limit, least) * 2.5))
  const value = Math.max(least, typed ?? (carriesOn ? Math.ceil(limit + Math.max(5, limit * 0.5)) : Math.round(limit)))
  const at = (usd: number): string => `${Math.min(100, Math.max(0, ((usd - least) / Math.max(1, most - least)) * 100))}%`
  const share = limit > 0 ? Math.min(1, spent / limit) : 0

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    // Before the Escape of whatever it sits in, which would close the whole screen.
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

  async function save(): Promise<void> {
    setBusy(true)
    const r = await onSet(value)
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setTyped(null)
    setError('')
    setOpen(false)
  }

  return (
    <div ref={root} className="pc sl">
      <button type="button" className={`sl-pill${share > 0.85 ? ' sl-tight' : ''}${carriesOn ? ' sl-out' : ''}`} aria-haspopup="dialog" aria-expanded={open} title="Spent so far, and the most it may spend. Click to change the limit." onClick={() => (setError(''), setTyped(null), setOpen(!open))}>
        <i className="sl-ring" style={{ '--p': `${share * 360}deg` } as CSSProperties} aria-hidden="true" />
        <b>{formatUsd(spent)}</b>
        <span>of {formatUsd(limit)}</span>
        <Icon name="chevron" size={13} className="pc-chev" />
      </button>
      {open && (
        <div className="pc-card sl-card" role="dialog" aria-label="Spending limit">
          <div className="pc-limit">
            <span className="pc-limit-head">
              <span>Never spend more than</span>
              <label className="sl-amount">
                $
                <input type="number" min={least} step={1} value={typed ?? value} autoFocus aria-label="Spending limit in dollars" onChange={(e) => setTyped(Number(e.target.value))} onKeyDown={(e) => e.key === 'Enter' && void save()} />
              </label>
            </span>
            <span className="pc-slide" style={{ '--at': at(value), '--low': '0%', '--high': at(value) } as CSSProperties}>
              <input type="range" min={least} max={most} step={1} value={Math.min(most, value)} aria-label="Spending limit" onChange={(e) => setTyped(Number(e.target.value))} />
            </span>
            <small className={error ? 'pc-low-ink' : ''} role={error ? 'alert' : undefined}>
              {error || note}
            </small>
          </div>
          <button type="button" className="btn btn-primary sl-save" disabled={busy || (value === limit && !carriesOn)} onClick={() => void save()}>
            <Icon name={carriesOn ? 'play' : 'check'} size={14} /> {carriesOn ? 'Raise and carry on' : 'Set limit'}
          </button>
        </div>
      )}
    </div>
  )
}
