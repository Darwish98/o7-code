/// <reference lib="webworker" />
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'

/**
 * Speech to text, on this computer. One worker per model, named when it is made:
 * - "whisper-base" writes the final words, with punctuation, in the person's language;
 * - "moonshine-tiny" is quick enough to show the words while the person is still talking (English).
 * The runtime is bundled with Agent Ship and the model files come from the app (downloaded once, when the person
 * asked), never from a CDN or the network.
 *
 * In:  { type: 'load' } | { type: 'hear', id, audio: Float32Array (16 kHz mono) }
 * Out: { type: 'ready' } | { type: 'heard', id, text } | { type: 'error', id?, error }
 *      { type: 'file', id, name } asks the page for a model file; it answers { type: 'file', id, data }.
 */
const MODEL = self.name === 'moonshine-tiny' ? 'moonshine-tiny' : 'whisper-base'
const LIVE = MODEL === 'moonshine-tiny'
const PREFIX = '/voice-model/'

env.allowRemoteModels = false
env.allowLocalModels = true
env.localModelPath = PREFIX
env.useBrowserCache = false
env.useWasmCache = false
const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown; numThreads?: number; proxy?: boolean } }
if (onnx.wasm) {
  onnx.wasm.wasmPaths = { mjs: new URL(ortMjs, self.location.href).href, wasm: new URL(ortWasm, self.location.href).href }
  onnx.wasm.numThreads = 1
}

const waiting = new Map<number, (data: ArrayBuffer | null) => void>()
let next = 1
const askFile = (name: string): Promise<ArrayBuffer | null> =>
  new Promise((resolve) => {
    const id = next++
    waiting.set(id, resolve)
    self.postMessage({ type: 'file', id, name })
  })

const realFetch = self.fetch.bind(self)
env.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const at = url.indexOf(PREFIX)
  if (at < 0) return realFetch(input, init)
  // "<model>/<file>"
  const data = await askFile(url.slice(at + PREFIX.length))
  if (!data) return new Response(null, { status: 404 })
  return new Response(data, { headers: { 'content-length': String(data.byteLength) } })
}) as typeof fetch

let asr: Promise<AutomaticSpeechRecognitionPipeline> | null = null
const load = (): Promise<AutomaticSpeechRecognitionPipeline> => {
  asr ??= pipeline('automatic-speech-recognition', MODEL, { dtype: 'q8', device: 'wasm' }) as Promise<AutomaticSpeechRecognitionPipeline>
  return asr
}

/** The person's system language ("en", "ar", "de"…): Whisper otherwise assumes English. */
const LANG = (self.navigator.language || 'en').slice(0, 2).toLowerCase()

/** What the models write for silence and noise: not words the person said. */
const NOISE = /^\s*[[(]?\s*(blank[_ ]audio|silence|music|noise|inaudible|applause|laughter|no speech)\s*[\])]?\s*\.?\s*$/i

const options = (audio: Float32Array): object =>
  LIVE
    ? // Room for about seven words a second; the default gives none under a second.
      { max_new_tokens: Math.max(10, Math.ceil((audio.length / 16_000) * 7)) }
    : { task: 'transcribe', language: LANG, chunk_length_s: 30, return_timestamps: false }

self.onmessage = async (e: MessageEvent): Promise<void> => {
  const m = e.data as { type: string; id?: number; audio?: Float32Array; data?: ArrayBuffer | null; name?: string }
  if (m.type === 'file' && m.id !== undefined) {
    waiting.get(m.id)?.(m.data ?? null)
    waiting.delete(m.id)
    return
  }
  try {
    if (m.type === 'load') {
      await load()
      self.postMessage({ type: 'ready' })
      return
    }
    if (m.type === 'hear' && m.audio) {
      const out = await (await load())(m.audio, options(m.audio) as never)
      const text = (Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text).replace(/\s+/g, ' ').trim()
      self.postMessage({ type: 'heard', id: m.id, text: NOISE.test(text) ? '' : text })
    }
  } catch (err) {
    asr = null
    self.postMessage({ type: 'error', id: m.id, error: err instanceof Error ? err.message : String(err) })
  }
}
