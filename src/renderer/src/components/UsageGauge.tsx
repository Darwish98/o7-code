import { useEffect, useState, type JSX } from 'react'
import { freshWindow, type PlanUsage, type UsageWindow } from '../../../shared/usageLimit'

/** The Claude plan's live usage, kept current from the main process. */
function usePlanUsage(): PlanUsage | null {
  const [usage, setUsage] = useState<PlanUsage | null>(null)
  useEffect(() => {
    const read = (): void => void window.agentShip.planUsage().then((u) => u && setUsage(u))
    read()
    // Asking now and then lets the main process read it again once it is old.
    const t = setInterval(read, 60_000)
    const off = window.agentShip.onPlanUsage(setUsage)
    return () => {
      clearInterval(t)
      off()
    }
  }, [])
  return usage
}

function untilText(at: number, now: number): string {
  const m = Math.max(1, Math.round((at - now) / 60_000))
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  return h < 24 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : new Date(at).toLocaleDateString([], { weekday: 'short' })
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
  const resets = new Date(w.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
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

/**
 * What is left of the Claude plan: the 5-hour session window and the weekly one, as Claude Code
 * itself reports them on every call Agent Ship makes. Each bar is what is left; the time is when
 * that window starts over.
 */
export function UsageGauge(): JSX.Element {
  const usage = usePlanUsage()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const ago = usage ? Math.round((now - usage.at) / 60_000) : null
  return (
    <div className="usage" title={usage ? `Your Claude plan, as Claude Code reported it ${ago ? `${ago} min ago` : 'just now'}` : 'Shows after Agent Ship’s first call to Claude'}>
      <Meter label="5h" name="5-hour session limit" w={freshWindow(usage?.fiveHour, now)} now={now} />
      <Meter label="Week" name="Weekly limit" w={freshWindow(usage?.sevenDay, now)} now={now} />
    </div>
  )
}
