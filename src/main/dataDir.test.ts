import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_NAME, oldDataDir } from './dataDir'

const data = path.join('home', 'data')
const having = (...files: [string, string][]) => (p: string): boolean => files.some(([dir, f]) => p === path.join(data, dir, f))

describe('the data folder after the rename', () => {
  it('goes on with the Agent Ship folder of someone who used it', () => {
    expect(oldDataDir(data, having(['Agent Ship', 'shipyard.json']))).toBe(path.join(data, 'Agent Ship'))
    expect(oldDataDir(data, having(['Agent Ship', 'runs']))).toBe(path.join(data, 'Agent Ship'))
  })
  it('uses its own folder for someone new, or whose old folder holds nothing of theirs', () => {
    expect(oldDataDir(data, having())).toBeNull()
    expect(oldDataDir(data, having(['Agent Ship', 'Cache']))).toBeNull()
  })
  it('stays in its own folder once that one is in use', () => {
    expect(oldDataDir(data, having(['Agent Ship', 'shipyard.json'], [APP_NAME, 'shipyard.json']))).toBeNull()
  })
})
