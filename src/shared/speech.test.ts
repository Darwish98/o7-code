import { describe, expect, it } from 'vitest'
import { gap, heard } from './speech'
import { SPEECH_FILES, speechFor } from './speechModels'

const w = (text: string): { text: string }[] => text.split(' ').map((t) => ({ text: t }))

describe('what the speech model reports', () => {
  it('tells final words from those that may still change', () => {
    expect(heard([{ type: 'commit', words: w('Make the button') }, { type: 'partial', open: w('blue and'), tail: w('big') }])).toEqual({ settled: 'Make the button', draft: 'blue and big' })
  })

  it('has no news of the draft when none came', () => {
    expect(heard([{ type: 'eou' }])).toEqual({ settled: '', draft: null })
    expect(heard([{ type: 'partial', open: [], tail: [] }]).draft).toBe('')
  })

  it('drops the dots put on an unfinished thought', () => {
    expect(heard([{ type: 'commit', words: w('add a page...') }]).settled).toBe('add a page')
    expect(heard([{ type: 'commit', words: w('Done.') }]).settled).toBe('Done.')
  })

  it('joins words where the script has no spaces', () => {
    expect(heard([{ type: 'commit', words: [{ text: '你' }, { text: '好', join: true }] }]).settled).toBe('你好')
    expect(gap('你好', '吗')).toBe('')
    expect(gap('Hello', 'there')).toBe(' ')
    expect(gap('Hello ', 'there')).toBe('')
    expect(gap('', 'Hello')).toBe('')
  })
})

describe('the model for a language', () => {
  it('follows the language of the computer', () => {
    expect(speechFor('en-US')).toMatchObject({ model: 'en-ru-uk.tzf.gz', lang: 'en' })
    expect(speechFor('ar-EG')).toMatchObject({ model: 'ar.tzf.gz', lang: 'ar-EG' })
    expect(speechFor('ar-LB').lang).toBe('ar-Levantine')
    expect(speechFor('ar').lang).toBe('ar')
    expect(speechFor('zh-TW').lang).toBe('zh-Hant')
    expect(speechFor('zh-CN').lang).toBe('zh-Hans')
    expect(speechFor('nb-NO')).toMatchObject({ model: 'nl-sv-no-da-is-af.tzf.gz', lang: 'no-Bokmål' })
  })

  it('uses English for a language no model knows', () => {
    expect(speechFor('sw-KE')).toMatchObject({ model: 'en-ru-uk.tzf.gz', lang: 'en' })
  })

  it('only picks files that can be downloaded', () => {
    for (const l of ['en', 'es', 'de', 'ar', 'ja', 'ckb', 'nn', 'uz', 'xx']) {
      const p = speechFor(l)
      expect(SPEECH_FILES[p.model]?.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(SPEECH_FILES[p.vad]).toBeTruthy()
    }
  })
})
