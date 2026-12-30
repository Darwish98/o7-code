import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { SPEECH_FILES, speechFor, speechUrl } from '../shared/speechModels'

/**
 * Talking instead of typing, on this computer. One small speech model for the person's language (about 35 MB),
 * downloaded once and only when they ask; their voice never leaves the machine. The renderer runs it in a worker
 * and reads the files through here.
 */
export type VoiceState = { state: 'ready' } | { state: 'missing'; mb: number } | { state: 'downloading'; done: number }

/** Folders of the models Agent Ship used before tinyasr. */
const OLD_MODELS = ['whisper-base', 'moonshine-tiny']

/** Where the models live. */
export const voiceDir = (userData: string): string => path.join(userData, 'voice')

const filesFor = (locale: string): string[] => {
  const p = speechFor(locale)
  return [p.vad, p.model]
}

/** Checked when it was downloaded, so its size is enough to know it is whole. */
const has = (dir: string, name: string): boolean => {
  try {
    return fs.statSync(path.join(dir, name)).size === SPEECH_FILES[name].bytes
  } catch {
    return false
  }
}

const size = (names: string[]): number => names.reduce((n, f) => n + SPEECH_FILES[f].bytes, 0)

/** Ready, or how many MB are still to download. */
export function voiceState(dir: string, locale: string): VoiceState {
  const missing = filesFor(locale).filter((f) => !has(dir, f))
  return missing.length ? { state: 'missing', mb: Math.max(1, Math.round(size(missing) / 1e6)) } : { state: 'ready' }
}

/** One model file, by a name from the list; anything else is refused. */
export function readVoiceFile(dir: string, name: string): Buffer | null {
  if (!Object.hasOwn(SPEECH_FILES, name)) return null
  try {
    return fs.readFileSync(path.join(dir, name))
  } catch {
    return null
  }
}

/** Downloads every file not already here, each to a part file renamed only once whole and checked. */
export async function downloadVoice(dir: string, locale: string, onProgress: (done: number) => void, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; error: string }> {
  const missing = filesFor(locale).filter((f) => !has(dir, f))
  const total = size(missing) || 1
  let done = 0
  let part = ''
  try {
    fs.mkdirSync(dir, { recursive: true })
    for (const name of missing) {
      const res = await fetch(speechUrl(name), { signal, redirect: 'follow' })
      if (!res.ok || !res.body) return { ok: false, error: `Could not download the speech model (${res.status}).` }
      const chunks: Uint8Array[] = []
      const sum = createHash('sha256')
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        chunks.push(chunk)
        sum.update(chunk)
        done += chunk.byteLength
        onProgress(Math.min(0.99, done / total))
      }
      if (sum.digest('hex') !== SPEECH_FILES[name].sha256) return { ok: false, error: 'The speech model did not arrive whole. Try again.' }
      part = path.join(dir, `${name}.part`)
      fs.writeFileSync(part, Buffer.concat(chunks))
      fs.renameSync(part, path.join(dir, name))
      part = ''
    }
    // The new model is here: the ones it replaces only take up space.
    for (const old of OLD_MODELS) fs.rmSync(path.join(dir, old), { recursive: true, force: true })
    onProgress(1)
    return { ok: true }
  } catch (e) {
    if (part) fs.rmSync(part, { force: true })
    return { ok: false, error: signal?.aborted ? 'Download stopped.' : `Could not download the speech model: ${e instanceof Error ? e.message : String(e)}` }
  }
}

/** Removes the models, to free the space. */
export function removeVoice(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true })
}
