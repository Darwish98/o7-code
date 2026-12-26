import { describe, expect, it } from 'vitest'
import { describeActivity, readStreamLine } from './adapter'
import { blockedUntil, freshWindow, RESET_MARGIN_MS, usageFromEvent } from '../../shared/models/usageLimit'

// A real line from `claude -p --output-format stream-json --verbose`, 7 Nov 2026.
const RATE = JSON.stringify({
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed',
    resetsAt: 1794059400,
    rateLimitType: 'five_hour',
    unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1794059400, status: 'allowed' }, seven_day: { utilization: 0.33, resetsAt: 1794355200, status: 'allowed' } }
  }
})

describe("reading the CLI's stream", () => {
  it('reads the live 5-hour and weekly usage', () => {
    const { usage } = readStreamLine(RATE)
    expect(usage?.fiveHour).toEqual({ used: 0.1, resetsAt: 1794059400_000, status: 'allowed' })
    expect(usage?.sevenDay?.used).toBe(0.33)
  })

  it('keeps the final result, with what the json output had', () => {
    const r = readStreamLine(JSON.stringify({ type: 'result', is_error: false, result: 'done', session_id: 's', total_cost_usd: 0.2, structured_output: { ok: true } }))
    expect(r.result).toMatchObject({ result: 'done', session_id: 's', structured_output: { ok: true } })
  })

  it('says what the agent is doing, in a few plain words', () => {
    const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking' }, { type: 'tool_use', name: 'WebSearch', input: { query: 'cozy weather toys' } }, { type: 'text', text: 'hi' }] } })
    expect(readStreamLine(line).said).toEqual(['Thinking it over', 'Searching the web for “cozy weather toys”'])
    expect(describeActivity({ type: 'tool_use', name: 'Read', input: { file_path: 'C:\\repo\\planning\\OVERVIEW.md' } })).toBe('Reading OVERVIEW.md')
    expect(describeActivity({ type: 'tool_use', name: 'WebFetch', input: { url: 'https://threejs.org/docs' } })).toBe('Reading threejs.org')
    expect(describeActivity({ type: 'tool_use', name: 'mcp__playwright__browser_navigate', input: {} })).toBe('Trying it in the browser')
    expect(describeActivity({ type: 'tool_use', name: 'Bash', input: { command: 'npm test\nmore' } })).toBe('Running npm test')
  })

  it('ignores what it cannot read', () => {
    expect(readStreamLine('not json')).toEqual({ said: [] })
    expect(readStreamLine(JSON.stringify({ type: 'system', subtype: 'init' }))).toEqual({ said: [] })
  })
})

describe('the plan usage it reports', () => {
  it('starts a window over once its reset has passed', () => {
    const w = { used: 0.9, resetsAt: 1000, status: 'rejected' }
    expect(freshWindow(w, 2000)).toEqual({ used: 0, resetsAt: 1000, status: 'allowed' })
    expect(freshWindow(w, 500)).toBe(w)
  })

  it('knows exactly when a used-up window frees the account', () => {
    const u = usageFromEvent(JSON.parse(RATE.replace('"utilization":0.1,"resetsAt":1794059400,"status":"allowed"', '"utilization":1,"resetsAt":1794059400,"status":"rejected"')))!
    expect(blockedUntil(u)).toBe(1794059400_000 + RESET_MARGIN_MS)
    expect(blockedUntil(usageFromEvent(JSON.parse(RATE))!)).toBeNull()
  })
})
