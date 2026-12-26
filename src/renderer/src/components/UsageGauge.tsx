import { openSignIn } from './SignIn'
import { useEffect, useRef, useState, type JSX } from 'react'
import { type CodexUsage, type PlanUsage, type UsageWindow } from '../../../shared/usageLimit'

/** A value from the main process, read now, again every minute, and whenever it says it changed. */
function useLive<T>(read: () => Promise<T | null>, on: (cb: (v: T | null) => void) => () => void): T | null {
  const [value, setValue] = useState<T | null>(null)
  useEffect(() => {
    const get = (): void => void read().then((v) => v && setValue(v))
    get()
    // Asking now and then lets the main process read it again once it is old.
    const t = setInterval(get, 60_000)
    const off = on((v) => setValue(v))
    return () => {
      clearInterval(t)
      off()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return value
}

/** How long until a reset: minutes, hours, a weekday within the week, a date beyond it. */
function untilText(at: number, now: number): string {
  const m = Math.max(1, Math.round((at - now) / 60_000))
  if (m < 60) return `${m}m`
  if (m < 24 * 60) return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
  const d = new Date(at)
  return m < 7 * 24 * 60 ? d.toLocaleDateString([], { weekday: 'short' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

function Meter({ label, name, w, now }: { label: string; name: string; w: UsageWindow | undefined; now: number }): JSX.Element {
  if (!w) {
    return (
      <span className="usage-meter" title={`${name}: not reported yet`}>
        <span className="usage-label">{label}</span>
        <span className="usage-value">—</span>
      </span>
    )
  }
  // A window that has started over since the last reading is not known: it is not "all left", since work
  // done elsewhere (Claude Code itself, claude.ai) counts too. It is read again on the next step.
  if (w.resetsAt <= now)
    return (
      <span className="usage-meter usage-stale" title={`${name}: started over since the last reading. Agent Ship reads it again on its next step.`}>
        <span className="usage-label">{label}</span>
        <span className="usage-track" />
        <span className="usage-value">
          — <span className="usage-est">· started over, not read since</span>
        </span>
      </span>
    )
  const left = Math.max(0, 1 - w.used)
  const tone = w.status === 'rejected' || left <= 0.05 ? 'low' : left > 0.4 ? 'ok' : left > 0.15 ? 'warn' : 'low'
  const resets = new Date(w.resetsAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return (
    <span className="usage-meter" title={`${name}: ${Math.round(w.used * 100)}% used, ${Math.round(left * 100)}% left. Starts over ${resets}.`}>
      <span className="usage-label">{label}</span>
      <span className={`usage-track usage-${tone}`}>
        <span className="usage-fill" style={{ width: `${left * 100}%` }} />
      </span>
      <span className="usage-value">
        {Math.round(left * 100)}% <span className="usage-est">· {untilText(w.resetsAt, now)}</span>
      </span>
    </span>
  )
}

/** Whose bars these are: the company's mark, as in Settings, Models. */
const Mark = ({ id, title }: { id: 'anthropic' | 'openai'; title: string }): JSX.Element => (
  <span className={`usage-mark usage-mark-${id}`} title={title} aria-label={title}>
    {id === 'anthropic' ? 'C' : 'O'}
  </span>
)

/** Both plans' windows, kept fresh, with the clock they are read against. */
function useUsage(): { claude: PlanUsage | null; codex: CodexUsage | null; now: number; ago: (at: number) => string } {
  const claude = useLive<PlanUsage>(() => window.agentShip.planUsage(), window.agentShip.onPlanUsage)
  const codex = useLive<CodexUsage>(() => window.agentShip.codexUsage(), window.agentShip.onCodexUsage)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const ago = (at: number): string => {
    const m = Math.round((now - at) / 60_000)
    return m ? (m < 120 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`) : 'just now'
  }
  return { claude, codex, now, ago }
}

/**
 * What is left of each plan Agent Ship works with: Claude's 5-hour and weekly windows, as Claude Code reports
 * them on every call, and Codex's windows (a month on a free plan; hours and a week on paid ones), as Codex
 * writes them into its own logs. Each bar is what is left; the time is when that window starts over.
 */
type Signed = 'ready' | 'signed-out' | 'missing' | 'unknown' | 'coming'

/** A company with no bars yet: whether it is ready, and the one thing to do when it is not. */
function NotYet({ id, state }: { id: 'anthropic' | 'openai'; state: Signed | undefined }): JSX.Element {
  const name = id === 'anthropic' ? 'Claude' : 'Codex'
  if (state === 'signed-out' || state === 'missing')
    return (
      <span className="usage-meter usage-notyet">
        <span className="usage-value">{state === 'missing' ? 'Not installed' : 'Not signed in'}</span>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => (id === 'anthropic' && state !== 'missing' ? openSignIn() : void window.agentShip.openModelTerminal(id, state === 'missing' ? 'install' : 'signIn'))}>
          {state === 'missing' ? 'Install' : 'Sign in'}
        </button>
      </span>
    )
  return (
    <span className="usage-meter usage-notyet" title={`${name} reports what is left after its first step`}>
      <span className="usage-value">{state === 'ready' ? 'Ready · checking your plan…' : 'Checking…'}</span>
    </span>
  )
}

function UsageDetail({ spentToday }: { spentToday?: string }): JSX.Element {
  const { claude, codex, now, ago } = useUsage()
  const [signed, setSigned] = useState<Partial<Record<'anthropic' | 'openai', Signed>>>({})
  useEffect(() => {
    void window.agentShip.modelStatus().then((list) => setSigned(Object.fromEntries(list.map((x) => [x.id, x.state]))))
  }, [])
  const waiting = codex?.waitingUntil && codex.waitingUntil > now ? codex.waitingUntil : null
  const plan = (p?: string): string => (p ? ` · ${p.charAt(0).toUpperCase()}${p.slice(1)} plan` : '')
  return (
    <div className="usage usage-detail">
      <span className="usage-group" title={claude ? `Your Claude plan, as Claude Code reported it ${ago(claude.at)}` : 'Shows after Agent Ship’s first call to Claude'}>
        <span className="usage-who">
          <Mark id="anthropic" title="Claude" /> Claude
        </span>
        {claude ? (
          <>
            <Meter label="5 hours" name="Claude 5-hour session limit" w={claude.fiveHour} now={now} />
            <Meter label="Week" name="Claude weekly limit" w={claude.sevenDay} now={now} />
          </>
        ) : (
          <NotYet id="anthropic" state={signed.anthropic} />
        )}
      </span>
      {!codex && signed.openai !== 'coming' && (
        <span className="usage-group">
          <span className="usage-who">
            <Mark id="openai" title="Codex" /> Codex
          </span>
          <NotYet id="openai" state={signed.openai} />
        </span>
      )}
      {codex && (
        <span className="usage-group" title={`Your Codex plan${codex.plan ? ` (${codex.plan})` : ''}, as Codex reported it ${ago(codex.at)}`}>
          <span className="usage-who">
            <Mark id="openai" title="Codex" /> Codex<span className="usage-plan">{plan(codex.plan)}</span>
          </span>
          {waiting ? (
            <span className="usage-meter usage-wait" title="Codex's limit is used up: Codex steps wait for the reset and carry on by themselves">
              <span className="usage-label">Waiting</span>
              <span className="usage-value">
                resets <span className="usage-est">· {untilText(waiting, now)}</span>
              </span>
            </span>
          ) : (
            codex.windows.map((w) => <Meter key={w.label} label={w.label} name={`Codex ${w.label.toLowerCase()} limit`} w={w} now={now} />)
          )}
        </span>
      )}
      {spentToday && (
        <span className="usage-spent" title="What today's work would cost at API prices. On a Pro or Max plan you are not charged this.">
          Today's work <strong>{spentToday}</strong>
        </span>
      )}
      <span className="usage-note">Each bar is what is left, as of the last step that ran. The time is when it starts over.</span>
    </div>
  )
}

/**
 * Usage, as one ring at the foot of the rail: the fullest of your plans' windows, so a glance says whether
 * there is room for more work. A click opens every window, and today's spend.
 */
export function UsageRing({ spentToday }: { spentToday?: string }): JSX.Element {
  const { claude, codex, now } = useUsage()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  // Only windows read since they last started over: an old reading says nothing about now.
  const windows = [claude?.fiveHour, claude?.sevenDay, ...(codex?.windows ?? [])].filter((w): w is UsageWindow => Boolean(w && w.resetsAt > now))
  const stale = !windows.length && Boolean(claude || codex)
  const left = windows.length ? Math.max(0, Math.min(...windows.map((w) => 1 - w.used))) : null
  const tone = left === null ? 'none' : left <= 0.05 ? 'low' : left > 0.4 ? 'ok' : left > 0.15 ? 'warn' : 'low'
  const R = 13
  const C = 2 * Math.PI * R
  const label =
    left === null
      ? stale
        ? 'Usage: your limits have started over since the last reading. It is read again on the next step.'
        : 'Usage: not reported yet'
      : `Usage: ${Math.round(left * 100)}% left in your tightest limit`
  return (
    <div className="ur" ref={box}>
      <button type="button" className={`rail-btn ur-btn ur-${tone}${open ? ' rail-btn-on' : ''}`} aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((v) => !v)}>
        <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
          <circle className="ur-track" cx="16" cy="16" r={R} />
          {left !== null && <circle className="ur-fill" cx="16" cy="16" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - left)} transform="rotate(-90 16 16)" />}
          <text x="16" y="16" textAnchor="middle" dominantBaseline="central">
            {left === null ? '–' : Math.round(left * 100)}
            {left !== null && <tspan className="ur-pct">%</tspan>}
          </text>
        </svg>
        <span className="rail-label">{left === null ? 'Usage' : 'Left'}</span>
      </button>
      {open && (
        <div className="ur-pop" role="dialog" aria-label="Usage">
          <UsageDetail spentToday={spentToday} />
        </div>
      )}
    </div>
  )
}
