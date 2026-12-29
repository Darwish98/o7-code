// What an agent makes to show a finished product with. The demo video is a page that can draw any moment of itself,
// which Agent Ship films frame by frame; the picture to share is a page it photographs once. Pure: the words, times
// and checks both sides share.

export const FILM_SIZE = { width: 1920, height: 1080, fps: 30 } as const
/** Seconds. Shorter says nothing, longer is not watched to its end. */
export const FILM_LENGTH = { min: 8, max: 75 } as const

/** What an agent makes for Launch: the demo video, or the picture to share. */
export type Kind = 'film' | 'picture'
export const isKind = (v: unknown): v is Kind => v === 'film' || v === 'picture'

/** The size every site shows a link's picture at. It is saved at twice this. */
export const PICTURE_SIZE = { width: 1200, height: 630 } as const

export type StudioStep = 'gather' | 'write' | 'look' | 'film'
export const STUDIO_STEPS: Readonly<Record<Kind, readonly { id: StudioStep; title: string }[]>> = {
  film: [
    { id: 'gather', title: 'Look at your app' },
    { id: 'write', title: 'Design the video' },
    { id: 'look', title: 'Watch it back' },
    { id: 'film', title: 'Film it' }
  ],
  picture: [
    { id: 'gather', title: 'Look at your app' },
    { id: 'write', title: 'Design it' },
    { id: 'look', title: 'Check it' }
  ]
}

/** A finished one. */
export interface Made {
  /** Seconds. 0 for a picture. */
  length: number
  madeAt: number
  costUsd: number
  /** There is an earlier version to go back to. */
  undo: boolean
}

export interface StudioState {
  kind: Kind
  projectId: string
  made: Made | null
  /** Set while one is being made. */
  busy: { step: StudioStep; line: string; /** 0 to 1, while filming. */ done: number; /** How it looks so far, small, as a data address. */ frame: string } | null
  error: string
}

export interface StudioAsk {
  kind: Kind
  projectId: string
  name: string
  line: string
  /** Only what was shown to work: neither claims anything else. */
  goals: string[]
  link: string
  /** The person's own picture of the app, as a data address, or ''. */
  shot: string
  /** What it should show, or what to change about the one there is. */
  note: string
  /** Change the one there is, or make a new one. */
  change: boolean
}

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** What came over the bridge, held to its shape. */
export function readAsk(raw: unknown): StudioAsk {
  const r = (raw ?? {}) as Record<string, unknown>
  const shot = typeof r.shot === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(r.shot) && r.shot.length < 8_000_000 ? r.shot : ''
  return {
    kind: r.kind === 'picture' ? 'picture' : 'film',
    projectId: clean(r.projectId, 200),
    name: clean(r.name, 120),
    line: clean(r.line, 300),
    goals: (Array.isArray(r.goals) ? r.goals : []).map((g) => clean(g, 200)).filter(Boolean).slice(0, 12),
    link: clean(r.link, 300),
    shot,
    note: typeof r.note === 'string' ? r.note.trim().slice(0, 2000) : '',
    change: r.change === true
  }
}

/** The moments worth looking at before filming: spread out, away from the very first and last frame. */
export function stillTimes(length: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => Number(((length * (i + 0.5)) / count).toFixed(2)))
}

/** What the length the page gives says is wrong with it, or ''. */
export function lengthProblem(length: unknown): string {
  if (typeof length !== 'number' || !Number.isFinite(length)) return 'window.DURATION is not a number: it must be the length in seconds.'
  if (length < FILM_LENGTH.min || length > FILM_LENGTH.max) return `window.DURATION is ${length}: it must be between ${FILM_LENGTH.min} and ${FILM_LENGTH.max} seconds.`
  return ''
}

/** Whether a small grid of a frame's pixels (BGRA) is one flat colour: nothing drawn. */
export function isEmptyFrame(pixels: Uint8Array): boolean {
  for (let i = 4; i < pixels.length; i += 4) {
    if (Math.abs(pixels[i] - pixels[0]) > 6 || Math.abs(pixels[i + 1] - pixels[1]) > 6 || Math.abs(pixels[i + 2] - pixels[2]) > 6) return false
  }
  return true
}
