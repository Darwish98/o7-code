import { createContext, useContext } from 'react'
import type { BoardAsk } from '../../shared/rail'

export type Mode = 'floor' | 'live' | 'blueprint'

/** Which full screen the Board has open over itself, so the rail can light the right button. */
export type BoardScreen = 'plan' | 'preview' | 'launch' | null
export interface BoardCmd extends BoardAsk {
  nonce: number
}

export interface FlowFocus {
  projectId: string
  slug: string
  nodeId?: string
  /** Changes on every request so asking for the same flow twice still fires. */
  nonce: number
}

/** How the Board, the Agents screen and the Blueprint editor reach each other. */
export interface Nav {
  mode: Mode
  setMode: (m: Mode) => void
  /** Open a flow in the editor, optionally selecting one of its nodes. */
  openFlow: (projectId: string, slug: string, nodeId?: string) => void
  /** Ask to run a flow: shows the confirmation of exactly what will execute.
   *  `initialInputs` pre-fills the dialog's input fields (still editable, still
   *  requires the user to press Start). */
  requestRun: (projectId: string, slug: string, initialInputs?: Record<string, string>) => void
  focus: FlowFocus | null
  clearFocus: () => void
  /** Watch one session in the Agents screen. */
  openLive: (sessionId: string) => void
  liveFocus: { sessionId: string; nonce: number } | null
  clearLiveFocus: () => void
  /** What the rail last asked the board to open. */
  boardCmd: BoardCmd | null
  clearBoardCmd: () => void
}

export const NavContext = createContext<Nav | null>(null)

export function useNav(): Nav {
  const v = useContext(NavContext)
  if (!v) throw new Error('useNav outside NavContext')
  return v
}
