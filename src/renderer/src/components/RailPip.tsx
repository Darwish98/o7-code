import { useEffect, useRef, useState, type JSX } from 'react'
import { Pip, PIP_SAYS, type PipState, type PipTone } from './Pip'

export interface BoardStats {
  needs: number
  running: number
  ready: number
  /** Today's work at API prices, already formatted. */
  spentToday?: string
}

/** Every move Pip has, in the order a click steps through them. The last one turns its head all the way round. */
const MOVES: (PipState | 'look')[] = ['waving', 'working', 'review', 'jumping', 'running-right', 'running-left', 'waiting', 'failed', 'idle', 'look']

const MOVE_NAMES: Record<PipState | 'look', string> = {
  idle: 'resting',
  'running-right': 'running',
  'running-left': 'running back',
  waving: 'hello!',
  jumping: 'shipped!',
  failed: 'oops',
  waiting: 'waiting',
  working: 'typing',
  review: 'reviewing',
  look: 'looking'
}

const SHOW_MS = 2600

/** How the whole board feels, in one Pip: the most urgent lane wins. */
function moodOf(s: BoardStats): { state: PipState; tone: PipTone; says: string } {
  if (s.needs) return { state: 'waiting', tone: 'needs', says: `${s.needs} waiting on you` }
  if (s.running) return { state: 'working', tone: 'running', says: `${s.running} running` }
  if (s.ready) return { state: 'review', tone: 'ready', says: `${s.ready} ready to ship` }
  return { state: 'idle', tone: 'done', says: 'all quiet' }
}

/**
 * Pip at the top of the rail: it does what the board is doing (waits when
 * something needs you, types while agents work), with the lane counts under it.
 * A click makes it show off its next move.
 */
export function RailPip({ stats }: { stats: BoardStats }): JSX.Element {
  const mood = moodOf(stats)
  const [move, setMove] = useState<number | null>(null)
  const [look, setLook] = useState(0)
  const next = useRef(0)

  // A move plays for a moment, then Pip goes back to the board's mood.
  useEffect(() => {
    if (move === null) return
    const t = window.setTimeout(() => setMove(null), SHOW_MS)
    return () => window.clearTimeout(t)
  }, [move])

  // Looking around: step through the sixteen head directions.
  const looking = move !== null && MOVES[move] === 'look'
  useEffect(() => {
    if (!looking) return
    setLook(0)
    const t = window.setInterval(() => setLook((d) => d + 22.5), SHOW_MS / 18)
    return () => window.clearInterval(t)
  }, [looking])

  const play = (): void => {
    setMove(next.current)
    next.current = (next.current + 1) % MOVES.length
  }

  const current = move === null ? null : MOVES[move]
  const says = current ? MOVE_NAMES[current] : mood.says

  return (
    <div className="rail-pip">
      <button
        type="button"
        className={`rail-pip-btn pipb pipb-${mood.tone}`}
        onClick={play}
        title={`Pip is ${current ? MOVE_NAMES[current] : PIP_SAYS[mood.state]}. Click to see its moves.`}
        aria-label={`Pip, ${says}. Play the next move.`}
      >
        {/* Keyed by move so each click restarts the animation from its first frame. */}
        <Pip key={move ?? 'mood'} state={current && current !== 'look' ? current : mood.state} look={current === 'look' ? look : undefined} size={48} />
      </button>
      {/* Pip's mood already says how the board is; words show only while it plays a move. */}
      {current && <span className="rail-pip-move">{says}</span>}
    </div>
  )
}
