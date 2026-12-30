/// <reference lib="webworker" />
import type { HeardEvent } from '../../../shared/speech'
import wasmUrl from './tinyasr/tinyasr.wasm?url'

/**
 * Speech to text, on this computer, with tinyasr (see ./tinyasr). One small model hears the person as they talk: it
 * finds the speech, shows words at once, and hears each sentence again in full before its words are final.
 *
 * In:  { type: 'load', model, vad }  gzipped files, downloaded once when the person asked
 *      { type: 'start', id, lang } | { type: 'audio', id, pcm: Float32Array (16 kHz mono) } | { type: 'stop', id }
 * Out: { type: 'ready' } | { type: 'heard', id, events } | { type: 'done', id } | { type: 'error', id?, error }
 */
interface TinyAsr {
  memory: WebAssembly.Memory
  tinyasr_alloc(n: number): number
  tinyasr_dealloc(p: number, n: number): void
  tinyasr_clock(): number
  tinyasr_load(asr: number, asrLen: number, vad: number, vadLen: number, err: number, errLen: number): number
  tinyasr_session_new(models: number, lang: number, clock: number, beam: number, lowCpu: number, err: number, errLen: number): number
  tinyasr_session_push(s: number, pcm: number, n: number): number
  tinyasr_session_finish(s: number): number
  tinyasr_session_free(s: number): void
}

const ERR = 512
let x: TinyAsr
let models = 0
let session = 0
let current = 0

/** Copies bytes in for the length of one call. Memory may move when it grows, so it is looked up each time. */
function lend<T>(bytes: Uint8Array, use: (p: number) => T): T {
  const p = x.tinyasr_alloc(bytes.length)
  new Uint8Array(x.memory.buffer).set(bytes, p)
  try {
    return use(p)
  } finally {
    x.tinyasr_dealloc(p, bytes.length)
  }
}

function read(p: number): string {
  if (!p) return ''
  const mem = new Uint8Array(x.memory.buffer)
  return new TextDecoder().decode(mem.slice(p, mem.indexOf(0, p)))
}

/** Something tinyasr makes, or its reason why not. */
const make = (call: (err: number) => number): number =>
  lend(new Uint8Array(ERR), (err) => {
    const made = call(err)
    if (!made) throw new Error(read(err) || 'The speech model could not start.')
    return made
  })

const unzip = async (data: ArrayBuffer): Promise<Uint8Array> => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())

const events = (p: number): HeardEvent[] => JSON.parse(read(p) || '[]') as HeardEvent[]

async function load(model: ArrayBuffer, vad: ArrayBuffer): Promise<void> {
  const [bytes, a, v] = await Promise.all([fetch(wasmUrl).then((r) => r.arrayBuffer()), unzip(model), unzip(vad)])
  x = (await WebAssembly.instantiate(bytes, { env: { now: () => performance.now() / 1000 } })).instance.exports as unknown as TinyAsr
  models = lend(a, (pa) => lend(v, (pv) => make((err) => x.tinyasr_load(pa, a.length, pv, v.length, err, ERR))))
}

function end(): void {
  if (!session) return
  const s = session
  session = 0
  try {
    self.postMessage({ type: 'heard', id: current, events: events(x.tinyasr_session_finish(s)) })
  } finally {
    x.tinyasr_session_free(s)
  }
}

type In = { type: 'load'; model: ArrayBuffer; vad: ArrayBuffer } | { type: 'start'; id: number; lang: string } | { type: 'audio'; id: number; pcm: Float32Array } | { type: 'stop'; id: number }

self.onmessage = async (e: MessageEvent<In>): Promise<void> => {
  const m = e.data
  try {
    if (m.type === 'load') {
      await load(m.model, m.vad)
      self.postMessage({ type: 'ready' })
    } else if (m.type === 'start') {
      end()
      current = m.id
      // Its usual care for final words, its light mode while the person talks: about half of one core.
      session = lend(new TextEncoder().encode(`${m.lang}\0`), (lang) => make((err) => x.tinyasr_session_new(models, lang, x.tinyasr_clock(), 0, 1, err, ERR)))
    } else if (m.type === 'audio' && session && m.id === current) {
      const heard = lend(new Uint8Array(m.pcm.buffer, m.pcm.byteOffset, m.pcm.byteLength), (p) => events(x.tinyasr_session_push(session, p, m.pcm.length)))
      if (heard.length) self.postMessage({ type: 'heard', id: m.id, events: heard })
    } else if (m.type === 'stop') {
      if (m.id === current) end()
      self.postMessage({ type: 'done', id: m.id })
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.type === 'load' ? undefined : m.id, error: err instanceof Error ? err.message : String(err) })
  }
}
