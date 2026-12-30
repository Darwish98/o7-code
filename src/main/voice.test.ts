import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SPEECH_FILES, speechFor } from '../shared/speechModels'
import { downloadVoice, readVoiceFile, voiceState } from './voice'

const { model, vad } = speechFor('en-US')
const real = { ...SPEECH_FILES }
const body: Record<string, Buffer> = { [model]: Buffer.from('the model'), [vad]: Buffer.from('the pauses') }

let dir = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'))
  for (const [name, b] of Object.entries(body)) SPEECH_FILES[name] = { bytes: b.length, sha256: createHash('sha256').update(b).digest('hex') }
})
afterEach(() => {
  Object.assign(SPEECH_FILES, real)
  vi.unstubAllGlobals()
  fs.rmSync(dir, { recursive: true, force: true })
})

const serve = (answer: (name: string) => Response): void => {
  vi.stubGlobal('fetch', async (url: string) => answer(url.split('/').at(-1)!))
}
const good = (name: string): Response => new Response(new Uint8Array(body[name]))

describe('voice models', () => {
  it('asks only for what is missing, for the language', () => {
    Object.assign(SPEECH_FILES, real)
    expect(voiceState(dir, 'en-US')).toEqual({ state: 'missing', mb: 35 })
    expect(voiceState(dir, 'ar-EG')).toEqual({ state: 'missing', mb: 33 })
  })

  it('downloads, checks, and clears away the models it replaces', async () => {
    fs.mkdirSync(path.join(dir, 'whisper-base'))
    fs.writeFileSync(path.join(dir, 'whisper-base', 'config.json'), 'x')
    serve(good)
    const seen: number[] = []
    expect(await downloadVoice(dir, 'en-US', (d) => seen.push(d))).toEqual({ ok: true })
    expect(voiceState(dir, 'en-US')).toEqual({ state: 'ready' })
    expect(seen.at(-1)).toBe(1)
    expect(fs.readdirSync(dir).sort()).toEqual([model, vad].sort())
  })

  it('keeps nothing that is not what was expected, and keeps the old models then', async () => {
    fs.mkdirSync(path.join(dir, 'whisper-base'))
    serve((name) => (name === model ? new Response('something else') : good(name)))
    expect((await downloadVoice(dir, 'en-US', () => undefined)).ok).toBe(false)
    expect(fs.existsSync(path.join(dir, model))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'whisper-base'))).toBe(true)
    expect(voiceState(dir, 'en-US').state).toBe('missing')
  })

  it('says so when the download is refused', async () => {
    serve(() => new Response(null, { status: 503 }))
    expect(await downloadVoice(dir, 'en-US', () => undefined)).toEqual({ ok: false, error: 'Could not download the speech model (503).' })
  })

  it('reads only files from the list', () => {
    fs.writeFileSync(path.join(dir, model), body[model])
    fs.writeFileSync(path.join(dir, 'other.txt'), 'x')
    expect(readVoiceFile(dir, model)?.toString()).toBe('the model')
    expect(readVoiceFile(dir, 'other.txt')).toBeNull()
    expect(readVoiceFile(dir, `../${path.basename(dir)}/${model}`)).toBeNull()
    expect(readVoiceFile(dir, 'toString')).toBeNull()
  })
})
