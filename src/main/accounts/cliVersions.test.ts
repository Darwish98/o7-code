import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { latestVersion, SeenModelsFile } from './cliVersions'

const answers = (body: unknown, ok = true) => vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response)

it('asks once, keeps the answer, and says nothing when it cannot ask', async () => {
  const good = answers({ latest: '0.180.0' })
  expect(await latestVersion('openai', good, 1_000)).toBe('0.180.0')
  expect(await latestVersion('openai', good, 2_000)).toBe('0.180.0')
  expect(good).toHaveBeenCalledTimes(1)
  // A day later it asks again; a failure is no version, not an old one.
  expect(await latestVersion('openai', answers({}, false), 90_000_000)).toBeUndefined()
  expect(await latestVersion('google', good, 1_000)).toBeUndefined()
})

it('remembers the model each tier answered with', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-seen-'))
  const file = path.join(dir, 'seen.json')
  try {
    const seen = new SeenModelsFile(() => file)
    seen.note('claude-opus-5-5', '2.1.310')
    seen.note('<synthetic>', '2.1.310')
    seen.note('claude-opus-5-6', '2.1.358')
    expect(new SeenModelsFile(() => file).get()).toEqual({ opus: { id: 'claude-opus-5-6', version: '2.1.358' } })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
