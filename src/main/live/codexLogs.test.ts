import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parseCodexMind, readsIn } from '../../shared/live/codexMind'
import { findRollout, readCodexMind } from './codexLogs'

// Lines in the shapes a real Codex 0.172 session log has (seen on a real run), with plain paths.
const cwd = 'C:\\work\\bakery'
const at = (s: number): string => new Date(Date.UTC(2026, 10, 27, 9, 0, s)).toISOString()
const line = (s: number, payload: object, type = 'event_msg'): string => JSON.stringify({ timestamp: at(s), type, payload })
const item = (s: number, i: object): string => line(s, { type: 'item_completed', thread_id: 't-1', turn_id: 'turn-1', item: i })
const LOG = [
  line(0, { id: 't-1' }, 'session_meta'),
  line(1, { type: 'thread_settings_applied', thread_settings: { model: 'gpt-6-luna', cwd } }),
  item(2, { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: `You are working in the folder ${cwd}. Every file you read, create or change is inside it: use paths inside that folder.\n\nAdd a footer with the opening hours.` }] }),
  item(3, { type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'I will read the plan first.' }] }),
  item(4, { type: 'CommandExecution', id: 'c1', command: ['pwsh.exe', '-Command', 'Get-Content planning/PLAN.md'], parsed_cmd: [{ type: 'unknown', cmd: 'Get-Content planning/PLAN.md' }], status: 'completed', exit_code: 0, aggregated_output: '# Plan\n' }),
  item(5, { type: 'Reasoning', id: 'r1', summary_text: [], raw_content: [] }),
  item(6, { type: 'FileChange', id: 'f1', status: 'completed', changes: { [`${cwd}\\planning\\PLAN.md`]: { type: 'update', unified_diff: '@@ -4 +4,2 @@\n       Needs: none\n+- [ ] 2. **Opening hours footer.**\n+      Needs: 1\n' }, [`${cwd}\\planning\\OVERVIEW.md`]: { type: 'add', content: 'The footer shows the hours.\n' } } }),
  item(7, { type: 'CommandExecution', id: 'c2', command: ['pwsh.exe', '-Command', 'git status --short'], parsed_cmd: [{ type: 'unknown', cmd: 'git status --short' }], status: 'failed', exit_code: 128, aggregated_output: "warning: something\nfatal: detected dubious ownership in repository at 'C:/work/bakery'\nTo add an exception for this directory, call:\n" }),
  line(8, { type: 'token_count', info: { last_token_usage: { total_tokens: 23747 } } }),
  item(9, { type: 'AgentMessage', id: 'm2', content: [{ type: 'Text', text: '{"action":"added","id":"2"}' }] })
]

describe("Live's reading of a Codex session", () => {
  it('shows what it was asked (not the line Agent Ship adds), said, thought, ran and changed, in order', () => {
    const v = parseCodexMind(LOG, 'engine-1')
    expect(v).toMatchObject({ sessionId: 'engine-1', found: true, agent: 'codex', model: 'gpt-6-luna', contextTokens: 23747 })
    expect(v.steps.map((s) => [s.kind, s.tool ?? '', s.text])).toEqual([
      ['prompt', '', 'Add a footer with the opening hours.'],
      ['say', '', 'I will read the plan first.'],
      ['tool', 'Shell', 'Get-Content planning/PLAN.md'],
      ['thought', '', ''],
      ['tool', 'Edit', 'planning/PLAN.md'],
      ['tool', 'Write', 'planning/OVERVIEW.md'],
      ['tool', 'Shell', 'git status --short'],
      ['say', '', '{"action":"added","id":"2"}']
    ])
    expect(v.steps[4].diff).toEqual({ added: 2, removed: 0 })
    expect(v.steps[2].ok).toBe(true)
    // A failed command says why in git's own words, not its first line of output.
    expect(v.steps[6]).toMatchObject({ ok: false, error: "fatal: detected dubious ownership in repository at 'C:/work/bakery'" })
    expect(v.files).toEqual([
      { path: 'planning/PLAN.md', reads: 1, edits: 1 },
      { path: 'planning/OVERVIEW.md', reads: 0, edits: 1 }
    ])
    expect(v.updatedAt).toBe(Date.parse(at(9)))
  })

  it('knows the files a shell command reads', () => {
    expect(readsIn("Get-Content -LiteralPath 'src/app.ts'; cat README.md | head -5")).toEqual(['src/app.ts', 'README.md'])
    expect(readsIn('npm test')).toEqual([])
  })
})

describe("finding a Codex session's log", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-codexlogs-'))
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

  it('finds it by its thread among the days, and reads only whole lines from the end of a long one', () => {
    const day = path.join(root, '2026', '11', '27')
    fs.mkdirSync(day, { recursive: true })
    fs.mkdirSync(path.join(root, '2026', '11', '26'), { recursive: true })
    fs.writeFileSync(path.join(day, 'rollout-2026-11-27T09-00-00-01a21c34-b7e5.jsonl'), LOG.join('\n') + '\n')
    expect(findRollout('01a21c34-b7e5', root)).toBe(path.join(day, 'rollout-2026-11-27T09-00-00-01a21c34-b7e5.jsonl'))
    expect(findRollout('not-a-thread-here', root)).toBeNull()
    expect(readCodexMind('engine-1', '01a21c34-b7e5', root).steps).toHaveLength(8)
    // Only the last part of the file: the cut line at its start is skipped, the rest still reads.
    const tail = readCodexMind('engine-1', '01a21c34-b7e5', root, 700)
    expect(tail.found).toBe(true)
    expect(tail.steps.length).toBeGreaterThan(0)
    expect(tail.steps.length).toBeLessThan(8)
    // A thread with no log yet: an empty view that still says it is Codex's.
    expect(readCodexMind('engine-2', 'missing-thread-1', root)).toMatchObject({ found: false, agent: 'codex' })
  })
})
