import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react'
import { above, below, stackLayout, type StackGoal } from '../../../shared/plan/stack'
import type { PlanTask } from '../../../shared/plan/planGraph'
import { Icon, type IconName } from '../components/Icon'
import { Pip } from '../components/Pip'

/** One colour per goal, readable on the light and the dark theme. Past ten they repeat. */
export const GOAL_HEX = ['#E8713C', '#3E9BE0', '#3DBB74', '#B57BE8', '#E0B232', '#E35D8F', '#2CB9B0', '#8C9BEB', '#C9894A', '#7FB648']
const hex = (i: number | undefined): string => GOAL_HEX[(i ?? 0) % GOAL_HEX.length]

/** How one task looks in the building. */
export interface BlockLook {
  tone: 'idle' | 'run' | 'ok' | 'bad' | 'needs'
  icon: IconName
  /** Under the title, only when worth a glance: building, needs you, failed, or a task missing its check. */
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

type GoalState = 'done' | 'building' | 'needs' | 'bad' | 'planned' | 'none'

const GOAL_WORD: Record<GoalState, string> = {
  done: 'Reached',
  building: 'On its way',
  needs: 'Needs you',
  bad: 'Stuck',
  planned: '',
  none: 'No task builds this yet'
}

/** What is lit, and how: the task or goal pointed at, what it rests on, and what rests on it. */
interface Focus {
  kind: 'task' | 'goal'
  id: string
}

/**
 * The plan as a building, read from the bottom up: each floor is the tasks agents build at the same time, and it
 * rests on the floors under it. A goal's flag stands on the floor that finishes it. Point at a task to light what
 * it rests on and what builds on it, with a beam to each; point at a flag to light the tasks that build that goal.
 */
export function PlanStack({
  tasks,
  layer,
  goals,
  look,
  selected,
  onSelect
}: {
  tasks: PlanTask[]
  layer: Record<string, number>
  goals: StackGoal[]
  look: (t: PlanTask) => BlockLook
  selected: string | null
  onSelect: (id: string) => void
}): JSX.Element {
  const stack = useMemo(() => stackLayout(tasks, layer, goals), [tasks, layer, goals])
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])
  const looks = useMemo(() => new Map(tasks.map((t) => [t.id, look(t)])), [tasks, look])
  const names = useMemo(() => new Map(goals.map((g) => [g.id, g.name])), [goals])
  const [hover, setHover] = useState<Focus | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const focus: Focus | null = hover ?? (pinned ? { kind: 'goal', id: pinned } : null)

  // What is lit: a task, everything it rests on (under) and everything resting on it (over); or a goal's tasks.
  const lit = useMemo(() => {
    if (!focus) return null
    if (focus.kind === 'goal') return { self: new Set(stack.builds.get(focus.id) ?? []), under: new Set<string>(), over: new Set<string>() }
    return { self: new Set([focus.id]), under: below(stack, focus.id), over: above(stack, focus.id) }
  }, [focus, stack])

  const stateOf = (goal: string): GoalState => {
    const ids = stack.builds.get(goal) ?? []
    if (!ids.length) return 'none'
    const tones = ids.map((s) => looks.get(s)?.tone)
    if (tones.every((t) => t === 'ok')) return 'done'
    if (tones.includes('bad')) return 'bad'
    if (tones.includes('needs')) return 'needs'
    if (tones.includes('run') || tones.includes('ok')) return 'building'
    return 'planned'
  }

  // Beams from the task pointed at to the ones it rests on directly, and up to the ones resting on it.
  const box = useRef<HTMLDivElement>(null)
  const [beams, setBeams] = useState<{ d: string; up: boolean }[]>([])
  useLayoutEffect(() => {
    const el = box.current
    if (!el || focus?.kind !== 'task') return setBeams([])
    const origin = el.getBoundingClientRect()
    const rectOf = (id: string): DOMRect | undefined => el.querySelector<HTMLElement>(`[data-block="${CSS.escape(id)}"]`)?.getBoundingClientRect()
    const me = rectOf(focus.id)
    if (!me) return setBeams([])
    const x = (r: DOMRect): number => r.left + r.width / 2 - origin.left + el.scrollLeft
    const top = (r: DOMRect): number => r.top - origin.top + el.scrollTop
    const bottom = (r: DOMRect): number => r.bottom - origin.top + el.scrollTop
    const curve = (x1: number, y1: number, x2: number, y2: number): string => {
      const m = (y1 + y2) / 2
      return `M${x1},${y1} C${x1},${m} ${x2},${m} ${x2},${y2}`
    }
    const out: { d: string; up: boolean }[] = []
    for (const id of stack.under.get(focus.id) ?? []) {
      const r = rectOf(id)
      if (r) out.push({ d: curve(x(me), bottom(me), x(r), top(r) - 8), up: false })
    }
    for (const id of stack.over.get(focus.id) ?? []) {
      const r = rectOf(id)
      if (r) out.push({ d: curve(x(me), top(me) - 8, x(r), bottom(r)), up: true })
    }
    setBeams(out)
  }, [focus, stack])

  // The ground floor is where reading starts: open at the bottom of a tall building.
  const opened = useRef(false)
  useLayoutEffect(() => {
    const scroller = box.current?.closest('.pm-canvas')
    if (!scroller || opened.current || !stack.floors.length) return
    opened.current = true
    scroller.scrollTop = scroller.scrollHeight
  }, [stack.floors.length])

  const flag = (goal: string): JSX.Element => {
    const st = stateOf(goal)
    // A goal is lit when it is pointed at, or when the task pointed at builds it.
    const on = focus?.kind === 'goal' ? focus.id === goal : focus ? Boolean(byId.get(focus.id)?.covers?.includes(goal)) : false
    const off = focus && !on
    const ids = stack.builds.get(goal) ?? []
    return (
      <button
        key={goal}
        type="button"
        className={`stk-flag stk-flag-${st}${on ? ' stk-flag-on' : ''}${off ? ' stk-off' : ''}`}
        style={{ '--goal': hex(stack.color.get(goal)) } as CSSProperties}
        aria-pressed={pinned === goal}
        title={ids.length ? `Built by task${ids.length === 1 ? '' : 's'} ${ids.join(', ')}. Click to keep them lit.` : 'No task in the plan builds this goal yet'}
        onMouseEnter={() => setHover({ kind: 'goal', id: goal })}
        onMouseLeave={() => setHover(null)}
        onFocus={() => setHover({ kind: 'goal', id: goal })}
        onBlur={() => setHover(null)}
        onClick={() => setPinned((p) => (p === goal ? null : goal))}
      >
        <span className="stk-flag-mark" aria-hidden="true">
          {st === 'done' && <Icon name="check" size={10} strokeWidth={3} />}
        </span>
        <span className="stk-flag-text">
          <strong>{names.get(goal)}</strong>
          {GOAL_WORD[st] && <small>{GOAL_WORD[st]}</small>}
        </span>
      </button>
    )
  }

  return (
    <div ref={box} className={`stk${focus ? ' stk-lit' : ''}`}>
      <svg className="stk-beams" aria-hidden="true">
        {beams.map((b, i) => (
          <path key={i} className={b.up ? 'stk-beam stk-beam-up' : 'stk-beam'} d={b.d} />
        ))}
      </svg>

      {stack.unbuilt.length > 0 && (
        <div className="stk-row stk-roof">
          <div className="stk-level">
            <Icon name="alert" size={15} />
            <span>Not planned</span>
          </div>
          <div className="stk-blocks stk-blocks-empty">Nothing in the plan builds these yet. Add a task for them, or let the planner.</div>
          <div className="stk-flags">{stack.unbuilt.map(flag)}</div>
        </div>
      )}

      {[...stack.floors].reverse().map((f) => {
        const tones = f.ids.map((id) => looks.get(id)?.tone)
        const state = tones.every((t) => t === 'ok') ? 'done' : tones.includes('run') ? 'run' : tones.some((t) => t === 'bad' || t === 'needs') ? 'bad' : 'idle'
        const many = f.ids.length > 1
        return (
          <section key={f.n} className={`stk-row stk-floor stk-floor-${state}`} aria-label={`Floor ${f.n}: ${f.ids.length} task${many ? 's' : ''}`}>
            <div className="stk-level" title={many ? `These ${f.ids.length} tasks do not need each other, so agents build them at the same time.` : f.n === 1 ? 'Built first: everything above rests on it.' : 'Built once the floors under it are.'}>
              <b>{f.n}</b>
              <span>
                {f.n === 1 && !many ? (
                  'First'
                ) : many ? (
                  <>
                    <span className="stk-crew" aria-hidden="true">
                      {f.ids.slice(0, 4).map((id) => (
                        <i key={id} />
                      ))}
                    </span>
                    {f.ids.length} at once
                  </>
                ) : (
                  'Then'
                )}
              </span>
            </div>
            <div className={`stk-blocks${f.ids.length > 5 ? ' stk-blocks-wrap' : ''}`}>
              {f.ids.map((id) => {
                const t = byId.get(id)!
                const lk = looks.get(id)!
                const covers = (t.covers ?? []).filter((g) => names.has(g))
                const role = !lit ? '' : lit.self.has(id) ? ' stk-self' : lit.under.has(id) ? ' stk-under' : lit.over.has(id) ? ' stk-over' : ' stk-off'
                return (
                  <button
                    key={id}
                    type="button"
                    data-block={id}
                    className={`stk-block stk-tone-${lk.loop ? 'bad' : lk.tone}${selected === id ? ' stk-block-on' : ''}${role}${lk.dim && !lit ? ' stk-off' : ''}${lk.hit ? ' stk-hit' : ''}`}
                    aria-pressed={selected === id}
                    aria-label={`Task ${t.id}, ${t.title}. ${lk.label}.${covers.length ? ` For ${covers.map((g) => names.get(g)).join(', ')}.` : ''}`}
                    title={covers.length ? `For: ${covers.map((g) => names.get(g)).join(' · ')}` : 'Not part of a goal'}
                    onClick={() => onSelect(id)}
                    onMouseEnter={() => setHover({ kind: 'task', id })}
                    onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover({ kind: 'task', id })}
                    onBlur={() => setHover(null)}
                  >
                    {lk.tone === 'run' && <Pip state="working" size={30} className="stk-pip" />}
                    <span className="stk-head">
                      <span className="stk-id">{lk.tone === 'ok' ? <Icon name="check" size={11} strokeWidth={3} /> : lk.tone === 'bad' || lk.tone === 'needs' ? <Icon name={lk.icon} size={11} /> : t.id}</span>
                      <span className="stk-dots" aria-hidden="true">
                        {covers.map((g) => (
                          <i key={g} style={{ background: hex(stack.color.get(g)) }} />
                        ))}
                      </span>
                      {lk.fix && (
                        <span className="stk-fix">
                          <Icon name="sparkle" size={9} /> Fix
                        </span>
                      )}
                    </span>
                    <span className="stk-name">{t.title}</span>
                    {lk.detail && <span className="stk-detail">{lk.detail}</span>}
                    {lit?.under.has(id) && <span className="stk-tag">Needed first</span>}
                    {lit?.over.has(id) && <span className="stk-tag stk-tag-up">Waits for it</span>}
                  </button>
                )
              })}
              <span className="stk-slab" aria-hidden="true" />
            </div>
            <div className="stk-flags">{f.goals.map(flag)}</div>
          </section>
        )
      })}

      <div className="stk-ground">
        <span className="stk-ground-line" aria-hidden="true" />
        Your project today
      </div>
    </div>
  )
}
