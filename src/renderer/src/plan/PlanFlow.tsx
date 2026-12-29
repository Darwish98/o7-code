import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type JSX, type ReactNode } from 'react'
import { flowLayout, saysSame, type FlowNode } from '../../../shared/plan/flow'
import { analyzeGraph, followsOf, turnsOf, type PlanTask } from '../../../shared/plan/planGraph'
import { above, below, stackLayout, type StackGoal } from '../../../shared/plan/stack'
import { Icon, type IconName } from '../components/Icon'
import { Pip } from '../components/Pip'
import { STEP, useMapView } from './useMapView'

/** Smaller than this, the goals under the tasks cannot be read: only their colours are left, and names get larger. */
const FAR = 0.62

/** One colour per goal, readable on the light and the dark theme. Past ten they repeat. */
const GOAL_HEX = ['#E8713C', '#3E9BE0', '#3DBB74', '#B57BE8', '#E0B232', '#E35D8F', '#2CB9B0', '#8C9BEB', '#C9894A', '#7FB648']
const goalHex = (i: number | undefined): string => GOAL_HEX[(i ?? 0) % GOAL_HEX.length]

/** How one task looks in the flow. */
export interface TaskLook {
  tone: 'idle' | 'run' | 'ok' | 'bad' | 'needs'
  icon: IconName
  /** Under its mark, only when worth a glance: building, needs you, failed, or a task missing its check. */
  detail: string
  /** A short line for screen readers and the tooltip. */
  label: string
  /** Dimmed while a decision being tried does not touch it. */
  dim?: boolean
  /** A decision being tried changes it directly. */
  hit?: boolean
  /** Part of a loop of tasks waiting for each other. */
  loop?: boolean
  /** A fix suggested by trying the result out. */
  fix?: boolean
}

/** As a style too: only there does a line glide to its new place when the room for it changes. */
const line = (d: string): { d: string; style: CSSProperties } => ({ d, style: { d: `path("${d}")` } as CSSProperties })

/** A task's ring: one piece for each goal it works on, in the goals' colours. */
function Ring({ r, colors }: { r: number; colors: string[] }): JSX.Element {
  const [box, at, round] = [r * 2 + 4, r + 2, r - 2.5]
  const all = 2 * Math.PI * round
  const gap = colors.length > 1 ? 4 : 0
  const piece = all / Math.max(1, colors.length)
  return (
    <svg className="flw-ring" width={box} height={box} viewBox={`0 0 ${box} ${box}`} aria-hidden="true">
      {(colors.length ? colors : ['var(--text-faint)']).map((c, i) => (
        <circle key={i} cx={at} cy={at} r={round} stroke={c} strokeDasharray={gap ? `${piece - gap} ${all - piece + gap}` : undefined} strokeDashoffset={-piece * i - gap / 2} transform={`rotate(-90 ${at} ${at})`} />
      ))}
    </svg>
  )
}

/** Lines of text a name takes, about: the layout leaves room for them before anything is drawn. */
const linesOf = (text: string, width: number, letter: number, most: number): number => Math.min(most, Math.max(1, Math.ceil((text.length * letter) / width)))

/**
 * The plan as a line to follow, like a metro map. Each task is a stop, its ring in the colours of the goals it works
 * on, and the goals it finishes are written under it. Where the line parts, agents build side by side; where it is
 * dotted, a task only takes its turn in the same part of the app. Point at a task to see what it needs and what waits
 * for it. While agents build, light travels to the tasks they work on. It opens with the whole plan in view; the wheel
 * goes in and out, and dragging moves it.
 */
export function PlanFlow({
  tasks,
  goals,
  look,
  selected,
  onSelect,
  onClear,
  children
}: {
  tasks: PlanTask[]
  goals: StackGoal[]
  look: (t: PlanTask) => TaskLook
  selected: string | null
  onSelect: (id: string) => void
  /** A click beside the tasks. */
  onClear: () => void
  /** What stands under the drawing, at the left. */
  children?: ReactNode
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = (): void => setSize((s) => (s.width === el.offsetWidth && s.height === el.offsetHeight ? s : { width: el.offsetWidth, height: el.offsetHeight }))
    measure()
    const eye = new ResizeObserver(measure)
    eye.observe(el)
    return () => eye.disconnect()
  }, [])

  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])
  const names = useMemo(() => new Map(goals.map((g) => [g.id, g.name])), [goals])
  const stack = useMemo(() => {
    // A task added later stands after what it grew out of, instead of loose under the plan.
    const from = followsOf(tasks)
    const joined = tasks.map((t) => (from[t.id] ? { ...t, needs: [from[t.id]] } : t))
    const turns = turnsOf(joined)
    const placed = joined.map((t) => ({ ...t, turns: turns[t.id] }))
    const { layer } = analyzeGraph(placed.map((t) => ({ ...t, needs: [...(t.needs ?? []), ...t.turns] })))
    return stackLayout(placed, layer, goals)
  }, [tasks, goals])
  /** The goals written under a task: the ones it finishes, unless its own name already says the only one. */
  const written = useCallback((id: string, ends: string[]): string[] => (ends.length === 1 && saysSame(byId.get(id)!.title, names.get(ends[0])!) ? [] : ends), [byId, names])
  const flow = useMemo(
    () =>
      flowLayout(stack, size, (id, ends, words) => {
        const list = written(id, ends)
        const title = linesOf(byId.get(id)!.title, words, 8.1, 3) * 19
        return 34 + title + (list.length ? 6 : 0) + list.reduce((h, g) => h + linesOf(names.get(g)!, words - 18, 6.9, 2) * 17 + 5, 0) + 20
      }),
    [stack, size, byId, names, written]
  )
  const map = useMapView(box, size, flow)
  const { view, show } = map
  const spot = selected ? flow.nodes.get(selected) : undefined
  // The panel that opens with a task takes room from the plan: the task itself must stay in view.
  const touched = !map.whole || view.k * flow.width > size.width || view.k * flow.height > size.height
  useEffect(() => {
    if (spot && touched) show(spot)
    // Only when another task is picked or the room changes, never while the person moves the plan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spot, size])
  const looks = useMemo(() => new Map(tasks.map((t) => [t.id, look(t)])), [tasks, look])
  const [hover, setHover] = useState<string | null>(null)
  const paint = useId().replace(/[^\w-]/g, '')
  const lit = useMemo(() => (hover && stack.under.has(hover) ? { under: below(stack, hover), over: above(stack, hover), turn: new Set(stack.turns.get(hover)) } : null), [hover, stack])
  const isLit = (id: string): boolean => !lit || id === hover || lit.under.has(id) || lit.over.has(id) || lit.turn.has(id)

  const tone = (id: string): TaskLook['tone'] => looks.get(id)?.tone ?? 'idle'
  const live = tasks.some((t) => tone(t.id) !== 'idle')
  const color = (goal: string): string => goalHex(stack.color.get(goal))
  /** What a line to this task is drawn in: its goal's colour, where it is for one. */
  const inkOf = (n: FlowNode): string => (n.goals.length ? color(n.ends[0] ?? n.goals[0]) : 'var(--text-faint)')

  return (
    <div className="flw-all">
      <div
        ref={box}
        className={`flw${lit ? ' flw-lit' : ''}${live ? ' flw-live' : ''}${view.k < FAR ? ' flw-far' : ''}${map.glide ? ' flw-glide' : ''}${map.holding ? ' flw-held' : ''}`}
        {...map.hand}
        onClick={(e) => {
          if (!map.dragged() && !(e.target as Element).closest('.flw-task')) onClear()
        }}
        // Tabbing to a task out of view would scroll the window under the plan: the plan moves instead.
        onScroll={(e) => {
          e.currentTarget.scrollTop = 0
          e.currentTarget.scrollLeft = 0
        }}
      >
        {size.width > 0 && (
          <>
            <div className="flw-in" style={{ width: flow.width, height: flow.height, ...map.style }}>
              <svg width={flow.width} height={flow.height} aria-hidden="true">
                {flow.lines.map((l) => {
                  const [a, z] = [flow.nodes.get(l.from)!, flow.nodes.get(l.to)!]
                  const key = `${l.from}>${l.to}`
                  const at = tone(l.to)
                  return (
                    <g key={key} className={`flw-line${l.needs ? '' : ' flw-turn'}${at === 'ok' ? ' flw-built' : at === 'run' ? ' flw-run' : ''}${isLit(l.from) && isLit(l.to) ? '' : ' flw-off'}`} style={{ '--at': a.step } as CSSProperties}>
                      <linearGradient id={`${paint}-${l.from}-${l.to}`} gradientUnits="userSpaceOnUse" x1={a.x + a.r} y1="0" x2={z.x - z.r} y2="0">
                        <stop offset="0" stopColor={a.goals.length === 1 ? inkOf(a) : 'var(--text-faint)'} />
                        <stop offset="1" stopColor={inkOf(z)} />
                      </linearGradient>
                      <path {...line(l.d)} stroke={`url(#${paint}-${l.from}-${l.to})`} />
                      {at === 'run' && <path className="flw-light" pathLength={1} {...line(l.d)} />}
                    </g>
                  )
                })}
              </svg>

              {[...flow.nodes.values()].map((n) => {
                const t = byId.get(n.id)!
                const lk = looks.get(n.id)!
                const at = lk.loop ? 'bad' : lk.tone
                const off = lit ? !isLit(n.id) : lk.dim
                const word = !lit || n.id === hover ? lk.detail : lit.under.has(n.id) ? 'Needed first' : lit.over.has(n.id) ? 'Waits for it' : lit.turn.has(n.id) ? 'Same part, goes first' : lk.detail
                const list = written(n.id, n.ends)
                const more = n.goals.filter((g) => !n.ends.includes(g))
                return (
                  <button
                    key={n.id}
                    type="button"
                    data-task={n.id}
                    className={`flw-task flw-${at}${selected === n.id ? ' flw-on' : ''}${off ? ' flw-off' : ''}${lk.hit ? ' flw-hit' : ''}`}
                    style={{ left: n.x, top: n.y, width: flow.words, '--r': `${n.r}px`, '--goal': inkOf(n), '--at': n.step } as CSSProperties}
                    aria-pressed={selected === n.id}
                    aria-label={`Task ${t.id}, ${t.title}. Step ${n.step}. ${lk.label}.${n.goals.length ? ` For ${n.goals.map((g) => names.get(g)).join(', ')}.` : ''}`}
                    title={more.length ? `Also works towards: ${more.map((g) => names.get(g)).join(' · ')}` : n.goals.length ? undefined : 'Not part of a goal'}
                    onClick={() => onSelect(n.id)}
                    onMouseEnter={() => setHover(n.id)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={(e) => {
                      setHover(n.id)
                      if (e.currentTarget.matches(':focus-visible')) show(n)
                    }}
                    onBlur={() => setHover(null)}
                  >
                    {at === 'run' && (
                      <span className="flw-pip">
                        <Pip state="working" size={30} />
                      </span>
                    )}
                    <span className="flw-stop">
                      <Ring r={n.r} colors={n.goals.map(color)} />
                      <span className="flw-mark">{at === 'ok' ? <Icon name="check" size={12} strokeWidth={3.5} /> : at === 'bad' || at === 'needs' ? <Icon name={lk.loop ? 'alert' : lk.icon} size={11} strokeWidth={2.5} /> : null}</span>
                    </span>
                    <span className="flw-name">
                      {lk.fix && <Icon name="sparkle" size={11} />} {t.title}
                    </span>
                    {list.length > 0 && (
                      <span className="flw-ends">
                        {list.map((g) => (
                          <span key={g} style={{ '--goal': color(g) } as CSSProperties}>
                            <i />
                            <span>{names.get(g)}</span>
                          </span>
                        ))}
                      </span>
                    )}
                    {word && <span className="flw-word">{word}</span>}
                  </button>
                )
              })}
            </div>
            {/* Over the plan and always life size, so a step has its name however far in or out. */}
            <div className={`flw-heads${flow.headY * view.k + view.y < 6 ? ' flw-pinned' : ''}`}>
              {flow.steps.map((s) => (
                <div key={s.n} className="flw-head" style={{ left: s.x * view.k + view.x, top: Math.max(6, flow.headY * view.k + view.y) }} title={s.ids.length > 1 ? 'These do not wait for each other, so agents can build them at the same time.' : undefined}>
                  <span>Step {s.n}</span>
                  {s.ids.length > 1 && <b>{s.ids.length} side by side</b>}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      <footer className="flw-foot">
        {children}
        {flow.lines.some((l) => !l.needs) && (
          <span className="flw-key" title="Dotted: both change the same part of the app, so one goes after the other. If the first fails, the second still gets built.">
            <i /> takes turns
          </span>
        )}
        {stack.unbuilt.length > 0 && (
          <div className="flw-none" title={`No task in the plan builds these yet:\n${stack.unbuilt.map((g) => names.get(g)).join('\n')}`}>
            <b>Not planned yet</b>
            {stack.unbuilt.slice(0, 2).map((g) => (
              <span key={g}>
                <i /> <span>{names.get(g)}</span>
              </span>
            ))}
            {stack.unbuilt.length > 2 && <em>and {stack.unbuilt.length - 2} more</em>}
          </div>
        )}
        <div className="flw-zoom" role="group" aria-label="Zoom">
          <button type="button" aria-label="Zoom out" title="Zoom out (-)" onClick={() => map.zoom(1 / STEP)}>
            <Icon name="minus" size={14} />
          </button>
          <button type="button" aria-label="Show the whole plan" title="Show the whole plan (0)" disabled={map.whole} onClick={map.fit}>
            <Icon name="fit" size={14} />
          </button>
          <button type="button" aria-label="Zoom in" title="Zoom in (+)" onClick={() => map.zoom(STEP)}>
            <Icon name="plus" size={14} />
          </button>
        </div>
      </footer>
    </div>
  )
}
