import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readVoiceFile, voiceModels, voiceState } from './voice'

const FILES = ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx']

let dir = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const install = (model: string): void => {
  for (const f of FILES) {
    fs.mkdirSync(path.dirname(path.join(dir, model, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, model, f), 'x')
  }
}

describe('voice models', () => {
  it('needs the live model only for English', () => {
    expect(voiceModels(true)).toEqual(['whisper-base', 'moonshine-tiny'])
    expect(voiceModels(false)).toEqual(['whisper-base'])
  })

  it('asks only for what is missing', () => {
    expect(voiceState(dir, true)).toEqual({ state: 'missing', mb: 113 })
    install('whisper-base')
    expect(voiceState(dir, false)).toEqual({ state: 'ready' })
    expect(voiceState(dir, true)).toEqual({ state: 'missing', mb: 32 })
    install('moonshine-tiny')
    expect(voiceState(dir, true)).toEqual({ state: 'ready' })
  })

  it('reads only listed files of known models', () => {
    install('whisper-base')
    expect(readVoiceFile(dir, 'whisper-base/config.json')?.toString()).toBe('x')
    expect(readVoiceFile(dir, 'whisper-base/../../secret.json')).toBeNull()
    expect(readVoiceFile(dir, 'toString/config.json')).toBeNull()
    expect(readVoiceFile(dir, 'whisper-base/onnx/other.onnx')).toBeNull()
    expect(readVoiceFile(dir, 'config.json')).toBeNull()
  })
})
