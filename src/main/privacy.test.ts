import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PRIVACY } from '../shared/privacy'
import { loadPrivacy, privacy, savePrivacy } from './privacy'

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-'))
  file = path.join(dir, 'privacy.json')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('saved privacy choices', () => {
  it('no file yet: everything on, as first installed', () => {
    expect(loadPrivacy(file)).toEqual(DEFAULT_PRIVACY)
  })

  it('a change is in force at once and still there after a restart', () => {
    loadPrivacy(file)
    savePrivacy(file, { docsLookups: false })
    expect(privacy().docsLookups).toBe(false)
    expect(loadPrivacy(file)).toEqual({ ...DEFAULT_PRIVACY, docsLookups: false })
  })

  it('only true or false for the known switches is saved', () => {
    loadPrivacy(file)
    savePrivacy(file, { updateChecks: 'off', liveHook: false, sneaky: true })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...DEFAULT_PRIVACY, liveHook: false })
    expect(savePrivacy(file, null)).toEqual({ ...DEFAULT_PRIVACY, liveHook: false })
  })

  it('a broken file means the defaults, not a crash', () => {
    fs.writeFileSync(file, '{ not json')
    expect(loadPrivacy(file)).toEqual(DEFAULT_PRIVACY)
  })
})
