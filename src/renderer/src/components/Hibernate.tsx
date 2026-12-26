import { useEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react'
import type { UsageWait } from '../../../shared/models/usageLimit'
import { isActive } from '../../../shared/flows/runs'
import { useRuns } from '../runs/RunsProvider'
import { Pip } from './Pip'

/** The account's usage-limit wait, kept current from the main process. */
function useUsageWait(): UsageWait | null {
  const [wait, setWait] = useState<UsageWait | null>(null)
  useEffect(() => {
    void window.agentShip.usageWait().then(setWait)
    return window.agentShip.onUsageWait(setWait)
  }, [])
  return wait
}

/** Ticks once a second while there is something to count down. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

const two = (n: number): string => String(n).padStart(2, '0')
function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(s / 3600)
  return h ? `${h}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`
}
function roughly(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${two(m % 60)} min`
}
const clock = (t: number): string => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const day = (t: number): string => (new Date(t).toDateString() === new Date().toDateString() ? '' : `${new Date(t).toLocaleDateString([], { weekday: 'long' })} `)

/** A fixed sky, the same every time: [left %, top %, size px, delay s]. */
const STARS: readonly (readonly [number, number, number, number])[] = Array.from({ length: 46 }, (_, i) => {
  const r = (n: number): number => ((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1 + 1) % 1
  return [r(1) * 100, r(2) * 42, 1 + Math.round(r(3) * 2), Math.round(r(4) * 60) / 10] as const
})

/**
 * Agent Ship asleep: every run is waiting for Claude's usage limit to reset, and will carry on by
 * itself. Pip naps under the moon with the time it wakes; the board is one click away, and a slim
 * banner keeps the countdown while it is open.
 */
export function Hibernate(): JSX.Element | null {
  const wait = useUsageWait()
  const now = useNow(Boolean(wait))
  const { runs } = useRuns()
  const [peek, setPeek] = useState(false)
  const [woke, setWoke] = useState(false)
  const paused = useMemo(() => runs.filter((r) => isActive(r.status)).length, [runs])

  // Waking up: a moment of Pip celebrating before the board comes back.
  const slept = useRef(false)
  useEffect(() => {
    if (wait) {
      slept.current = true
      setWoke(false)
      return
    }
    if (!slept.current) return
    slept.current = false
    setPeek(false)
    setWoke(true)
    const t = setTimeout(() => setWoke(false), 2600)
    return () => clearTimeout(t)
  }, [wait])

  if (woke) {
    return (
      <div className="hib hib-wake" role="status">
        <div className="hib-sky" aria-hidden />
        <div className="hib-stage">
          <Pip state="jumping" size={150} hd />
          <p className="hib-wake-line">Back to work</p>
        </div>
      </div>
    )
  }
  if (!wait) return null

  const left = wait.until - now
  const total = Math.max(1, wait.until - wait.since)
  const done = Math.min(1, Math.max(0, 1 - left / total))
  const when = `${day(wait.until)}${clock(wait.until)}`
  const work = paused === 1 ? '1 run is paused' : paused ? `${paused} runs are paused` : 'Nothing is lost'

  if (peek) {
    return (
      <div className="hib-banner" role="status">
        <Pip state="idle" size={28} />
        <span>
          Hibernating until <strong>{when}</strong>
          <span className="hib-banner-left">{roughly(left)}</span>
        </span>
        <button type="button" className="btn btn-sm" onClick={() => setPeek(false)}>
          Open
        </button>
      </div>
    )
  }

  const R = 92
  const C = 2 * Math.PI * R
  return (
    <div className="hib" role="dialog" aria-modal="true" aria-labelledby="hib-title" aria-describedby="hib-desc">
      <div className="hib-sky" aria-hidden>
        {STARS.map(([x, y, s, d], i) => (
          <i key={i} className="hib-star" style={{ left: `${x}%`, top: `${y}%`, width: s, height: s, animationDelay: `${d}s` } as CSSProperties} />
        ))}
        <i className="hib-moon" />
      </div>

      <div className="hib-stage">
        <p className="hib-bubble" id="hib-title">
          I’m out of Claude for a bit. I’ll pick everything up again at <strong>{when}</strong>.
        </p>

        <div className="hib-nest">
          <svg className="hib-ring" viewBox="0 0 200 200" aria-hidden>
            <circle className="hib-ring-track" cx="100" cy="100" r={R} />
            <circle className="hib-ring-fill" cx="100" cy="100" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - done)} />
          </svg>
          <div className="hib-pip">
            <Pip state="idle" size={140} hd title="Pip is napping until the limit resets" />
          </div>
          <span className="hib-z" aria-hidden>
            <i>z</i>
            <i>z</i>
            <i>Z</i>
          </span>
        </div>

        <div className="hib-count" aria-hidden>
          {countdown(left)}
        </div>
        <p className="hib-desc" id="hib-desc">
          {work}. Your Claude limit resets in about {roughly(left)}, and every run carries on where it stopped.
        </p>
        <p className="hib-note">Leave this window open. I’m keeping your computer awake until the work is done.</p>

        <button type="button" className="btn hib-peek" onClick={() => setPeek(true)}>
          Show the board
        </button>
      </div>
    </div>
  )
}
