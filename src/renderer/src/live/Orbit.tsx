import { useCallback, useEffect, useMemo, useRef, useState, type JSX, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { MindStep, MindView } from '../../../shared/live/mind'
import { CLOCK_R, frame, HIGHLIGHT_TONES, orbitScene, ORBIT_SIZE, PLAN_R, starIn, toneOf, trailPath, type Highlight, type Star, type StepTone } from '../../../shared/live/orbit'
import { Icon } from '../components/Icon'
import { Pip, type PipState } from '../components/Pip'

const NOW_TEXT: Record<StepTone, string> = {
  thought: 'Thinking',
  say: 'Explaining',
  prompt: 'Reading its instructions',
  read: 'Reading',
  edit: 'Editing',
  run: 'Running',
  search: 'Searching',
  other: 'Working',
  failed: 'Hit a failure'
}

const TONE_NAME: Record<StepTone, string> = {
  thought: 'Thought',
  say: 'Said',
  prompt: 'Was asked',
  read: 'Read',
  edit: 'Edited',
  run: 'Ran',
  search: 'Searched',
  other: 'Did',
  failed: 'Failed'
}

const HIGHLIGHTS: { id: Highlight; label: string }[] = [
  { id: 'read', label: 'Read' },
  { id: 'edit', label: 'Edited' },
  { id: 'run', label: 'Ran' },
  { id: 'failed', label: 'Failed' },
  { id: 'thought', label: 'Thought' }
]

const GUIDE_KEY = 'agent-ship:orbit-guide-seen'
const MIN_W = 110
const MAX_W = ORBIT_SIZE * 1.4
const HOME = { x: 0, y: 0, w: ORBIT_SIZE }

type Camera = { x: number; y: number; w: number }
type Selection = { kind: 'star'; path: string } | { kind: 'step'; index: number } | null
type Tip = { x: number; y: number; body: ReactNode } | null

/** How big a star is: what it did to the file, not just that it looked. */
const starR = (edits: number, added: number, removed: number): number => Math.min(15, 3.2 + Math.sqrt(edits * 4 + added + removed) * 1.1)

const fileOf = (p?: string): string => (p ?? '').split(/[\\/]/).pop() ?? ''

/** One line about a step, for tooltips, the inspector and the caption. */
function describe(s: MindStep): string {
  if (s.kind === 'thought') return s.text || 'Thought (not recorded)'
  if (s.kind !== 'tool') return s.text
  if (s.tool === 'TodoWrite') return 'Updated its plan'
  const what = s.tool === 'Bash' || s.tool === 'PowerShell' || s.tool === 'Shell' || s.tool === 'Grep' || s.tool === 'Glob' ? s.target ?? '' : fileOf(s.target)
  const diff = s.diff ? ` +${s.diff.added} −${s.diff.removed}` : ''
  return `${TONE_NAME[toneOf(s)] === 'Failed' ? `${s.tool} failed:` : TONE_NAME[toneOf(s)]} ${what}${diff}`.trim()
}

/** The camera: where the chart is looked at from. Wheel zooms around the pointer, drag pans, flyTo glides. */
function useCamera(svg: React.RefObject<SVGSVGElement | null>): {
  cam: Camera
  flyTo: (to: Camera) => void
  zoomBy: (factor: number, client?: { x: number; y: number }) => void
  panBy: (dx: number, dy: number) => void
} {
  const [cam, setCam] = useState<Camera>(HOME)
  const live = useRef(cam)
  live.current = cam
  const anim = useRef<number | undefined>(undefined)

  const toChart = useCallback(
    (client: { x: number; y: number }): { x: number; y: number } => {
      const el = svg.current
      const m = el?.getScreenCTM()
      if (!el || !m) return { x: live.current.x + live.current.w / 2, y: live.current.y + live.current.w / 2 }
      const p = new DOMPoint(client.x, client.y).matrixTransform(m.inverse())
      return { x: p.x, y: p.y }
    },
    [svg]
  )

  const landing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const flyTo = useCallback((to: Camera) => {
    if (anim.current) cancelAnimationFrame(anim.current)
    clearTimeout(landing.current)
    const from = live.current
    const t0 = performance.now()
    const step = (t: number): void => {
      const k = Math.min(1, (t - t0) / 420)
      const e = 1 - Math.pow(1 - k, 3)
      setCam({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e })
      if (k < 1) anim.current = requestAnimationFrame(step)
    }
    anim.current = requestAnimationFrame(step)
    // A hidden window draws no frames: land on the target anyway.
    landing.current = setTimeout(() => {
      if (anim.current) cancelAnimationFrame(anim.current)
      setCam(to)
    }, 480)
  }, [])

  const zoomBy = useCallback(
    (factor: number, client?: { x: number; y: number }) => {
      const c = live.current
      const w = Math.min(MAX_W, Math.max(MIN_W, c.w * factor))
      // Zoom around the pointer, so what is under it stays under it.
      const p = client ? toChart(client) : { x: c.x + c.w / 2, y: c.y + c.w / 2 }
      const r = w / c.w
      setCam({ x: p.x - (p.x - c.x) * r, y: p.y - (p.y - c.y) * r, w })
    },
    [toChart]
  )

  const panBy = useCallback(
    (dx: number, dy: number) => {
      const m = svg.current?.getScreenCTM()
      const scale = m?.a || 1
      setCam((c) => ({ ...c, x: c.x - dx / scale, y: c.y - dy / scale }))
    },
    [svg]
  )

  // Wheel needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const el = svg.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      zoomBy(e.deltaY > 0 ? 1.12 : 1 / 1.12, { x: e.clientX, y: e.clientY })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [svg, zoomBy])

  return { cam, flyTo, zoomBy, panBy }
}

/**
 * Orbit: the agent's session as a living star chart. The core is the agent; the
 * ring around it is its own plan; the stars are the files it touched, grouped
 * into constellations by folder; the comet is its attention moving between them;
 * the rim is a clock of every step it took. Zoom, pan, pick anything to have it
 * explained, highlight one kind of work, and scrub to replay how it got here.
 */
export function Orbit({ view, working }: { view: MindView | null; working: boolean }): JSX.Element {
  const steps = useMemo(() => view?.steps ?? [], [view])
  const [at, setAt] = useState<number | null>(null) // null: follow live
  const [playing, setPlaying] = useState(false)
  const [selected, setSelected] = useState<Selection>(null)
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const [tip, setTip] = useState<Tip>(null)
  const [guide, setGuide] = useState(() => {
    try {
      return !localStorage.getItem(GUIDE_KEY)
    } catch {
      return false
    }
  })
  const svg = useRef<SVGSVGElement | null>(null)
  const stage = useRef<HTMLDivElement | null>(null)
  const { cam, flyTo, zoomBy, panBy } = useCamera(svg)
  const upto = at ?? steps.length
  const scene = useMemo(() => orbitScene(steps, view?.todos ?? [], upto), [steps, view?.todos, upto])

  // Replay: walk from the start to now, then hand back to live.
  useEffect(() => {
    if (!playing) return
    const t = setInterval(() => {
      setAt((cur) => {
        const next = (cur ?? 0) + 1
        if (next >= steps.length) {
          setPlaying(false)
          return null
        }
        return next
      })
    }, 260)
    return () => clearInterval(t)
  }, [playing, steps.length])

  // During a replay the camera follows the comet, so the eye goes where the attention went;
  // when it ends, it pulls back to show the whole chart.
  const following = useRef(false)
  const headKey = scene.head ? `${scene.head.x},${scene.head.y}` : ''
  useEffect(() => {
    if (playing && scene.head) {
      following.current = true
      flyTo(frame([scene.head], 60, 260))
    } else if (!playing && following.current) {
      following.current = false
      flyTo(HOME)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, headKey, flyTo])

  // Pip at the comet runs towards each new file, then works at it.
  const [moving, setMoving] = useState<PipState | null>(null)
  const prevHead = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const h = scene.head
    const before = prevHead.current
    prevHead.current = h ? { x: h.x, y: h.y } : null
    if (!h || !before || Math.hypot(h.x - before.x, h.y - before.y) < 2) return
    setMoving(h.x >= before.x ? 'running-right' : 'running-left')
    const t = setTimeout(() => setMoving(null), 700)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headKey])

  const live = at === null
  const goTo = useCallback((n: number) => {
    setPlaying(false)
    setAt(n >= steps.length ? null : Math.max(0, n))
  }, [steps.length])

  const closeGuide = (): void => {
    setGuide(false)
    try {
      localStorage.setItem(GUIDE_KEY, '1')
    } catch {
      // shown again next time; harmless
    }
  }

  // Keyboard: the chart is a focusable surface.
  const onKey = (e: React.KeyboardEvent): void => {
    if ((e.target as HTMLElement).tagName === 'INPUT' && e.key !== 'Escape') return
    if (e.key === 'ArrowLeft') goTo(upto - 1)
    else if (e.key === 'ArrowRight') goTo(upto + 1)
    else if (e.key === ' ') setPlaying((p) => (p ? false : (setAt(0), true)))
    else if (e.key === '+' || e.key === '=') zoomBy(1 / 1.25)
    else if (e.key === '-') zoomBy(1.25)
    else if (e.key === '0') flyTo(HOME)
    else if (e.key === '?') setGuide((g) => !g)
    else if (e.key === 'Escape') (setSelected(null), setHighlight(null), closeGuide())
    else return
    e.preventDefault()
  }

  // Drag to pan; a press that does not move is a click on the background (clears the selection).
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const onDown = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if ((e.target as Element).closest('[data-pick]')) return
    drag.current = { x: e.clientX, y: e.clientY, moved: false }
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  }
  const onMove = (e: ReactPointerEvent<SVGSVGElement>): void => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 3) return
    d.moved = true
    panBy(dx, dy)
    d.x = e.clientX
    d.y = e.clientY
  }
  const onUp = (): void => {
    if (drag.current && !drag.current.moved) setSelected(null)
    drag.current = null
  }

  const showTip = (e: React.MouseEvent, body: ReactNode): void => {
    const r = stage.current?.getBoundingClientRect()
    if (r) setTip({ x: e.clientX - r.left, y: e.clientY - r.top, body })
  }

  const k = cam.w / ORBIT_SIZE // label sizes stay the same on screen at any zoom
  const close = cam.w < 380
  const c = scene.center
  const mood = scene.now ?? 'other'
  const current = steps[upto - 1]
  const recent = (i: number): boolean => upto - 1 - i < 3
  const star = selected?.kind === 'star' ? scene.stars.find((s) => s.path === selected.path) : undefined
  const pickedStep = selected?.kind === 'step' ? steps[selected.index] : undefined
  const emphasised = new Set<number>(star ? star.touches : selected?.kind === 'step' ? [selected.index] : [])
  const hlTones = highlight ? HIGHLIGHT_TONES[highlight] : null
  const dimStar = (s: Star): boolean => (highlight ? !starIn(s, highlight) : false) || (Boolean(star) && star!.path !== s.path)

  const allDone = scene.plan.length > 0 && scene.plan.every((p) => p.status === 'completed')
  const corePip: { state?: PipState; look?: number } =
    mood === 'failed'
      ? { state: 'failed' }
      : mood === 'thought'
        ? { look: 0 }
        : mood === 'edit' || mood === 'run'
          ? { state: 'working' }
          : (mood === 'read' || mood === 'search') && scene.head
            ? { look: (Math.atan2(scene.head.x - c, c - scene.head.y) * 180) / Math.PI }
            : allDone && !(working && live)
              ? { state: 'jumping' }
              : { state: working && live ? 'working' : 'idle' }
  const headPip: PipState = moving ?? (mood === 'failed' ? 'failed' : mood === 'edit' || mood === 'run' ? 'working' : 'review')

  const caption = !current ? 'Waiting for its first step' : current.tool === 'TodoWrite' ? 'Updating its plan' : `${NOW_TEXT[mood]}${current.kind === 'tool' && current.target ? ` ${fileOf(current.target) || current.target}` : ''}`

  if (!view) return <div className="orb orb-empty">Reading the session…</div>
  if (!view.found) return <div className="orb orb-empty">No transcript yet. The chart appears once the agent does something.</div>

  return (
    <div className="orb" tabIndex={0} onKeyDown={onKey} aria-label="Orbit: the agent's session as a star chart. Arrow keys step through it, plus and minus zoom, 0 resets, ? explains.">
      <div className="orb-stage" ref={stage} onMouseLeave={() => setTip(null)}>
        <svg
          ref={svg}
          viewBox={`${cam.x} ${cam.y} ${cam.w} ${cam.w}`}
          className={`orb-svg orb-mood-${mood}${working && live ? ' orb-working' : ''}${drag.current?.moved ? ' orb-dragging' : ''}`}
          role="img"
          aria-label={`${scene.stars.length} files touched, ${upto} steps`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onDoubleClick={(e) => {
            if (!(e.target as Element).closest('[data-pick]')) flyTo(HOME)
          }}
        >
          <defs>
            <radialGradient id="orb-core" cx="50%" cy="45%" r="60%">
              <stop offset="0%" stopColor="var(--orb-core-hi)" />
              <stop offset="100%" stopColor="var(--orb-core)" />
            </radialGradient>
            <radialGradient id="orb-nebula" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="var(--orb-nebula)" stopOpacity="0.55" />
              <stop offset="70%" stopColor="var(--orb-nebula)" stopOpacity="0.08" />
              <stop offset="100%" stopColor="var(--orb-nebula)" stopOpacity="0" />
            </radialGradient>
            <clipPath id="orb-core-clip">
              <circle cx={c} cy={c} r={scene.coreR} />
            </clipPath>
            <filter id="orb-glow" x="-100%" y="-100%" width="300%" height="300%">
              <feGaussianBlur stdDeviation="4" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <linearGradient id="orb-trail" gradientUnits="userSpaceOnUse" x1={scene.trail[0]?.x ?? 0} y1={scene.trail[0]?.y ?? 0} x2={scene.head?.x ?? 0} y2={scene.head?.y ?? 0}>
              <stop offset="0%" stopColor="var(--orb-trail)" stopOpacity="0" />
              <stop offset="100%" stopColor="var(--orb-trail)" stopOpacity="0.95" />
            </linearGradient>
          </defs>

          {/* The space it works in. */}
          <circle cx={c} cy={c} r={CLOCK_R} fill="url(#orb-nebula)" />
          {[120, 170, 220].map((r) => (
            <circle key={r} cx={c} cy={c} r={r} className="orb-guide" />
          ))}
          {scene.wedges.length > 1 &&
            scene.wedges.map((w) => (
              <line key={w.group} x1={c + 78 * Math.cos(w.start - 0.03)} y1={c + 78 * Math.sin(w.start - 0.03)} x2={c + 242 * Math.cos(w.start - 0.03)} y2={c + 242 * Math.sin(w.start - 0.03)} className="orb-wedge" />
            ))}
          {scene.wedges.map((w) => (
            <text
              key={`l${w.group}`}
              data-pick
              x={w.lx}
              y={w.ly}
              className="orb-folder"
              style={{ fontSize: 10 * Math.max(k, 0.5) }}
              textAnchor="middle"
              dominantBaseline="middle"
              onClick={() => flyTo(frame(scene.stars.filter((s) => s.group === w.group)))}
              onMouseMove={(e) => showTip(e, <>Folder <b>{w.group === '.' ? 'project root' : `${w.group}/`}</b>: {scene.stars.filter((s) => s.group === w.group).length} files touched. Click to zoom in.</>)}
              onMouseLeave={() => setTip(null)}
            >
              {w.group === '.' ? 'root' : `${w.group}/`}
            </text>
          ))}

          {/* The clock: every step it took, around the rim. */}
          <circle cx={c} cy={c} r={CLOCK_R} className="orb-rim" />
          {scene.ticks.map((t) => {
            const dim = (hlTones && !hlTones.includes(t.tone)) || (emphasised.size > 0 && !emphasised.has(t.index))
            return (
              <g key={t.index} data-pick className="orb-tick-g" onClick={() => setSelected({ kind: 'step', index: t.index })} onMouseMove={(e) => steps[t.index] && showTip(e, <><b>Step {t.index + 1}</b> · {describe(steps[t.index])}</>)} onMouseLeave={() => setTip(null)}>
                <line x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} className="orb-tick-hit" />
                <line x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} className={`orb-tick orb-t-${t.tone}${t.index === upto - 1 ? ' orb-tick-now' : ''}${emphasised.has(t.index) ? ' orb-tick-picked' : ''}${dim ? ' orb-dim' : ''}`} />
              </g>
            )
          })}

          {/* Its attention: a comet trail through the files, newest brightest. */}
          {scene.trail.length > 1 && <path d={trailPath(scene.trail)} className={`orb-trail${highlight || star ? ' orb-dim' : ''}`} stroke="url(#orb-trail)" />}
          {scene.trail.length > 1 && !highlight && !star && <path d={trailPath(scene.trail)} className="orb-trail-spark" />}

          {/* The files: stars, grouped into folder constellations. */}
          {scene.stars.map((s) => {
            const r = starR(s.edits, s.added, s.removed)
            const cls = s.failed ? 'orb-star-failed' : s.edits ? 'orb-star-edited' : 'orb-star-read'
            const show = close || s.edits > 0 || scene.head?.path === s.path || star?.path === s.path
            const isPicked = star?.path === s.path
            return (
              <g
                key={s.path}
                data-pick
                className={`orb-star-g${dimStar(s) ? ' orb-dim' : ''}${isPicked ? ' orb-picked' : ''}`}
                style={{ transform: `translate(${s.x}px, ${s.y}px)` }}
                onClick={() => setSelected({ kind: 'star', path: s.path })}
                onDoubleClick={() => flyTo(frame([s], 60, 150))}
                onMouseMove={(e) =>
                  showTip(
                    e,
                    <>
                      <b>{s.label}</b>
                      <span className="orb-tip-dim"> {s.dir ? `in ${s.dir}/` : 'at the project root'}</span>
                      <br />
                      {s.reads} read{s.reads === 1 ? '' : 's'}, {s.edits} edit{s.edits === 1 ? '' : 's'}
                      {s.edits ? ` (+${s.added} −${s.removed})` : ''}
                      {s.failed ? ', last touch failed' : ''}. Click for its history.
                    </>
                  )
                }
                onMouseLeave={() => setTip(null)}
              >
                <circle r={Math.max(r + 6, 10)} className="orb-hit" />
                {recent(s.lastAt) && <circle r={r + 6} className="orb-ping" />}
                {isPicked && <circle r={r + 5} className="orb-ring" />}
                <circle r={r} className={`orb-star ${cls}`} filter={s.edits ? 'url(#orb-glow)' : undefined} />
                {show && (
                  // Clear of Pip when it stands at this file.
                  <text x={(scene.head && Math.hypot(scene.head.x - s.x, scene.head.y - s.y) < 1 ? Math.max(r, 13) : r) + 5 * k} y={4 * k} className="orb-label" style={{ fontSize: 10.5 * k, strokeWidth: 3 * k }}>
                    {s.label}
                    {s.edits > 0 && <tspan className="orb-label-diff">{` +${s.added} −${s.removed}`}</tspan>}
                  </text>
                )}
              </g>
            )
          })}

          {/* The comet head: where its attention is right now. */}
          {scene.head && (
            <g className="orb-head" style={{ transform: `translate(${scene.head.x}px, ${scene.head.y}px)` }}>
              <circle r="11" className="orb-head-halo" />
              <ellipse cx="0" cy="1" rx="8" ry="2.6" className="orb-head-shadow" />
              {/* Pip at the file: running there, then typing at it or looking it over. */}
              <foreignObject x={-12} y={-25} width={24} height={27} className="orb-pip">
                <Pip state={headPip} size={26} hd />
              </foreignObject>
            </g>
          )}

          {/* Its plan, as a ring around the core. */}
          <circle cx={c} cy={c} r={PLAN_R} className="orb-plan-base" />
          {scene.plan.map((p, i) => (
            <path
              key={i}
              data-pick
              d={p.d}
              className={`orb-plan orb-plan-${p.status}`}
              onMouseMove={(e) => showTip(e, <><b>Its plan, task {i + 1} of {scene.plan.length}</b> · {p.status === 'completed' ? 'done' : p.status === 'in_progress' ? 'working on it' : 'not started'}<br />{p.title}</>)}
              onMouseLeave={() => setTip(null)}
            />
          ))}

          {/* The agent itself. */}
          <g
            className="orb-core-g"
            data-pick
            onMouseMove={(e) => showTip(e, <><b>The agent</b> · {upto} step{upto === 1 ? '' : 's'} so far. {working && live ? 'It is working now.' : live ? 'It is not working right now.' : 'Replaying.'}</>)}
            onMouseLeave={() => setTip(null)}
          >
            {working && live && <circle cx={c} cy={c} r={scene.coreR} className="orb-ripple" />}
            {working && live && <circle cx={c} cy={c} r={scene.coreR} className="orb-ripple orb-ripple-2" />}
            <circle cx={c} cy={c} r={scene.coreR} fill="url(#orb-core)" className="orb-core" filter="url(#orb-glow)" />
            {/* Pip, the agent: looking at the file it reads, typing while it edits, gazing up while it thinks. */}
            <g clipPath="url(#orb-core-clip)">
              <foreignObject x={c - 29} y={c - 30} width={58} height={64} className="orb-pip">
                <Pip {...corePip} size={62} />
              </foreignObject>
            </g>
            <g className="orb-count">
              <circle cx={c + 27} cy={c - 27} r={10} />
              <text x={c + 27} y={c - 23.5} textAnchor="middle">
                {upto}
              </text>
            </g>
          </g>
        </svg>

        {tip && (
          <div className="orb-tip" style={{ left: tip.x + 14, top: tip.y + 14 }}>
            {tip.body}
          </div>
        )}

        <div className="orb-zoom" role="group" aria-label="Zoom">
          <button type="button" onClick={() => zoomBy(1 / 1.3)} title="Zoom in (+)" aria-label="Zoom in">
            <Icon name="plus" size={14} />
          </button>
          <button type="button" onClick={() => zoomBy(1.3)} title="Zoom out (−)" aria-label="Zoom out">
            <span className="orb-minus" />
          </button>
          <button type="button" onClick={() => flyTo(HOME)} title="Show everything (0, or double-click the sky)" aria-label="Fit">
            <Icon name="layers" size={13} />
          </button>
          {scene.head && (
            <button type="button" onClick={() => flyTo(frame([scene.head!], 60, 170))} title="Go to where its attention is now" aria-label="Find the comet">
              <Icon name="eye" size={13} />
            </button>
          )}
          <button type="button" className={guide ? 'orb-on' : ''} onClick={() => (guide ? closeGuide() : setGuide(true))} title="How to read this (?)" aria-label="How to read this">
            ?
          </button>
        </div>

        {guide && <Guide onClose={closeGuide} />}

        {star && (
          <Card title={star.label} sub={star.dir ? `${star.dir}/` : 'project root'} onClose={() => setSelected(null)}>
            <div className="orb-stats">
              <span>
                <b>{star.reads}</b> read{star.reads === 1 ? '' : 's'}
              </span>
              <span>
                <b>{star.edits}</b> edit{star.edits === 1 ? '' : 's'}
              </span>
              {star.edits > 0 && (
                <span>
                  <b className="diff-add">+{star.added}</b> <b className="diff-del">−{star.removed}</b>
                </span>
              )}
            </div>
            <ol className="orb-touches">
              {star.touches.map((i) => (
                <li key={i}>
                  <button type="button" onClick={() => goTo(i + 1)} className={`orb-touch orb-touch-${toneOf(steps[i])}${i === upto - 1 ? ' orb-touch-now' : ''}`}>
                    <span className="orb-touch-n">{i + 1}</span>
                    <span>{describe(steps[i])}</span>
                    {steps[i].error && <span className="orb-touch-err">{steps[i].error}</span>}
                  </button>
                </li>
              ))}
            </ol>
            <div className="orb-card-actions">
              <button type="button" className="btn btn-sm" onClick={() => flyTo(frame([star], 60, 150))}>
                <Icon name="search" size={12} /> Zoom to it
              </button>
              <span className="orb-card-hint">Its steps are lit on the rim. Click one to replay to it.</span>
            </div>
          </Card>
        )}

        {pickedStep && selected?.kind === 'step' && (
          <Card title={`Step ${selected.index + 1} of ${steps.length}`} sub={TONE_NAME[toneOf(pickedStep)]} onClose={() => setSelected(null)}>
            <p className="orb-step-text">{pickedStep.kind === 'tool' ? pickedStep.target || pickedStep.text : pickedStep.text || 'Thought, not recorded by Claude Code.'}</p>
            {pickedStep.diff && (
              <p className="orb-stats">
                <b className="diff-add">+{pickedStep.diff.added}</b> <b className="diff-del">−{pickedStep.diff.removed}</b> lines
              </p>
            )}
            {pickedStep.error && <p className="orb-touch-err">{pickedStep.error}</p>}
            <div className="orb-card-actions">
              <button type="button" className="btn btn-sm btn-icon" disabled={selected.index === 0} onClick={() => setSelected({ kind: 'step', index: selected.index - 1 })} aria-label="Previous step">
                <Icon name="back" size={13} />
              </button>
              <button type="button" className="btn btn-sm btn-icon" disabled={selected.index >= steps.length - 1} onClick={() => setSelected({ kind: 'step', index: selected.index + 1 })} aria-label="Next step">
                <Icon name="arrow" size={13} />
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => goTo(selected.index + 1)}>
                Replay to here
              </button>
            </div>
          </Card>
        )}

        <div className={`orb-caption orb-c-${mood}`}>
          <span className="orb-caption-dot" />
          {live ? caption : `Step ${upto} of ${steps.length}: ${caption}`}
        </div>
      </div>

      <div className="orb-bar">
        <button
          type="button"
          className="btn btn-sm btn-icon"
          onClick={() => {
            if (playing) setPlaying(false)
            else {
              setAt(0)
              setPlaying(true)
            }
          }}
          title={playing ? 'Pause the replay (space)' : 'Replay the session from the start (space)'}
          aria-label={playing ? 'Pause' : 'Replay'}
        >
          <Icon name={playing ? 'pause' : 'retry'} size={13} />
        </button>
        <input type="range" className="orb-scrub" min={0} max={steps.length} value={upto} aria-label="Scrub through the session (arrow keys)" onChange={(e) => goTo(Number(e.target.value))} />
        <button type="button" className={`orb-live${live ? ' orb-live-on' : ''}`} onClick={() => goTo(steps.length)} title="Follow it live">
          <span className="orb-live-dot" /> Live
        </button>
        <span className="orb-highlights" role="group" aria-label="Highlight one kind of work">
          {HIGHLIGHTS.map((h) => (
            <button key={h.id} type="button" className={`orb-hl orb-hl-${h.id}${highlight === h.id ? ' orb-hl-on' : ''}`} onClick={() => setHighlight((cur) => (cur === h.id ? null : h.id))} title={`Highlight what it ${h.label.toLowerCase()}`}>
              <i />
              {h.label}
            </button>
          ))}
        </span>
      </div>
    </div>
  )
}

function Card({ title, sub, onClose, children }: { title: string; sub: string; onClose: () => void; children: ReactNode }): JSX.Element {
  return (
    <aside className="orb-card" aria-label={title}>
      <header>
        <div>
          <strong title={title}>{title}</strong>
          <span>{sub}</span>
        </div>
        <button type="button" className="orb-card-x" onClick={onClose} aria-label="Close (Esc)">
          <Icon name="x" size={14} />
        </button>
      </header>
      {children}
    </aside>
  )
}

/**
 * How to read the chart: a small drawing of each part and its name, at a glance. The longer explanation is on
 * hover. Shown the first time, and behind "?".
 */
function Guide({ onClose }: { onClose: () => void }): JSX.Element {
  const row = (glyph: ReactNode, title: string, text: string): JSX.Element => (
    <li title={text}>
      <svg viewBox="0 0 32 32" className="orb-glyph" aria-hidden>
        {glyph}
      </svg>
      <b>{title}</b>
    </li>
  )
  return (
    <aside className="orb-guide-card" aria-label="How to read Orbit">
      <header>
        <strong>Reading Orbit</strong>
        <button type="button" className="orb-card-x" onClick={onClose} aria-label="Close">
          <Icon name="x" size={14} />
        </button>
      </header>
      <ul>
        {row(<><circle cx="16" cy="16" r="12" fill="none" stroke="var(--accent)" strokeOpacity="0.45" strokeWidth="1.5" /><circle cx="16" cy="16" r="8" fill="var(--orb-core-hi)" stroke="var(--accent)" strokeWidth="1.5" /></>, 'The agent', 'The number is how many steps it has taken. It ripples while it works, turns violet when thinking and red after a failure.')}
        {row(<circle cx="16" cy="16" r="10" fill="none" stroke="var(--orb-run)" strokeWidth="4" strokeDasharray="14 4" />, 'Its plan', 'One arc per task in its own todo list: green done, pulsing blue in progress, grey not started.')}
        {row(<><circle cx="10" cy="18" r="3" fill="none" stroke="var(--orb-read)" strokeWidth="1.6" /><circle cx="21" cy="12" r="5" fill="var(--orb-edit)" /></>, 'Files it touched', 'Hollow: it only read it. Gold: it edited it, bigger for bigger changes. Red: its last touch failed. Folders are constellations; deeper files sit further out.')}
        {row(<><path d="M4 26 Q 14 18 26 8" fill="none" stroke="var(--orb-trail)" strokeWidth="2" /><circle cx="26" cy="8" r="3" fill="var(--orb-trail)" /></>, 'Where it is looking', 'The trail runs through the last files it touched, in order. The bright head is where it is now.')}
        {row(<><circle cx="16" cy="16" r="12" fill="none" stroke="var(--orb-line)" /><line x1="16" y1="4" x2="16" y2="9" stroke="var(--orb-edit)" strokeWidth="2.5" /><line x1="26" y1="10" x2="22" y2="12" stroke="var(--orb-fail)" strokeWidth="2.5" /></>, 'Every step, as a clock', 'One tick per step, clockwise from the top. Gold edits, blue reads, green commands, violet thoughts, red failures.')}
      </ul>
      <p className="orb-guide-keys" title="Scroll to zoom, drag to move, double-click to reset. Click anything to have it explained.">
        Click anything to learn more · <span className="kbd">←</span> <span className="kbd">→</span> step · <span className="kbd">Space</span> replay
      </p>
      <button type="button" className="btn btn-sm btn-primary" onClick={onClose}>
        Got it
      </button>
    </aside>
  )
}
