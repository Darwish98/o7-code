import { useEffect, useState, type JSX } from 'react'
import { freshWindow, type CodexUsage, type PlanUsage, type UsageWindow } from '../../../shared/usageLimit'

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
    {id === 'anthropic' ? 'CC' : 'CX'}
  </span>
)

/**
 * What is left of each plan Agent Ship works with: Claude's 5-hour and weekly windows, as Claude Code reports
 * them on every call, and Codex's windows (a month on a free plan; hours and a week on paid ones), as Codex
 * writes them into its own logs. Each bar is what is left; the time is when that window starts over.
 */
export function UsageGauge(): JSX.Element {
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
  const waiting = codex?.waitingUntil && codex.waitingUntil > now ? codex.waitingUntil : null
  return (
    <div className="usage">
      <span className="usage-group" title={claude ? `Your Claude plan, as Claude Code reported it ${ago(claude.at)}` : 'Shows after Agent Ship’s first call to Claude'}>
        {codex && <Mark id="anthropic" title="Claude" />}
        <Meter label="5h" name="Claude 5-hour session limit" w={freshWindow(claude?.fiveHour, now)} now={now} />
        <Meter label="Week" name="Claude weekly limit" w={freshWindow(claude?.sevenDay, now)} now={now} />
      </span>
      {codex && (
        <span className="usage-group" title={`Your Codex plan${codex.plan ? ` (${codex.plan})` : ''}, as Codex reported it ${ago(codex.at)}`}>
          <Mark id="openai" title="Codex" />
          {waiting ? (
            <span className="usage-meter usage-wait" title="Codex's limit is used up: Codex steps wait for the reset and carry on by themselves">
              <span className="usage-label">Waiting</span>
              <span className="usage-value">
                resets <span className="usage-est">· {untilText(waiting, now)}</span>
              </span>
            </span>
          ) : (
            codex.windows.map((w) => <Meter key={w.label} label={w.label} name={`Codex ${w.label.toLowerCase()} limit`} w={freshWindow(w, now)} now={now} />)
          )}
        </span>
      )}
    </div>
  )
}
