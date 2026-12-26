import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentAdapter, StepRequest, StepResult } from '../engine/adapter'
import { workOutRecipe } from './runAgent'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const fake = (structured: unknown, seen: StepRequest[]): AgentAdapter => ({
  run: async (req): Promise<StepResult> => {
    seen.push(req)
    return { ok: true, result: '', structured, costUsd: 0.04, tokens: 10, sessionId: req.sessionId, budgetExhausted: false, timedOut: false, cancelled: false }
  }
})

describe('working out how to start an app', () => {
  it('only reads the project, then saves the recipe where the person can change it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-workout-'))
    dirs.push(dir)
    const seen: StepRequest[] = []
    const r = await workOutRecipe({ adapter: fake({ name: 'Go server', command: 'go run ./cmd/web', env: { ADDR: '127.0.0.1:{port}' } }, seen), projectPath: dir, failure: 'exit 1: no main package', tried: { name: 'Go', command: 'go run .' }, signal: new AbortController().signal })
    expect(r).toMatchObject({ ok: true, recipe: { name: 'Go server', command: 'go run ./cmd/web' } })
    expect(seen[0].access).toBe('read')
    expect(seen[0].tools).toEqual(['Read', 'Glob', 'Grep'])
    // It is told what failed, so it does not hand back the same recipe.
    expect(seen[0].prompt).toContain('no main package')
    expect(seen[0].prompt).toContain('go run .')
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.agentship', 'run.json'), 'utf8'))).toEqual({ name: 'Go server', command: 'go run ./cmd/web', env: { ADDR: '127.0.0.1:{port}' } })
  })

  it('saves nothing when what it wrote cannot be used', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-workout-'))
    dirs.push(dir)
    const r = await workOutRecipe({ adapter: fake({ name: 'x', command: '' }, []), projectPath: dir, signal: new AbortController().signal })
    expect(r.ok).toBe(false)
    expect(fs.existsSync(path.join(dir, '.agentship', 'run.json'))).toBe(false)
  })
})
