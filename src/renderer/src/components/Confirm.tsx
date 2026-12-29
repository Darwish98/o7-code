import { useEffect, useRef, useState, type JSX } from 'react'

/** What one confirmation asks: a short question, one line on what follows, and the words on its button. */
export interface Ask {
  title: string
  body?: string
  ok: string
  /** It removes or undoes something: the button says so in red. */
  danger?: boolean
  /** Nothing to choose: it only tells, and has one button. */
  tells?: boolean
}

let show: ((a: Ask, done: (yes: boolean) => void) => void) | null = null

/** Asks the person in the app's own style, in place of the browser's bare confirm(). Resolves true on yes. */
export function ask(a: Ask): Promise<boolean> {
  return new Promise((resolve) => {
    if (show) show(a, resolve)
    else resolve(window.confirm([a.title, a.body].filter(Boolean).join('\n\n')))
  })
}

/** Mounted once, at the top of the app: draws whatever ask() is waiting on. */
export function ConfirmHost(): JSX.Element | null {
  const [open, setOpen] = useState<{ a: Ask; done: (yes: boolean) => void } | null>(null)
  const okRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    show = (a, done) => setOpen({ a, done })
    const quiet = window.agentShip.onSay((s) => void ask({ ...s, ok: 'OK', tells: true }))
    return () => {
      show = null
      quiet()
    }
  }, [])
  useEffect(() => {
    if (!open) return
    okRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  if (!open) return null
  function close(yes: boolean): void {
    open?.done(yes)
    setOpen(null)
  }
  return (
    <div className="modal ask" role="alertdialog" aria-modal="true" aria-label={open.a.title} onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
      <div className="modal-box ask-box">
        <h3>{open.a.title}</h3>
        {open.a.body && <p className="ask-body">{open.a.body}</p>}
        <div className="modal-actions">
          {!open.a.tells && (
            <button type="button" className="btn" onClick={() => close(false)}>
              Cancel
            </button>
          )}
          <button ref={okRef} type="button" className={`btn ${open.a.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => close(true)}>
            {open.a.ok}
          </button>
        </div>
      </div>
    </div>
  )
}
