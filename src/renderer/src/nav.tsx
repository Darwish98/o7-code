import { createContext, useContext } from 'react'

export type Mode = 'floor' | 'live' | 'blueprint'

/** What the rail asks the board to open, for the project in view (or one the person picks). */
export type BoardCmdKind = 'plan' | 'preview' | 'build' | 'check' | 'board'
/** Which full screen the Board has open over itself, so the rail can light the right button. */
export type BoardScreen = 'plan' | 'preview' | null
export interface BoardCmd {
  kind: BoardCmdKind
  nonce: number
}

export interface FlowFocus {
  projectId: string
  slug: string
  nodeId?: string
  /** Changes on every request so asking for the same flow twice still fires. */
  nonce: number
}

/** How the Board, the Live tab and the Blueprint editor reach each other. */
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
  /** Watch one session in the Live tab. */
  openLive: (sessionId: string) => void
  liveFocus: { sessionId: string; nonce: number } | null
  clearLiveFocus: () => void
  /** Ask the board to open a project's plan, its app, or one of its views. */
  sendBoard: (kind: BoardCmdKind) => void
  boardCmd: BoardCmd | null
  clearBoardCmd: () => void
}

export const NavContext = createContext<Nav | null>(null)

export function useNav(): Nav {
  const v = useContext(NavContext)
  if (!v) throw new Error('useNav outside NavContext')
  return v
}
