import { describe, expect, it } from 'vitest'
import { deriveBoard } from '../board'
import { fromPattern, PATTERNS } from '../flows/patterns'
import { prDraft, readReceipt } from './receipt'
import { foldRun, type RunEvent } from '../flows/runs'

const NOW = Date.parse('2026-10-24T12:00:00Z')

function verifiedBranch(task: string): ReturnType<typeof deriveBoard>['byLane']['ready'][number] {
  const id = '00000000-0000-0000-0000-0000000000r1'
  const bp = fromPattern(PATTERNS[2])
  const ev: RunEvent[] = [
    { type: 'run.started', at: NOW - 60_000, runId: id, projectId: 'p', projectName: 'app', projectPath: '/r', flowSlug: 'plan-build-test-review', blueprint: bp, inputs: { task }, ceilingUsd: 5 },
    { type: 'node.started', at: NOW - 50_000, runId: id, nodeId: 'build', attempt: 1, cwd: '/w', branch: 'agentship/r1-build', sessionId: 's' },
    { type: 'node.finished', at: NOW - 40_000, runId: id, nodeId: 'build', attempt: 1, status: 'passed', costUsd: 0.92, tokens: 1, summary: 'built', branch: 'agentship/r1-build' },
    { type: 'node.started', at: NOW - 39_000, runId: id, nodeId: 'tests', attempt: 1, cwd: '/w' },
    { type: 'gate.result', at: NOW - 30_000, runId: id, nodeId: 'tests', attempt: 1, pass: true, by: 'command', detail: 'exit 0\n Test Files  3 passed (3)\n      Tests  24 passed (24)' },
    { type: 'run.finished', at: NOW - 20_000, runId: id, status: 'passed', reason: 'done', branch: 'agentship/r1-build' }
  ]
  const f = deriveBoard({
    now: NOW,
    runs: [foldRun(ev)!],
    sessions: [],
    branches: [{ projectId: 'p', branch: 'agentship/r1-build', ahead: 3, lastCommitAt: NOW - 25_000, subject: 'agentship: Builder' }],
    acknowledged: new Set()
  })
  return f.byLane.ready[0]
}

describe('a task’s receipt as a pull request', () => {
  it('is titled by what was asked and carries the cost, the proof and the change', () => {
    const d = prDraft(verifiedBranch('Add rate limiting to login\nwith tests'), { files: 7, added: 212, removed: 34 })
    expect(d.title).toBe('Add rate limiting to login')
    expect(d.body).toContain('## What was asked')
    expect(d.body).toContain('| Built by | Plan → build → test → review (Agent Ship playbook) |')
    expect(d.body).toMatch(/\| Cost \| \$0\.92 of a \$5\.00 limit \|/)
    expect(d.body).toMatch(/\| Proof \| ✅ Tests pass: .*24 passed/)
    expect(d.body).toContain('| Change | 3 commits, 7 files, +212 −34 |')
    expect(d.body).toContain('`agentship/r1-build`')
  })

  it('a branch nobody verified says CI is its first check, not that it passed', () => {
    const item = verifiedBranch('x')
    const d = prDraft({ ...item, run: undefined, verification: { state: 'unverified' }, authors: ['nova'] })
    expect(d.body).toContain('Not verified by a gate')
    expect(d.body).toContain('| Built by | nova |')
    expect(d.body).not.toContain('Cost')
  })
})

describe('a receipt read back for the Ship window', () => {
  it('gives what was asked and each row, without the table syntax', () => {
    const body = ['## What was asked', '', 'Rate-limit the login route', '', '## Receipt', '', '| | |', '|---|---|', '| Built by | QA suite |', '| Proof | a \\| b |', '', '<sub>Opened by Agent Ship</sub>'].join('\n')
    expect(readReceipt(body)).toEqual({ asked: 'Rate-limit the login route', rows: [['Built by', 'QA suite'], ['Proof', 'a | b']] })
  })

  it('finds nothing in text that is not a receipt', () => {
    expect(readReceipt('Just a description.')).toEqual({ asked: '', rows: [] })
  })
})
