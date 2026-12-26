import { useMemo, useState, type CSSProperties, type JSX } from 'react'
import { routeLayout, type RouteGoal } from '../../../shared/route'
import type { PlanTask } from '../../../shared/planGraph'
import { Icon, type IconName } from '../components/Icon'
import { Pip } from '../components/Pip'

/** One colour per goal line, readable on the light and the dark theme. Past ten they repeat. */
export const LINE_HEX = ['#E8713C', '#3E9BE0', '#3DBB74', '#B57BE8', '#E0B232', '#E35D8F', '#2CB9B0', '#8C9BEB', '#C9894A', '#7FB648']

/** How one task looks on the map. */
export interface StationLook {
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
  done: 'Built',
  building: 'Being built',
  needs: 'Needs you',
  bad: 'Stuck',
  planned: '',
  none: 'No task builds this yet'
}

/**
 * The plan as a metro map: each goal a coloured line through the tasks that build it, left to right in the order
 * they can be built, ending at a station named after the goal. Hover a goal to see only its line; hover a task to
 * see the goals it serves.
 */
export function PlanRoute({
  tasks,
  layer,
  goals,
  look,
  selected,
  onSelect
}: {
  tasks: PlanTask[]
  layer: Record<string, number>
  goals: RouteGoal[]
  look: (t: PlanTask) => StationLook
  selected: string | null
  onSelect: (id: string) => void
}): JSX.Element {
  const route = useMemo(() => routeLayout(tasks, layer, goals), [tasks, layer, goals])
  const [goalFocus, setGoalFocus] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const [taskFocus, setTaskFocus] = useState<string | null>(null)
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])
  const looks = useMemo(() => new Map(tasks.map((t) => [t.id, look(t)])), [tasks, look])

  const focusGoal = goalFocus ?? pinned
  // What is lit: one goal's line and stops, or every line through one task.
  const litLines = focusGoal ? new Set([focusGoal]) : taskFocus ? new Set(route.stations.get(taskFocus)?.lines ?? []) : null
  const litStops = focusGoal ? new Set(route.lines.find((l) => l.goal === focusGoal)?.stops ?? []) : taskFocus ? new Set([taskFocus]) : null

  const stateOf = (stops: string[]): GoalState => {
    if (!stops.length) return 'none'
    const tones = stops.map((s) => looks.get(s)?.tone)
    if (tones.every((t) => t === 'ok')) return 'done'
    if (tones.includes('bad')) return 'bad'
    if (tones.includes('needs')) return 'needs'
    if (tones.includes('run') || tones.includes('ok')) return 'building'
    return 'planned'
  }

  return (
    <div className="rt" style={{ width: route.width, height: route.height }} data-lit={litLines ? '' : undefined}>
      <svg className="rt-svg" width={route.width} height={route.height} aria-hidden="true">
        {route.columns
          .filter((c) => c.count > 1)
          .map((c) => (
            <rect key={c.layer} className="rt-band" x={c.x - 86} y={c.top - 34} width={172} height={c.bottom - c.top + 104} rx={18} />
          ))}
        {route.tracks.map((t) => (
          <path key={`${t.from}>${t.to}`} className={`rt-track${looks.get(t.from)?.tone === 'ok' ? ' rt-track-ok' : ''}${looks.get(t.to)?.loop && looks.get(t.from)?.loop ? ' rt-track-bad' : ''}`} d={t.d} />
        ))}
        {/* Every line's outline first, then every line: lines cross cleanly and never cut each other. */}
        {(['casing', 'stroke'] as const).map((layerName) =>
          route.lines.map((l) => {
            const off = litLines && !litLines.has(l.goal)
            return (
              <g key={`${layerName}${l.goal}`} className={`rt-line${off ? ' rt-off' : ''}${litLines?.has(l.goal) ? ' rt-on' : ''}`} style={{ '--line': LINE_HEX[l.color] } as CSSProperties}>
                {l.paths.map((d, i) => (
                  <path key={i} className={`rt-${layerName}`} d={d} />
                ))}
              </g>
            )
          })
        )}
        <circle className="rt-start-dot" cx={route.start.x} cy={route.start.y} r={7} />
      </svg>

      {route.columns
        .filter((c) => c.count > 1)
        .map((c) => (
          <span key={c.layer} className="rt-band-label" style={{ left: c.x - 86, top: c.top - 30, width: 172 }}>
            {c.count} at the same time
          </span>
        ))}
      <span className="rt-start" style={{ left: route.start.x - 30, top: route.start.y + 12 }}>
        Start
      </span>

      {[...route.stations.values()].map((s) => {
        const t = byId.get(s.id)!
        const lk = looks.get(s.id)!
        const single = s.lines.length === 1 ? LINE_HEX[route.lines.find((l) => l.goal === s.lines[0])!.color] : undefined
        const off = (litStops && !litStops.has(s.id)) || lk.dim
        const goalsHere = s.lines.map((g) => goals.find((x) => x.id === g)?.name).filter(Boolean)
        return (
          <button
            key={s.id}
            type="button"
            className={`rt-st rt-tone-${lk.loop ? 'bad' : lk.tone}${selected === s.id ? ' rt-st-on' : ''}${off ? ' rt-off' : ''}${lk.hit ? ' rt-st-hit' : ''}`}
            style={{ left: s.x - 82, top: s.y - s.h / 2 }}
            aria-pressed={selected === s.id}
            aria-label={`Task ${t.id}, ${t.title}. ${lk.label}.${goalsHere.length ? ` For ${goalsHere.join(', ')}.` : ''}`}
            title={goalsHere.length ? `For: ${goalsHere.join(' · ')}` : 'Not part of a goal'}
            onClick={() => onSelect(s.id)}
            onMouseEnter={() => setTaskFocus(s.id)}
            onMouseLeave={() => setTaskFocus(null)}
            onFocus={() => setTaskFocus(s.id)}
            onBlur={() => setTaskFocus(null)}
          >
            {lk.tone === 'run' && <Pip state="working" size={30} className="rt-pip" />}
            <span className={`rt-dot${s.lines.length > 1 ? ' rt-dot-x' : ''}`} style={{ height: s.h, ...(single ? { borderColor: single } : {}) }}>
              {lk.tone === 'ok' ? <Icon name="check" size={13} /> : lk.tone === 'bad' || lk.tone === 'needs' ? <Icon name={lk.icon} size={12} /> : t.id}
            </span>
            <span className="rt-name">
              {t.title}
              {lk.fix && (
                <i className="rt-fix">
                  <Icon name="sparkle" size={9} /> Fix
                </i>
              )}
            </span>
            {lk.detail && <span className="rt-detail">{lk.detail}</span>}
          </button>
        )
      })}

      {route.termini.map((term) => {
        const st = stateOf(term.stops)
        const off = litLines && !litLines.has(term.goal)
        return (
          <button
            key={term.goal}
            type="button"
            className={`rt-term rt-term-${st}${off ? ' rt-off' : ''}${pinned === term.goal ? ' rt-term-on' : ''}`}
            style={{ left: term.x - 11, top: term.y - 11, '--line': LINE_HEX[term.color] } as CSSProperties}
            aria-pressed={pinned === term.goal}
            title={term.stops.length ? `Built by task${term.stops.length === 1 ? '' : 's'} ${term.stops.join(', ')}. Click to show only this line.` : 'No task in the plan builds this goal yet'}
            onMouseEnter={() => setGoalFocus(term.goal)}
            onMouseLeave={() => setGoalFocus(null)}
            onFocus={() => setGoalFocus(term.goal)}
            onBlur={() => setGoalFocus(null)}
            onClick={() => setPinned((p) => (p === term.goal ? null : term.goal))}
          >
            <span className="rt-term-dot">{st === 'done' && <Icon name="check" size={11} />}</span>
            <span className="rt-term-text">
              <strong>{term.name}</strong>
              {GOAL_WORD[st] && <small>{GOAL_WORD[st]}</small>}
            </span>
          </button>
        )
      })}
    </div>
  )
}
