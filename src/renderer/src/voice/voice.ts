import { useSyncExternalStore } from 'react'
import { heard, type HeardEvent } from '../../../shared/speech'
import { speechFor } from '../../../shared/speechModels'

/**
 * Talking instead of typing, for any text box: one microphone for the whole app, so Pip and every mic button see
 * the same state. Everything runs on this computer.
 *
 * Words show while the person talks: the speech model writes a draft of the sentence being said, hears it again in
 * full, and the words it is sure of settle into the box, with punctuation. One small model does both, in the
 * language this computer is set to.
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
/** Quiet this long, the person is waiting, not talking. */
const PAUSE_MS = 700

/** The model and language for this computer's language. */
const SPEECH = speechFor(navigator.language || 'en')

let snap: VoiceSnapshot = { phase: 'off', owner: null, progress: 0, level: 0, error: '', mb: 35, draft: '' }
const subs = new Set<() => void>()
const set = (p: Partial<VoiceSnapshot>): void => {
  snap = { ...snap, ...p }
  subs.forEach((f) => f())
}

/* ---------- the model, in its worker ---------- */

/** One stretch of listening, for one text box: from opening the mic to its last words. */
interface Talk {
  id: number
  owner: string
  /** Where the words go once settled. */
  say: (t: string) => void
  /** Words that may still change. */
  draft: string
}

/** Oldest first: a talk stays here after its mic closed, until its last words are written. */
let talks: Talk[] = []
let nextId = 1
let worker: Worker | null = null
let ready: Promise<void> | null = null

type FromWorker = { type: 'ready' } | { type: 'heard'; id: number; events: HeardEvent[] } | { type: 'done'; id: number } | { type: 'error'; id?: number; error: string }

/** The model stopped working: it starts afresh next time. */
function fail(error: string): void {
  worker?.terminate()
  worker = null
  ready = null
  talks = []
  closeMic()
  set({ phase: 'error', error, draft: '', level: 0 })
}

function onHeard(m: FromWorker): void {
  if (m.type === 'heard') {
    const t = talks.find((x) => x.id === m.id)
    if (!t) return
    const h = heard(m.events)
    if (h.draft !== null) t.draft = h.draft
    if (h.settled) t.say(h.settled)
    refresh()
  } else if (m.type === 'done') {
    talks = talks.filter((t) => t.id !== m.id)
    refresh()
  } else if (m.type === 'error' && m.id !== undefined) fail(m.error)
}

const file = async (name: string): Promise<ArrayBuffer> => {
  const b = await window.agentShip.voiceFile(name)
  if (!b) throw new Error('The speech model is missing.')
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

function loadModel(): Promise<void> {
  ready ??= (async () => {
    const [model, vad] = await Promise.all([file(SPEECH.model), file(SPEECH.vad)])
    const w = new Worker(new URL('./speech.worker.ts', import.meta.url), { type: 'module' })
    await new Promise<void>((ok, no) => {
      w.onerror = (e) => no(new Error(e.message || 'The speech model could not start.'))
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        if (e.data.type === 'ready') ok()
        else if (e.data.type === 'error') no(new Error(e.data.error))
      }
      w.postMessage({ type: 'load', model, vad }, [model, vad])
    }).catch((e: unknown) => {
      w.terminate()
      throw e
    })
    w.onerror = () => fail('Speech could not be written out.')
    w.onmessage = (e: MessageEvent<FromWorker>) => onHeard(e.data)
    worker = w
  })().catch((e: unknown) => {
    ready = null
    throw e
  })
  return ready
}

/** Shows the owner's unsettled words, and whether anything is still being written. */
function refresh(): void {
  const draft = talks
    .filter((t) => t.owner === snap.owner && t.draft)
    .map((t) => t.draft)
    .join(' ')
  const phase: VoicePhase = !mic ? (talks.length ? 'writing' : 'off') : mic.talking() ? 'hearing' : draft ? 'writing' : 'listening'
  const owner = phase === 'off' && snap.phase !== 'error' ? null : snap.owner
  if (['error', 'loading', 'need-model', 'downloading'].includes(snap.phase)) return draft !== snap.draft ? set({ draft }) : undefined
  if (draft !== snap.draft || phase !== snap.phase || owner !== snap.owner) set({ draft, phase, owner })
}

/* ---------- the microphone ---------- */

let mic: { stream: MediaStream; ctx: AudioContext; node: ScriptProcessorNode; id: number; talking: () => boolean } | null = null

async function openMic(owner: string, say: (t: string) => void): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  const ctx = new AudioContext({ sampleRate: RATE })
  const src = ctx.createMediaStreamSource(stream)
  const node = ctx.createScriptProcessor(FRAME, 1, 1)
  const id = nextId++
  talks.push({ id, owner, say, draft: '' })
  worker?.postMessage({ type: 'start', id, lang: SPEECH.lang })
  let floor = 0.01
  let quietMs = PAUSE_MS
  let level = 0
  const talking = (): boolean => quietMs < PAUSE_MS
  node.onaudioprocess = (e): void => {
    const pcm = new Float32Array(e.inputBuffer.getChannelData(0))
    let sum = 0
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i]
    const rms = Math.sqrt(sum / pcm.length)
    // The model finds the words by itself; this is only for what moves with the voice. The room's own hum is learned
    // while nobody talks: speech is well above it.
    if (!talking()) floor = floor * 0.95 + Math.min(rms, 0.05) * 0.05
    quietMs = rms > Math.max(0.012, floor * 2.6) ? 0 : quietMs + (FRAME / RATE) * 1000
    level = level * 0.6 + Math.min(1, rms * 9) * 0.4
    worker?.postMessage({ type: 'audio', id, pcm }, [pcm.buffer])
    if (Math.abs(level - snap.level) > 0.02) set({ level })
    refresh()
  }
  src.connect(node)
  // A script node only runs while connected to the output; it writes silence, so nothing is played back.
  node.connect(ctx.destination)
  mic = { stream, ctx, node, id, talking }
}

function closeMic(): void {
  if (!mic) return
  const m = mic
  mic = null
  m.node.onaudioprocess = null
  m.node.disconnect()
  m.stream.getTracks().forEach((t) => t.stop())
  void m.ctx.close()
  worker?.postMessage({ type: 'stop', id: m.id })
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
    const st = await window.agentShip.voiceStatus(navigator.language)
    if (st.state === 'missing') return set({ phase: 'need-model', mb: st.mb })
    if (st.state === 'downloading') return set({ phase: 'downloading' })
    try {
      set({ phase: 'loading' })
      await loadModel()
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
    const r = await window.agentShip.downloadVoice(navigator.language)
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
