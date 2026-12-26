import fs from 'node:fs'
import path from 'node:path'

/**
 * Talking instead of typing, on this computer. Two small speech models, downloaded once from Hugging Face and only
 * when the person asks; their voice never leaves the machine. The renderer runs them in workers and reads the
 * files through here.
 *
 * - Whisper base (about 80 MB) writes the final words, with punctuation, in the person's language.
 * - Moonshine tiny (about 32 MB) is made for live captions: it shows the words while the person is still talking.
 *   It knows English only, so it is fetched only for people who talk English.
 */
const FILES = ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'] as const

export const VOICE_MODELS = {
  'whisper-base': { repo: 'onnx-community/whisper-base', bytes: 80_300_000 },
  'moonshine-tiny': { repo: 'onnx-community/moonshine-tiny-ONNX', bytes: 32_200_000 }
} as const
export type VoiceModel = keyof typeof VOICE_MODELS

export type VoiceState = { state: 'ready' } | { state: 'missing'; mb: number } | { state: 'downloading'; done: number }

/** Where the models live: one folder each. */
export const voiceDir = (userData: string): string => path.join(userData, 'voice')

/** The models this person needs: the live one only for English. */
export const voiceModels = (live: boolean): VoiceModel[] => (live ? ['whisper-base', 'moonshine-tiny'] : ['whisper-base'])

const has = (file: string): boolean => {
  try {
    return fs.statSync(file).size > 0
  } catch {
    return false
  }
}

const modelReady = (dir: string, model: VoiceModel): boolean => FILES.every((f) => has(path.join(dir, model, f)))

/** Ready, or how many MB are still to download. */
export function voiceState(dir: string, live: boolean): VoiceState {
  const missing = voiceModels(live).filter((m) => !modelReady(dir, m))
  return missing.length ? { state: 'missing', mb: Math.round(missing.reduce((n, m) => n + VOICE_MODELS[m].bytes, 0) / 1e6) } : { state: 'ready' }
}

/** One model file, named "<model>/<file>" from the list; anything else is refused. */
export function readVoiceFile(dir: string, name: string): Buffer | null {
  const at = name.indexOf('/')
  const model = name.slice(0, at)
  const file = name.slice(at + 1)
  if (!Object.hasOwn(VOICE_MODELS, model) || !(FILES as readonly string[]).includes(file)) return null
  try {
    return fs.readFileSync(path.join(dir, model, file))
  } catch {
    return null
  }
}

/** Downloads every file not already here, each to a part file renamed only once whole. */
export async function downloadVoice(dir: string, live: boolean, onProgress: (done: number) => void, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; error: string }> {
  const models = voiceModels(live).filter((m) => !modelReady(dir, m))
  const total = models.reduce((n, m) => n + VOICE_MODELS[m].bytes, 0) || 1
  let done = 0
  try {
    for (const model of models) {
      for (const name of FILES) {
        const to = path.join(dir, model, name)
        if (has(to)) {
          done += fs.statSync(to).size
          onProgress(Math.min(0.99, done / total))
          continue
        }
        fs.mkdirSync(path.dirname(to), { recursive: true })
        const res = await fetch(`https://huggingface.co/${VOICE_MODELS[model].repo}/resolve/main/${name}`, { signal, redirect: 'follow' })
        if (!res.ok || !res.body) return { ok: false, error: `Could not download the speech model (${res.status}).` }
        const part = `${to}.part`
        const out = fs.createWriteStream(part)
        const reader = res.body.getReader()
        for (;;) {
          const { done: end, value } = await reader.read()
          if (end) break
          if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
          done += value.byteLength
          onProgress(Math.min(0.99, done / total))
        }
        await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())))
        fs.renameSync(part, to)
      }
    }
    onProgress(1)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: signal?.aborted ? 'Download stopped.' : `Could not download the speech model: ${e instanceof Error ? e.message : String(e)}` }
  }
}

/** Removes the models, to free the space. */
export function removeVoice(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true })
}
