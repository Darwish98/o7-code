// Taking the wheel: a person's notes, pauses and stops for a live Claude Code
// session, delivered through the hook that already runs on every tool call
// (src/bridge/bridge.js). Claude Code reads what a hook prints:
//   - `additionalContext` reaches the agent as a note after its current step;
//   - `permissionDecision: deny` refuses the call it was about to make;
//   - `continue: false` ends its turn.
// A pause is a PreToolUse hook that is simply not answered yet. Claude Code
// kills a command hook after 600s, so a pause holds for PAUSE_HOLD_MS and then
// STOPS the agent: someone asked it to wait, so it must not carry on alone.
import { crewText } from '../plan/crewRadio'
import { noteText, PAUSE_HOLD_MS, type ControlAction, type PendingCall, type SessionControlState } from '../../shared/live/mind'

export type HookOutput = Record<string, unknown>

/** What a hook event tells the controller. A subset of AgentEvent, so tests need no server. */
export interface HookEvent {
  sessionId: string
  hookEvent: string
  toolName: string
  toolTarget?: string
  /** Set when a helper the session started is speaking, not the session itself. */
  agentId?: string
}

interface Hold extends PendingCall {
  id: number
  event: string
  resolve: (out: HookOutput | null) => void
  timer: ReturnType<typeof setTimeout>
}

interface State {
  paused: boolean
  queued: string[]
  stopping: string | null
  holds: Hold[]
}

/** Events whose hook output Claude Code reads a note from. */
const NOTE_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop'])

const STOP_REASON = 'Stopped by the person supervising you in Agent Ship.'
const TIMEOUT_REASON = 'Paused from Agent Ship and not resumed within 9 minutes, so it stopped here. Open the session to continue.'

export function noteOutput(event: string, text: string): HookOutput {
  // A Stop hook that "blocks" makes the agent carry on, with the reason as its next instruction.
  if (event === 'Stop') return { decision: 'block', reason: text }
  return { hookSpecificOutput: { hookEventName: event, additionalContext: text } }
}

export function stopOutput(event: string, reason: string): HookOutput {
  const out: HookOutput = { continue: false, stopReason: reason }
  // Belt and braces: the call it was about to make does not run either.
  if (event === 'PreToolUse') out.hookSpecificOutput = { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason }
  return out
}

export function denyOutput(reason: string): HookOutput {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `Refused by the person supervising you in Agent Ship: ${reason}`
    }
  }
}

export class SessionControl {
  private readonly states = new Map<string, State>()
  /** What other agents' work means for a session, by session: not a person's words, and never a reason to keep it working. */
  private readonly news = new Map<string, string[]>()
  private readonly listeners = new Set<() => void>()
  private nextHold = 1

  constructor(
    private readonly holdMs = PAUSE_HOLD_MS,
    private readonly now: () => number = Date.now
  ) {}

  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  snapshot(): SessionControlState[] {
    return [...this.states].map(([sessionId, s]) => ({
      sessionId,
      paused: s.paused,
      queued: [...s.queued],
      stopping: s.stopping !== null,
      pending: s.holds.map(({ tool, target, since }) => ({ tool, target, since }))
    }))
  }

  /** A person's action on a session. Returns false when it cannot apply (nothing paused to allow). */
  act(sessionId: string, action: ControlAction): boolean {
    const s = this.state(sessionId)
    switch (action.kind) {
      case 'note': {
        const text = action.text.trim().slice(0, 4_000)
        if (!text) return false
        s.queued.push(text)
        break
      }
      case 'pause':
        s.paused = true
        break
      case 'resume': {
        s.paused = false
        if (action.note?.trim()) s.queued.push(action.note.trim().slice(0, 4_000))
        this.releaseAll(s, (h) => this.takeNote(s, h.event))
        break
      }
      case 'allow':
        // Step mode: this call goes ahead, and the agent pauses again at the next one.
        if (!s.holds.length) return false
        this.releaseAll(s, (h) => this.takeNote(s, h.event))
        break
      case 'deny': {
        if (!s.holds.length) return false
        const reason = action.reason.trim().slice(0, 2_000) || 'not this.'
        this.releaseAll(s, () => denyOutput(reason))
        break
      }
      case 'stop': {
        const reason = action.reason?.trim() ? `${STOP_REASON} ${action.reason.trim().slice(0, 1_000)}` : STOP_REASON
        s.paused = false
        if (s.holds.length) this.releaseAll(s, (h) => stopOutput(h.event, reason))
        else s.stopping = reason
        break
      }
    }
    this.tidy(sessionId)
    this.changed()
    return true
  }

  /** Something about the other agents at work, for the session's next tool call. */
  tell(sessionId: string, text: string): void {
    this.news.set(sessionId, [...(this.news.get(sessionId) ?? []), text].slice(-8))
  }

  /** What a session has not heard yet, taken back. */
  untell(sessionId: string): string[] {
    const left = this.news.get(sessionId) ?? []
    this.news.delete(sessionId)
    return left
  }

  /**
   * What the hook for this event should print: a value now, a promise when the
   * session is paused (the hook waits for it), or null for "nothing to say".
   */
  respond(e: HookEvent): HookOutput | null | Promise<HookOutput | null> {
    const s = this.states.get(e.sessionId)
    if (!s && e.hookEvent === 'PostToolUse' && !e.agentId) {
      const news = this.untell(e.sessionId)
      return news.length ? noteOutput(e.hookEvent, crewText(news)) : null
    }
    if (e.hookEvent === 'SessionEnd') {
      if (s) {
        this.releaseAll(s, () => null)
        this.states.delete(e.sessionId)
        this.changed()
      }
      return null
    }
    if (!s) return null

    if (s.stopping !== null) {
      const reason = s.stopping
      s.stopping = null
      this.tidy(e.sessionId)
      this.changed()
      return stopOutput(e.hookEvent, reason)
    }

    if (s.paused && e.hookEvent === 'PreToolUse') {
      return new Promise((resolve) => {
        const id = this.nextHold++
        const hold: Hold = {
          id,
          event: e.hookEvent,
          tool: e.toolName,
          target: e.toolTarget ?? '',
          since: this.now(),
          resolve,
          timer: setTimeout(() => {
            this.drop(e.sessionId, id)
            s.paused = false
            this.tidy(e.sessionId)
            this.changed()
            resolve(stopOutput(e.hookEvent, TIMEOUT_REASON))
          }, this.holdMs)
        }
        s.holds.push(hold)
        this.changed()
      })
    }

    if (s.queued.length && NOTE_EVENTS.has(e.hookEvent)) {
      const out = this.takeNote(s, e.hookEvent)
      this.tidy(e.sessionId)
      this.changed()
      return out
    }
    return null
  }

  /** The hook process went away (killed, timed out) while it was being held. */
  abandon(sessionId: string, holdId: number): void {
    if (this.drop(sessionId, holdId)) {
      this.tidy(sessionId)
      this.changed()
    }
  }

  /** The id of the newest hold for a session, so the server can abandon the right one. */
  latestHold(sessionId: string): number | null {
    const holds = this.states.get(sessionId)?.holds
    return holds?.length ? holds[holds.length - 1].id : null
  }

  private state(sessionId: string): State {
    let s = this.states.get(sessionId)
    if (!s) {
      s = { paused: false, queued: [], stopping: null, holds: [] }
      this.states.set(sessionId, s)
    }
    return s
  }

  /** Delivers every queued note at once, as this event's output. */
  private takeNote(s: State, event: string): HookOutput | null {
    if (!s.queued.length || !NOTE_EVENTS.has(event)) return null
    const out = noteOutput(event, noteText(s.queued))
    s.queued = []
    return out
  }

  private releaseAll(s: State, output: (h: Hold) => HookOutput | null): void {
    const holds = s.holds
    s.holds = []
    for (const h of holds) {
      clearTimeout(h.timer)
      h.resolve(output(h))
    }
  }

  private drop(sessionId: string, holdId: number): boolean {
    const s = this.states.get(sessionId)
    const h = s?.holds.find((x) => x.id === holdId)
    if (!s || !h) return false
    clearTimeout(h.timer)
    s.holds = s.holds.filter((x) => x !== h)
    return true
  }

  /** A session with nothing pending is forgotten, so the state never grows. */
  private tidy(sessionId: string): void {
    const s = this.states.get(sessionId)
    if (s && !s.paused && !s.queued.length && s.stopping === null && !s.holds.length) this.states.delete(sessionId)
  }

  private changed(): void {
    for (const cb of this.listeners) cb()
  }
}
