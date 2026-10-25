import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import type { ControlAction, MindView, SessionControlState } from '../../../shared/mind'

const POLL_MS = 1_500

/** A session's live stream, re-read while it is on screen and whenever its hook fires. */
export function useMind(sessionId: string | null, active: boolean): MindView | null {
  const [view, setView] = useState<MindView | null>(null)
  const wanted = useRef(sessionId)
  wanted.current = sessionId

  const load = useCallback(async () => {
    const id = wanted.current
    if (!id) return
    const v = await window.agentShip.readMind(id).catch(() => null)
    if (v && wanted.current === id) setView(v)
  }, [])

  useEffect(() => {
    setView(null)
    if (!sessionId || !active) return
    void load()
    const timer = setInterval(() => void load(), POLL_MS)
    // A hook event is the moment something new was written: read it then, not at the next tick.
    let soon: ReturnType<typeof setTimeout> | undefined
    const off = window.agentShip.onAgentEvent((e) => {
      if (e.sessionId !== sessionId) return
      clearTimeout(soon)
      soon = setTimeout(() => void load(), 250)
    })
    return () => {
      clearInterval(timer)
      clearTimeout(soon)
      off()
    }
  }, [sessionId, active, load])

  return view
}

export interface SentNote {
  at: number
  text: string
}

export interface Control {
  states: Map<string, SessionControlState>
  act: (sessionId: string, action: ControlAction) => Promise<boolean>
  /** Notes this window sent, newest last, so the stream can show them in place. */
  sent: Map<string, SentNote[]>
}

const ControlCtx = createContext<Control | null>(null)

/** One control state for the whole window: the Live tab and the board's drawer share it. */
export function ControlProvider({ children }: { children: ReactNode }): JSX.Element {
  return createElement(ControlCtx.Provider, { value: useControlState() }, children)
}

export function useControl(): Control {
  const v = useContext(ControlCtx)
  if (!v) throw new Error('useControl outside ControlProvider')
  return v
}

/** Every session someone is steering from here, kept current by the main process. */
function useControlState(): Control {
  const [states, setStates] = useState<Map<string, SessionControlState>>(new Map())
  const [sent, setSent] = useState<Map<string, SentNote[]>>(new Map())

  useEffect(() => {
    const apply = (list: SessionControlState[]): void => setStates(new Map(list.map((s) => [s.sessionId, s])))
    void window.agentShip.controlState().then(apply)
    return window.agentShip.onControlState(apply)
  }, [])

  const act = useCallback(async (sessionId: string, action: ControlAction): Promise<boolean> => {
    const ok = await window.agentShip.controlSession(sessionId, action)
    const text = action.kind === 'note' ? action.text : action.kind === 'resume' ? (action.note ?? '') : action.kind === 'deny' ? `Refused: ${action.reason}` : ''
    if (ok && text.trim()) {
      setSent((prev) => new Map(prev).set(sessionId, [...(prev.get(sessionId) ?? []), { at: Date.now(), text: text.trim() }]))
    }
    return ok
  }, [])

  return { states, act, sent }
}
