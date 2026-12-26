// Opt-in: talks to the REAL `claude` CLI and spends real money (one turn, $0.30 at most).
//   AGENT_SHIP_LIVE=1 npx vitest run src/main/interview.preview.live.test.ts
// What the scripted interview cannot prove: that the real interviewer sends pictures
// for a visual choice, in a shape the app accepts.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ClaudeCodeAdapter } from '../engine/adapter'
import { InterviewManager } from './interview'

const live = Boolean(process.env.AGENT_SHIP_LIVE)
let root = ''

beforeAll(() => {
  if (!live) return
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'interview-preview-'))
  const git = (...a: string[]): string => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@t')
  git('commit', '-q', '--allow-empty', '-m', 'init')
})
afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe.skipIf(!live)('visual options against the real CLI', () => {
  it('offers pictures when the question is about how something looks', async () => {
    const m = new InterviewManager(new ClaudeCodeAdapter(), { capUsd: 0.4, turnCapUsd: 0.3, maxTurns: 2 })
    const s = await m.start({
      projectId: 'p',
      projectPath: root,
      projectName: 'habits',
      idea: 'A small web app to track daily habits. Everything else is settled: it is for me alone, stored locally, in plain TypeScript. The one thing I have not decided is how the main screen should be laid out, so ask me that first.'
    })
    const options = s.messages.at(-1)?.options ?? []
    console.log(JSON.stringify({ spent: s.spentUsd, message: s.messages.at(-1)?.text, options }, null, 1))
    expect(s.error).toBeUndefined()
    expect(options.length).toBeGreaterThanOrEqual(2)
    expect(options.every((o) => o.preview)).toBe(true)
  }, 280_000)
})
