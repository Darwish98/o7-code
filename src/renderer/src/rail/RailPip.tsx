import { useEffect, useRef, useState, type JSX } from 'react'
import type { BoardAsk, RailFacts } from '../../../shared/rail'
import { Pip, type PipState, type PipTone } from '../components/Pip'
import { Above } from './Above'

/** How long Pip jumps when it is pressed. */
const JUMP_MS = 1100

/** How the whole board feels, in one Pip: the most urgent lane wins. */
function moodOf(s: RailFacts): { state: PipState; tone: PipTone; says: string } {
  if (s.needs) return { state: 'waiting', tone: 'needs', says: `${s.needs} waiting on you` }
  if (s.running) return { state: 'working', tone: 'running', says: `${s.running} running` }
  if (s.ready) return { state: 'review', tone: 'ready', says: `${s.ready} ready to ship` }
  return { state: 'idle', tone: 'done', says: 'all quiet' }
}

/**
 * Pip at the top of the rail does what the board is doing: waits when something needs you, types while agents work.
 * It always knows the one move worth making now: point at it and it says so, press it and it takes you there.
 */
export function RailPip({ facts, onAsk }: { facts: RailFacts; onAsk: (a: BoardAsk) => void }): JSX.Element {
  const mood = moodOf(facts)
  const at = useRef<HTMLButtonElement>(null)
  const [near, setNear] = useState(false)
  const [jumping, setJumping] = useState(false)

  useEffect(() => {
    if (!jumping) return
    const t = window.setTimeout(() => setJumping(false), JUMP_MS)
    return () => window.clearTimeout(t)
  }, [jumping])

  return (
    <button
      ref={at}
      type="button"
      className={`rail-pip pipb pipb-${mood.tone}`}
      onMouseEnter={() => setNear(true)}
      onMouseLeave={() => setNear(false)}
      onFocus={(e) => setNear(e.target.matches(':focus-visible'))}
      onBlur={() => setNear(false)}
      onClick={() => {
        setNear(false)
        setJumping(true)
        onAsk(facts.move.ask)
      }}
      aria-label={`Pip, ${mood.says}. Next: ${facts.move.label}. ${facts.move.hint}`}
    >
      {/* Keyed by the move, so it plays from its first frame. */}
      <Pip key={String(jumping || near)} state={jumping ? 'jumping' : near ? 'waving' : mood.state} size={44} />
      {near && (
        <Above anchor={at} className="tip rail-says">
          <strong>{facts.move.label}</strong>
          {facts.move.hint}
        </Above>
      )}
    </button>
  )
}
