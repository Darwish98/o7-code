import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionControl, type HookEvent } from './control'

const pre = (tool = 'Bash', target = 'npm test'): HookEvent => ({ sessionId: 's1', hookEvent: 'PreToolUse', toolName: tool, toolTarget: target })
const post: HookEvent = { sessionId: 's1', hookEvent: 'PostToolUse', toolName: 'Bash' }

afterEach(() => vi.useRealTimers())

describe('steering a live session through its hook', () => {
  it('says nothing for a session nobody is steering', () => {
    const c = new SessionControl()
    expect(c.respond(pre())).toBeNull()
    expect(c.snapshot()).toEqual([])
  })

  it('a note reaches the agent with its next step, once, framed as coming from its supervisor', () => {
    const c = new SessionControl()
    c.act('s1', { kind: 'note', text: 'Use pnpm, not npm' })
    c.act('s1', { kind: 'note', text: 'and keep the API stable' })
    expect(c.snapshot()[0].queued).toHaveLength(2)
    const out = c.respond(post) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } }
    expect(out.hookSpecificOutput.hookEventName).toBe('PostToolUse')
    expect(out.hookSpecificOutput.additionalContext).toMatch(/supervising you in Agent Ship/)
    expect(out.hookSpecificOutput.additionalContext).toMatch(/- Use pnpm, not npm\n- and keep the API stable/)
    expect(c.respond(post)).toBeNull() // delivered once
    expect(c.snapshot()).toEqual([]) // and forgotten
  })

  it('a note that arrives as the agent is about to stop makes it carry on with it', () => {
    const c = new SessionControl()
    c.act('s1', { kind: 'note', text: 'One more thing: update the README' })
    expect(c.respond({ sessionId: 's1', hookEvent: 'Stop', toolName: '' })).toMatchObject({ decision: 'block', reason: expect.stringContaining('update the README') })
  })

  it('news about other agents comes after a tool call, never as a person speaking or a reason to keep working', () => {
    const c = new SessionControl()
    c.tell('s1', 'task 4 has landed.')
    expect(c.snapshot()).toEqual([])
    expect(c.respond({ sessionId: 's1', hookEvent: 'Stop', toolName: '' })).toBeNull()
    expect(c.respond({ ...post, agentId: 'helper' })).toBeNull()
    const out = c.respond(post) as { hookSpecificOutput: { additionalContext: string } }
    expect(out.hookSpecificOutput.additionalContext).toMatch(/not a new task:\n- task 4 has landed\./)
    expect(out.hookSpecificOutput.additionalContext).not.toMatch(/supervising/)
    expect(c.respond(post)).toBeNull()
  })

  it('an empty note is refused, and notes go to the right session only', () => {
    const c = new SessionControl()
    expect(c.act('s1', { kind: 'note', text: '   ' })).toBe(false)
    c.act('s2', { kind: 'note', text: 'for s2' })
    expect(c.respond(post)).toBeNull()
  })

  it('pause holds the next tool call until the person decides; allow lets that one through and stays paused', async () => {
    const c = new SessionControl()
    c.act('s1', { kind: 'pause' })
    expect(c.respond(post)).toBeNull() // only a PreToolUse can be held
    const held = c.respond(pre('Edit', '/repo/a.ts'))
    expect(held).toBeInstanceOf(Promise)
    expect(c.snapshot()[0]).toMatchObject({ paused: true, pending: [{ tool: 'Edit', target: '/repo/a.ts' }] })
    expect(c.act('s1', { kind: 'allow' })).toBe(true)
    expect(await held).toBeNull() // no objection: the call runs
    expect(c.snapshot()[0]).toMatchObject({ paused: true, pending: [] })
    expect(c.respond(pre())).toBeInstanceOf(Promise) // and the next one is held again
  })

  it('resume releases every held call and delivers a note with it', async () => {
    const c = new SessionControl()
    c.act('s1', { kind: 'pause' })
    const a = c.respond(pre()) as Promise<unknown>
    const b = c.respond(pre('Read', '/x')) as Promise<unknown>
    c.act('s1', { kind: 'resume', note: 'Go ahead, but skip the e2e tests' })
    expect(await a).toMatchObject({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: expect.stringContaining('skip the e2e tests') } })
    expect(await b).toBeNull() // the note goes once
    expect(c.snapshot()).toEqual([])
  })

  it('refusing a held call tells the agent why, and it stays paused for the next', async () => {
    const c = new SessionControl()
    c.act('s1', { kind: 'pause' })
    const held = c.respond(pre('Bash', 'rm -rf build'))
    expect(c.act('s1', { kind: 'deny', reason: 'use npm run clean instead' })).toBe(true)
    expect(await held).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('use npm run clean instead') }
    })
    expect(c.snapshot()[0].paused).toBe(true)
    expect(c.act('s1', { kind: 'deny', reason: 'x' })).toBe(false) // nothing held now
    expect(c.act('s1', { kind: 'allow' })).toBe(false)
  })

  it('stop ends its turn at the next step, and refuses a call it was holding', async () => {
    const c = new SessionControl()
    c.act('s1', { kind: 'stop', reason: 'wrong approach' })
    expect(c.snapshot()[0].stopping).toBe(true)
    expect(c.respond(post)).toEqual({ continue: false, stopReason: expect.stringContaining('wrong approach') })
    expect(c.respond(post)).toBeNull() // once

    c.act('s1', { kind: 'pause' })
    const held = c.respond(pre())
    c.act('s1', { kind: 'stop' })
    expect(await held).toMatchObject({ continue: false, hookSpecificOutput: { permissionDecision: 'deny' } })
  })

  it('a pause nobody answers STOPS the agent before the hook times out; it is never released on its own', async () => {
    vi.useFakeTimers()
    const c = new SessionControl(1_000)
    c.act('s1', { kind: 'pause' })
    const held = c.respond(pre())
    vi.advanceTimersByTime(1_001)
    expect(await held).toMatchObject({ continue: false, stopReason: expect.stringMatching(/not resumed/) })
    expect(c.snapshot()).toEqual([])
  })

  it('a hook that gives up while held is forgotten, and the session ending clears everything', async () => {
    const c = new SessionControl()
    c.act('s1', { kind: 'pause' })
    void c.respond(pre())
    c.abandon('s1', c.latestHold('s1')!)
    expect(c.snapshot()[0].pending).toEqual([])
    const held = c.respond(pre())
    c.respond({ sessionId: 's1', hookEvent: 'SessionEnd', toolName: '' })
    expect(await held).toBeNull()
    expect(c.snapshot()).toEqual([])
  })

  it('tells listeners every time something changes', () => {
    const c = new SessionControl()
    const seen = vi.fn()
    c.onChange(seen)
    c.act('s1', { kind: 'note', text: 'hi' })
    c.respond(post)
    expect(seen).toHaveBeenCalledTimes(2)
  })
})
