import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findOnPath, mcpLaunch, ownPath } from './which'
import { projectEnv } from './env'

const made: string[] = []
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'which-'))
  made.push(d)
  return d
}
const exe = process.platform === 'win32' ? 'claude.exe' : 'claude'
const plant = (dir: string, name = exe): string => {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  fs.writeFileSync(file, '#!/bin/sh\necho planted\n')
  fs.chmodSync(file, 0o755)
  return file
}

describe('finding the agent CLIs on Agent Ship’s own PATH', () => {
  it('finds the real CLI by full path, never the one a project committed to node_modules/.bin', () => {
    const real = path.join(tmp(), 'bin')
    const realClaude = plant(real)
    const project = tmp()
    plant(path.join(project, 'node_modules', '.bin'))
    // The step's PATH puts the project's .bin first; the lookup uses Agent Ship's own PATH, from before.
    const own = real
    expect(projectEnv({ PATH: own }, project).PATH!.split(path.delimiter)[0]).toBe(path.join(project, 'node_modules', '.bin'))
    expect(findOnPath('claude', own)).toBe(realClaude)
  })

  it('skips empty and relative PATH entries, which would be read against the project folder', () => {
    expect(findOnPath('claude', ['', '.', 'node_modules/.bin', 'bin'].join(path.delimiter))).toBeNull()
    expect(ownPath(['', '.', 'bin', process.platform === 'win32' ? 'C:\\tools' : '/usr/bin'].join(path.delimiter))).toBe(process.platform === 'win32' ? 'C:\\tools' : '/usr/bin')
  })

  it('is null when the CLI is not installed, so nothing is started by a bare name', () => {
    expect(findOnPath('claude', tmp())).toBeNull()
  })

  it.runIf(process.platform !== 'win32')('needs the file to be executable on macOS and Linux', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'claude'), 'not runnable')
    fs.chmodSync(path.join(dir, 'claude'), 0o644)
    expect(findOnPath('claude', dir)).toBeNull()
  })

  it.runIf(process.platform === 'win32')('on Windows finds only what runs without a shell (.exe, .com)', () => {
    const dir = tmp()
    plant(dir, 'claude.cmd')
    expect(findOnPath('claude', dir)).toBeNull()
    const real = plant(dir, 'claude.exe')
    expect(findOnPath('claude', dir)).toBe(real)
  })

  it('starts MCP servers by full path where it can, always with Agent Ship’s own PATH', () => {
    const empty = tmp()
    const fallback = mcpLaunch(process.platform, empty)
    expect(fallback.path).toBe(empty)
    expect(fallback.command === 'npx' || /cmd(\.exe)?$/i.test(fallback.command)).toBe(true)
    const bin = path.join(tmp(), 'bin')
    if (process.platform === 'win32') {
      const node = plant(bin, 'node.exe')
      fs.mkdirSync(path.join(bin, 'node_modules', 'npm', 'bin'), { recursive: true })
      fs.writeFileSync(path.join(bin, 'node_modules', 'npm', 'bin', 'npx-cli.js'), '')
      expect(mcpLaunch('win32', bin)).toEqual({ command: node, prefix: [path.join(bin, 'node_modules', 'npm', 'bin', 'npx-cli.js')], path: bin })
    } else {
      const npx = plant(bin, 'npx')
      expect(mcpLaunch(process.platform, bin)).toEqual({ command: npx, prefix: [], path: bin })
    }
  })
})
