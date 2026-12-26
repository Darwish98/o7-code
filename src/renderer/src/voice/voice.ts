import { useSyncExternalStore } from 'react'
import { steady, STEADY_START, type Steady } from '../../../shared/speech'

/**
 * Talking instead of typing, for any text box: one microphone for the whole app, so Pip and every mic button see
 * the same state. Everything runs on this computer.
 *
 * Words show while the person talks: a small, quick model (Moonshine) writes a draft of what is being said a few
 * times a second. Each time they pause, Whisper writes that stretch properly, with punctuation, and the draft words
 * settle into the box. People who talk another language than English get Whisper alone, phrase by phrase.
 */
export type VoicePhase =
  /** Not listening. */
  | 'off'
  /** The speech model is not on this computer yet: the person is asked before it is downloaded. */
  | 'need-model'
  | 'downloading'
  /** The model is starting up. */
  | 'loading'
  /** The mic is open and it is quiet: waiting for the person. */
  | 'listening'
  /** The person is talking. */
  | 'hearing'
  /** What was said is being written down. */
  | 'writing'
  | 'error'

export interface VoiceSnapshot {
  phase: VoicePhase
  /** Which text box the mic is for. */
  owner: string | null
  /** Download progress, 0 to 1. */
  progress: number
  /** How loud the voice is right now, 0 to 1, for anything that moves with it. */
  level: number
  error: string
  /** Size of the speech model to download, in MB. */
  mb: number
  /** Words heard but not yet settled into the owner's box: shown after its text, lighter, as they come. */
  draft: string
}

const RATE = 16_000
const FRAME = 1024
/** A pause this long ends a piece of speech, which is then written out properly. */
const PAUSE_MS = 700
/** A piece this long is written out even mid-sentence, so the text keeps up. */
const MAX_PIECE_S = 15
/** Audio kept from just before the voice started, so the first sound is not clipped. */
const PREROLL = 8
/** The draft is redone when this much more has been said. */
const PEEK_STEP = RATE * 0.25
/** Whisper takes about the same time for 2 s as for 25 s, so pieces waiting for it go in together, up to this. */
const BATCH_S = 26

/** The live draft model knows English only. */
const LIVE_LANG = (navigator.language || 'en').toLowerCase().startsWith('en')

let snap: VoiceSnapshot = { phase: 'off', owner: null, progress: 0, level: 0, error: '', mb: 80, draft: '' }
const subs = new Set<() => void>()
const set = (p: Partial<VoiceSnapshot>): void => {
  snap = { ...snap, ...p }
  subs.forEach((f) => f())
}

/* ---------- the two models, each in its own worker ---------- */

interface Engine {
  load(): Promise<void>
  run(audio: Float32Array): Promise<string>
  busy: boolean
  broken: boolean
}

function engine(model: 'whisper-base' | 'moonshine-tiny'): Engine {
  let worker: Worker | null = null
  let ready: Promise<void> | null = null
  const heard = new Map<number, { ok: (t: string) => void; fail: (e: Error) => void }>()
  let nextId = 1
  const getWorker = (): Worker => {
    if (worker) return worker
    const w = new Worker(new URL('./speech.worker.ts', import.meta.url), { type: 'module', name: model })
    w.onmessage = async (e: MessageEvent): Promise<void> => {
      const m = e.data as { type: string; id?: number; name?: string; text?: string; error?: string }
      if (m.type === 'file' && m.id !== undefined && m.name) {
        const bytes = await window.agentShip.voiceFile(m.name)
        const data = bytes ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : null
        w.postMessage({ type: 'file', id: m.id, data }, data ? [data as ArrayBuffer] : [])
      } else if ((m.type === 'heard' || m.type === 'error') && m.id !== undefined) {
        const h = heard.get(m.id)
        heard.delete(m.id)
        if (m.type === 'heard') h?.ok(m.text ?? '')
        else h?.fail(new Error(m.error ?? 'Speech could not be written out.'))
      }
    }
    worker = w
    return w
  }
  const e: Engine = {
    busy: false,
    broken: false,
    load() {
      ready ??= new Promise<void>((resolve, reject) => {
        const w = getWorker()
        const on = (ev: MessageEvent): void => {
          const m = ev.data as { type: string; id?: number; error?: string }
          if (m.type === 'ready' || (m.type === 'error' && m.id === undefined)) {
            w.removeEventListener('message', on)
            if (m.type === 'ready') resolve()
            else {
              ready = null
              reject(new Error(m.error))
            }
          }
        }
        w.addEventListener('message', on)
        w.postMessage({ type: 'load' })
      })
      return ready
    },
    async run(audio) {
      const id = nextId++
      e.busy = true
      try {
        return await new Promise<string>((ok, fail) => {
          heard.set(id, { ok, fail })
          getWorker().postMessage({ type: 'hear', id, audio }, [audio.buffer])
        })
      } finally {
        e.busy = false
      }
    }
  }
  return e
}

const whisper = engine('whisper-base')
const live = engine('moonshine-tiny')
live.broken = !LIVE_LANG

/* ---------- what was said, piece by piece ---------- */

interface Piece {
  owner: string
  /** Where the words go once settled. */
  say: (t: string) => void
  chunks: Float32Array[]
  samples: number
  /** Still being spoken. */
  open: boolean
  /** The draft, or Whisper's words once final. */
  text: string
  /** How much audio the draft covers. */
  peeked: number
  /** Draft words two guesses agreed on, so they stop changing. */
  steady: Steady
  /** Sent to Whisper. */
  sent: boolean
  final: boolean
}

let pieces: Piece[] = []

const join = (chunks: Float32Array[], gap = 0): Float32Array => {
  const len = chunks.reduce((n, a) => n + a.length, 0) + gap * Math.max(0, chunks.length - 1)
  const out = new Float32Array(len)
  let at = 0
  for (const a of chunks) {
    out.set(a, at)
    at += a.length + gap
  }
  return out
}

/** Shows the owner's unsettled words, and whether anything is still being written. */
function refresh(): void {
  const draft = pieces
    .filter((p) => p.owner === snap.owner && p.text)
    .map((p) => p.text)
    .join(' ')
  const talking = pieces.some((p) => p.open)
  const phase: VoicePhase = !mic ? (pieces.length ? 'writing' : 'off') : talking ? 'hearing' : pieces.length ? 'writing' : 'listening'
  const owner = phase === 'off' && snap.phase !== 'error' ? null : snap.owner
  if (['error', 'loading', 'need-model', 'downloading'].includes(snap.phase)) return draft !== snap.draft ? set({ draft }) : undefined
  if (draft !== snap.draft || phase !== snap.phase || owner !== snap.owner) set({ draft, phase, owner })
}

/** Final pieces at the front go into their boxes, in the order they were said. */
function settle(): void {
  while (pieces[0]?.final) {
    const p = pieces.shift()!
    if (p.text) p.say(p.text)
  }
  refresh()
}

/** Keeps the live draft up to date: the piece being said first, then any closed piece it has not fully heard. */
function pumpLive(): void {
  if (live.busy || live.broken) return
  const target = pieces.find((p) => p.open && p.samples - p.peeked >= PEEK_STEP && p.samples > RATE * 0.4) ?? pieces.find((p) => !p.open && !p.final && p.peeked < p.samples)
  if (!target) return
  const upTo = target.samples
  void live
    .run(join(target.chunks))
    .then((text) => {
      target.peeked = upTo
      const r = steady(target.steady, text)
      target.steady = r.state
      if (!target.final) target.text = r.shown.join(' ')
      refresh()
    })
    .catch(() => {
      // The draft is a nicety: without it, words still come at each pause.
      live.broken = true
    })
    .finally(pumpLive)
}

/** Writes out closed pieces with Whisper, oldest first, several at once when they queued up. */
function pumpFinal(): void {
  if (whisper.busy) return
  const batch: Piece[] = []
  let secs = 0
  for (const p of pieces) {
    if (p.sent) continue
    if (p.open || secs + p.samples / RATE > BATCH_S) break
    batch.push(p)
    secs += p.samples / RATE
  }
  if (!batch.length) return
  batch.forEach((p) => (p.sent = true))
  // A short silence between pieces, so words do not run together.
  const audio = join(
    batch.map((p) => join(p.chunks)),
    Math.round(RATE * 0.15)
  )
  void whisper
    .run(audio)
    .then((text) => {
      batch.forEach((p, i) => {
        p.text = i === 0 ? text : ''
        p.final = true
      })
    })
    .catch((err: Error) => {
      batch.forEach((p) => {
        p.text = ''
        p.final = true
      })
      set({ phase: 'error', error: err.message })
    })
    .finally(() => {
      settle()
      pumpFinal()
    })
}

/* ---------- the microphone ---------- */

let mic: { stream: MediaStream; ctx: AudioContext; node: ScriptProcessorNode; close: () => void } | null = null

async function openMic(owner: string, say: (t: string) => void): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  const ctx = new AudioContext({ sampleRate: RATE })
  const src = ctx.createMediaStreamSource(stream)
  const node = ctx.createScriptProcessor(FRAME, 1, 1)
  let floor = 0.01
  let piece: Piece | null = null
  const before: Float32Array[] = []
  let quietMs = 0
  let level = 0
  const close = (): void => {
    if (!piece) return
    const p = piece
    piece = null
    p.open = false
    // Under half a second is a cough or a click, not words.
    if (p.samples < RATE * 0.5) pieces = pieces.filter((x) => x !== p)
    pumpFinal()
    pumpLive()
    refresh()
  }
  node.onaudioprocess = (e): void => {
    const data = new Float32Array(e.inputBuffer.getChannelData(0))
    let sum = 0
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
    const rms = Math.sqrt(sum / data.length)
    // The room's own hum, learned while nobody talks: speech is well above it.
    if (!piece) floor = floor * 0.95 + Math.min(rms, 0.05) * 0.05
    const loud = rms > Math.max(0.012, floor * 2.6)
    level = level * 0.6 + Math.min(1, rms * 9) * 0.4
    if (loud) {
      if (!piece) {
        const pre = before.splice(0)
        piece = { owner, say, chunks: pre, samples: pre.reduce((n, a) => n + a.length, 0), open: true, text: '', peeked: 0, steady: STEADY_START, sent: false, final: false }
        pieces.push(piece)
      }
      quietMs = 0
    } else if (piece) {
      quietMs += (FRAME / RATE) * 1000
    }
    if (piece) {
      piece.chunks.push(data)
      piece.samples += data.length
      if (quietMs >= PAUSE_MS || piece.samples >= RATE * MAX_PIECE_S) {
        quietMs = 0
        close()
      } else pumpLive()
    } else {
      before.push(data)
      if (before.length > PREROLL) before.shift()
    }
    if (Math.abs(level - snap.level) > 0.02) set({ level })
    refresh()
  }
  src.connect(node)
  // A script node only runs while connected to the output; it writes silence, so nothing is played back.
  node.connect(ctx.destination)
  mic = { stream, ctx, node, close }
}

function closeMic(): void {
  if (!mic) return
  const m = mic
  mic = null
  m.close()
  m.node.onaudioprocess = null
  m.node.disconnect()
  m.stream.getTracks().forEach((t) => t.stop())
  void m.ctx.close()
}

export const voice = {
  get: (): VoiceSnapshot => snap,
  subscribe: (f: () => void): (() => void) => {
    subs.add(f)
    return () => subs.delete(f)
  },

  /** Starts listening for one text box, asking for the model first if it is not here. */
  async start(owner: string, onText: (t: string) => void): Promise<void> {
    if (mic) closeMic()
    set({ owner, error: '', level: 0, draft: '' })
    const st = await window.agentShip.voiceStatus(LIVE_LANG)
    if (st.state === 'missing') return set({ phase: 'need-model', mb: st.mb })
    if (st.state === 'downloading') return set({ phase: 'downloading' })
    try {
      set({ phase: 'loading' })
      await Promise.all([whisper.load(), live.broken ? null : live.load().catch(() => (live.broken = true))])
      if (snap.owner !== owner || snap.phase !== 'loading') return
      await openMic(owner, onText)
      // Stopped (or moved to another box) while the mic was opening.
      if (snap.owner !== owner || snap.phase !== 'loading') return closeMic()
      set({ phase: 'listening' })
    } catch (e) {
      closeMic()
      const msg = e instanceof Error ? e.message : String(e)
      set({ phase: 'error', error: /denied|not allowed|permission/i.test(msg) ? 'Agent Ship may not use the microphone. Allow it in your system settings.' : /device|found/i.test(msg) ? 'No microphone found.' : msg })
    }
  },

  /** Stops listening; what was just said is still written out. */
  stop(): void {
    const wasLoading = snap.phase === 'loading'
    closeMic()
    set({ level: 0, ...(wasLoading ? { phase: 'off' as const, owner: null } : {}) })
    refresh()
  },

  /** Downloads the speech model, then starts listening. */
  async download(owner: string, onText: (t: string) => void): Promise<void> {
    set({ phase: 'downloading', progress: 0, owner })
    const off = window.agentShip.onVoiceProgress((p) => set({ progress: p }))
    const r = await window.agentShip.downloadVoice(LIVE_LANG)
    off()
    if (!r.ok) return set({ phase: 'error', error: r.error })
    await voice.start(owner, onText)
  },

  cancel(): void {
    if (snap.phase === 'downloading') void window.agentShip.cancelVoice()
    set({ phase: 'off', owner: null, error: '' })
    refresh()
  }
}

export function useVoice(): VoiceSnapshot {
  return useSyncExternalStore(voice.subscribe, voice.get)
}

/** The words still settling into one box, while its mic is on. */
export function useDraft(owner: string): string {
  return useSyncExternalStore(voice.subscribe, () => (snap.owner === owner ? snap.draft : ''))
}
