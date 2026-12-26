import { useEffect, useState, useSyncExternalStore, type JSX } from 'react'
import type { SignInState } from '../../../preload'
import { Icon } from './Icon'
import { Pip } from './Pip'

/**
 * Signing in to Claude again, from wherever the person is. When Claude Code says they are signed out, or a call
 * fails for an expired sign-in, a small bar floats at the top of the app with one button. The button runs Claude
 * Code's own sign-in: Claude's page opens in the browser, and Agent Ship waits and says when it worked. The
 * password and the sign-in stay with Claude Code; Agent Ship never sees them.
 */
let state: SignInState = { needed: false, login: { phase: 'idle', url: null, wantsCode: false, error: '' } }
let open = false
/** When a sign-in last worked, so an error from before it can say "try once more". */
let signedInAt = 0
const subs = new Set<() => void>()
const emit = (): void => subs.forEach((f) => f())
let started = false
const start = (): void => {
  if (started) return
  started = true
  void window.agentShip.signInState().then((s) => {
    state = s
    emit()
  })
  window.agentShip.onSignInState((s) => {
    if (s.login.phase === 'done' && state.login.phase !== 'done') signedInAt = Date.now()
    state = s
    emit()
  })
}

/** Opens the sign-in window (from Settings, the usage ring, or an error that says the sign-in expired). */
export function openSignIn(): void {
  open = true
  emit()
}

const closeSignIn = (): void => {
  open = false
  emit()
}

const snapshot = (): { state: SignInState; open: boolean; signedInAt: number } => cache
let cache = { state, open, signedInAt }
const subscribe = (f: () => void): (() => void) => {
  start()
  const g = (): void => {
    if (cache.state !== state || cache.open !== open || cache.signedInAt !== signedInAt) cache = { state, open, signedInAt }
    f()
  }
  subs.add(g)
  return () => subs.delete(g)
}

export function useSignIn(): { state: SignInState; open: boolean; signedInAt: number } {
  return useSyncExternalStore(subscribe, snapshot)
}

/** Text that says the Claude sign-in ran out: such an error gets a Sign in button next to it. */
export const isSignInError = (text: string): boolean => /sign-in has expired|not signed in to claude/i.test(text)

/** A Sign in button for an error that needs one. */
export function SignInButton({ small }: { small?: boolean }): JSX.Element {
  return (
    <button type="button" className={`btn btn-primary${small ? ' btn-sm' : ''}`} onClick={openSignIn}>
      <Icon name="user" size={small ? 12 : 14} /> Sign in to Claude
    </button>
  )
}

/** An error line for a window: one about the Claude sign-in gets its Sign in button. */
export function ErrorNote({ text }: { text: string }): JSX.Element {
  const { signedInAt: lastIn } = useSignIn()
  const [shown] = useState(() => Date.now())
  if (isSignInError(text) && lastIn > shown)
    return (
      <div className="modal-error si-error-row si-error-fixed" role="status">
        <Icon name="check" size={13} /> <span>Signed in. Try once more.</span>
      </div>
    )
  if (isSignInError(text))
    return (
      <div className="modal-error si-error-row" role="alert" title={text}>
        <Icon name="user" size={13} /> <span>Claude needs you to sign in again.</span>
        <SignInButton small />
      </div>
    )
  return <div className="modal-error">{text}</div>
}

/** The bar and the window, mounted once at the top of the app. */
export function SignInHost(): JSX.Element | null {
  const { state: s, open: isOpen } = useSignIn()
  return (
    <>
      {s.needed && !isOpen && (
        <div className="sib" role="alert">
          <Pip state="waiting" size={30} title="Pip is waiting for you" />
          <span className="sib-text">
            <b>Claude needs you to sign in again.</b> <span>Planning and building wait until you do.</span>
          </span>
          <button type="button" className="btn btn-primary btn-sm" onClick={openSignIn}>
            Sign in
          </button>
        </div>
      )}
      {isOpen && <SignInDialog s={s} onClose={closeSignIn} />}
    </>
  )
}

function SignInDialog({ s, onClose }: { s: SignInState; onClose: () => void }): JSX.Element {
  const login = s.login
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [terminal, setTerminal] = useState('')

  // Signed in: say so for a moment, then get out of the way.
  useEffect(() => {
    if (login.phase !== 'done') return
    const t = setTimeout(() => {
      void window.agentShip.cancelSignIn()
      onClose()
    }, 2200)
    return () => clearTimeout(t)
  }, [login.phase, onClose])
  useEffect(() => {
    // Escape closes this window only, not one under it (Settings).
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  function close(): void {
    // A sign-in under way is stopped; one that finished or failed is cleared for next time.
    if (login.phase !== 'idle') void window.agentShip.cancelSignIn()
    onClose()
  }
  const toTerminal = async (): Promise<void> => {
    if (login.phase === 'waiting') await window.agentShip.cancelSignIn()
    const r = await window.agentShip.openModelTerminal('anthropic', 'signIn')
    setTerminal(r.ok ? 'A terminal opened with Claude Code. Type /login there, finish in the browser, then come back: Agent Ship notices.' : r.error)
  }

  // Three marks: open the page, sign in, back in Agent Ship. All three turn green once it worked.
  const step = login.phase === 'idle' ? 0 : login.phase === 'done' ? 3 : 1
  return (
    <div className="modal si-modal" role="dialog" aria-modal="true" aria-label="Sign in to Claude" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal-box si">
        <div className={`si-stage si-stage-${login.phase}`}>
          <Pip state={login.phase === 'done' ? 'jumping' : login.phase === 'failed' ? 'failed' : login.phase === 'waiting' ? 'working' : 'waving'} size={72} />
          {login.phase === 'waiting' && (
            <span className="si-orbit" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
        </div>

        {login.phase === 'idle' && (
          <>
            <h3>Sign in to Claude</h3>
            <p className="si-lead">{s.needed ? 'Your sign-in ran out. ' : ''}Claude's page opens in your browser. Sign in there; Agent Ship notices by itself.</p>
            <p className="si-safe">
              <Icon name="shield" size={13} /> Agent Ship never sees your password
            </p>
          </>
        )}
        {login.phase === 'waiting' && (
          <>
            <h3>Finish in your browser</h3>
            <p className="si-lead">{login.wantsCode ? 'Sign in on the page that opened. If it shows a code, paste it here.' : 'Sign in on the page that opened. This window moves on by itself when you are done.'}</p>
            {login.wantsCode && (
              <form
                className="si-code"
                onSubmit={(e) => {
                  e.preventDefault()
                  void window.agentShip.sendSignInCode(code).then((ok) => setSent(ok))
                }}
              >
                <input value={code} placeholder="Code, only if the page shows one" aria-label="Code from the sign-in page" onChange={(e) => setCode(e.target.value)} spellCheck={false} autoComplete="off" />
                <button type="submit" className="btn btn-primary btn-sm" disabled={!code.trim() || sent}>
                  {sent ? 'Checking…' : 'Send'}
                </button>
              </form>
            )}
            {login.url && (
              <button type="button" className="si-link" onClick={() => void window.agentShip.openSignInPage()}>
                <Icon name="external" size={12} /> The page did not open? Open it again
              </button>
            )}
          </>
        )}
        {login.phase === 'done' && (
          <>
            <h3>You are signed in</h3>
            <p className="si-lead">Claude is back. Try what you were doing once more.</p>
          </>
        )}
        {login.phase === 'failed' && (
          <>
            <h3>That did not work</h3>
            <p className="si-lead si-error">{login.error || 'Signing in did not finish.'}</p>
          </>
        )}

        <div className="si-steps" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <span key={i} className={i < step ? 'si-step-done' : i === step ? 'si-step-now' : ''} />
          ))}
        </div>


        <div className="modal-actions si-actions">
          {login.phase !== 'done' && (
            <button type="button" className="btn" onClick={close}>
              {login.phase === 'waiting' ? 'Cancel' : 'Not now'}
            </button>
          )}
          {(login.phase === 'idle' || login.phase === 'failed') && (
            <button type="button" className="btn btn-primary" onClick={() => void window.agentShip.startSignIn()}>
              <Icon name="external" size={14} /> {login.phase === 'failed' ? 'Try again' : 'Open the sign-in page'}
            </button>
          )}
          {login.phase === 'done' && (
            <button type="button" className="btn btn-primary" onClick={close}>
              Done
            </button>
          )}
        </div>
        {login.phase !== 'done' && (
          <button type="button" className="si-alt" onClick={() => void toTerminal()}>
            <Icon name="terminal" size={12} /> Use a terminal instead
          </button>
        )}
        {terminal && <p className="si-note">{terminal}</p>}
      </div>
    </div>
  )
}
