import type { CSSProperties, JSX } from 'react'
import sheetSmall from '../assets/pip/pip-96.webp'
import sheetLarge from '../assets/pip/pip-192.webp'

// Pip, Agent Ship's agent: a cube-headed robot with a backpack and a laptop.
// One sprite sheet (8 columns x 11 rows, 192 x 208 per cell): nine animated
// states in rows 0-8, and in rows 9-10 sixteen head directions, clockwise from
// up (0) through right (90), down (180) and left (270), 22.5 degrees apart.

export type PipState = 'idle' | 'running-right' | 'running-left' | 'waving' | 'jumping' | 'failed' | 'waiting' | 'working' | 'review'

const STATES: Record<PipState, { row: number; frames: number; ms: number }> = {
  idle: { row: 0, frames: 6, ms: 1600 },
  'running-right': { row: 1, frames: 8, ms: 720 },
  'running-left': { row: 2, frames: 8, ms: 720 },
  waving: { row: 3, frames: 4, ms: 760 },
  jumping: { row: 4, frames: 5, ms: 820 },
  failed: { row: 5, frames: 8, ms: 2000 },
  waiting: { row: 6, frames: 6, ms: 1300 },
  working: { row: 7, frames: 6, ms: 900 },
  review: { row: 8, frames: 6, ms: 1700 }
}

/** What each state means, for tooltips and screen readers. */
export const PIP_SAYS: Record<PipState, string> = {
  idle: 'resting',
  'running-right': 'on the move',
  'running-left': 'on the move',
  waving: 'saying hello',
  jumping: 'celebrating: it shipped',
  failed: 'stuck: something failed',
  waiting: 'waiting for you',
  working: 'working on it',
  review: 'looking over finished work'
}

const COLS = 8
const ROWS = 11
const ASPECT = 192 / 208

/** The sheet cell for a head direction, clockwise from up. */
function lookCell(degrees: number): { row: number; col: number } {
  const i = Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16
  return { row: 9 + Math.floor(i / 8), col: i % 8 }
}

/** Pip in a state (animated), or holding a pose looking one way (`look`, in degrees clockwise from up). `size` is its height in pixels. */
export function Pip({ state = 'idle', look, size = 40, className = '', title, hd }: { state?: PipState; look?: number; size?: number; className?: string; title?: string; /** Always the full-size sheet: for a Pip that gets zoomed in on. */ hd?: boolean }): JSX.Element {
  const h = size
  const w = size * ASPECT
  // The small sheet is sharp up to ~50px on a 2x screen; above that, the full one.
  const sheet = hd || size > 52 ? sheetLarge : sheetSmall
  const base: CSSProperties = {
    width: w,
    height: h,
    backgroundImage: `url(${sheet})`,
    backgroundSize: `${w * COLS}px ${h * ROWS}px`
  }
  if (look !== undefined) {
    const { row, col } = lookCell(look)
    return <span role="img" aria-label={title ?? 'Pip looking around'} title={title} className={`pip ${className}`} style={{ ...base, backgroundPosition: `${-col * w}px ${-row * h}px` }} />
  }
  const s = STATES[state]
  const style = {
    ...base,
    backgroundPositionY: `${-s.row * h}px`,
    '--pip-end': `${-s.frames * w}px`,
    animation: `pip-play ${s.ms}ms steps(${s.frames}) infinite`
  } as CSSProperties
  return <span role="img" aria-label={title ?? `Pip ${PIP_SAYS[state]}`} title={title} className={`pip ${className}`} style={style} />
}

export type PipTone = 'needs' | 'failed' | 'running' | 'ready' | 'done'

/**
 * Pip in a status circle: the ring is the lane's colour (and pulses while it
 * works or waits on you), the fill is the agent's own colour, so cards from
 * different agents stay tellable apart at a glance.
 */
export function PipBadge({ state, tone, size = 36, crew, dim, title }: { state: PipState; tone: PipTone; size?: number; crew?: string; dim?: boolean; title?: string }): JSX.Element {
  return (
    <span className={`pipb pipb-${tone}${dim ? ' pipb-dim' : ''}`} style={{ width: size, height: size, ['--crew' as string]: crew } as CSSProperties} title={title ?? `Pip is ${PIP_SAYS[state]}`}>
      <Pip state={state} size={size * 1.02} title={title ?? `Pip is ${PIP_SAYS[state]}`} />
    </span>
  )
}

/** Pip for a live agent: typing while it works, asking while it waits on you, resting otherwise. */
export function livePip(e: { working: boolean; needsInput: boolean }, paused: boolean): { state: PipState; tone: PipTone } {
  if (paused || e.needsInput) return { state: 'waiting', tone: 'needs' }
  if (e.working) return { state: 'working', tone: 'running' }
  return { state: 'idle', tone: 'done' }
}
