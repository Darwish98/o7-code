import { SignInHost } from './components/SignIn'
import { useCallback, useMemo, useState, type JSX } from 'react'
import { ConfirmHost } from './components/Confirm'
import { BlueprintEditor } from './blueprint/BlueprintEditor'
import { ErrorBoundary } from './components/ErrorBoundary'
import { TitleBar } from './components/TitleBar'
import { Hibernate } from './components/Hibernate'
import { Rail } from './rail/Rail'
import { nextMove, type BoardAsk, type RailFacts } from '../../shared/rail'
import { Live } from './live/Live'
import { ControlProvider, useControl } from './live/useLive'
import { Board } from './board/Board'
import { WorldProvider } from './lib/world'
import { NavContext, type BoardCmd, type BoardScreen, type FlowFocus, type Mode, type Nav } from './nav'
import { RunDialog, type RunTarget } from './runs/RunDialog'
import { SettingsPanel, type SettingsTab } from './settings/SettingsPanel'
import { useModelNews } from './components/useModelNews'
import { useUpdateState } from './settings/UpdatesPanel'
import { RunsProvider, useRuns } from './runs/RunsProvider'

const NO_FACTS: RailFacts = { needs: 0, running: 0, ready: 0, move: nextMove({ projects: 1, waiting: null, project: null }), project: null, projects: [], goals: { built: 0, total: 0 } }

/** Mode switcher. Both views stay mounted and only one is shown: the Board
 *  keeps receiving agent events while you edit, and the editor keeps its
 *  undo history when you look away. */
export function Shell(): JSX.Element {
  return (
    <RunsProvider>
      <WorldProvider>
        <ControlProvider>
          <ShellInner />
        </ControlProvider>
      </WorldProvider>
    </RunsProvider>
  )
}

function ShellInner(): JSX.Element {
  const [mode, setMode] = useState<Mode>('floor')
  const [focus, setFocus] = useState<FlowFocus | null>(null)
  const [liveFocus, setLiveFocus] = useState<{ sessionId: string; nonce: number } | null>(null)
  const [runTarget, setRunTarget] = useState<RunTarget | null>(null)
  const [settingsOpen, setSettingsOpen] = useState<SettingsTab | null>(null)
  const update = useUpdateState()
  const updateDot = update?.status === 'ready' ? 'ready' : update?.status === 'available' || update?.status === 'downloading' ? 'new' : ''
  // Newer models an old Claude Code keeps back: the dot on Settings, which then opens on Models.
  const newModels = useModelNews().flatMap((n) => n.brings)
  const [facts, setFacts] = useState<RailFacts>(NO_FACTS)
  const [boardCmd, setBoardCmd] = useState<BoardCmd | null>(null)
  const [screen, setScreen] = useState<BoardScreen>(null)
  const { runs } = useRuns()
  const control = useControl()

  const clearLiveFocus = useCallback(() => setLiveFocus(null), [])
  const nav = useMemo<Nav>(
    () => ({
      mode,
      setMode,
      openFlow: (projectId, slug, nodeId) => {
        setFocus({ projectId, slug, nodeId, nonce: Date.now() })
        setMode('blueprint')
      },
      requestRun: (projectId, slug, initialInputs) => setRunTarget({ projectId, slug, initialInputs }),
      focus,
      clearFocus: () => setFocus(null),
      openLive: (sessionId) => {
        setLiveFocus({ sessionId, nonce: Date.now() })
        setMode('live')
      },
      liveFocus,
      clearLiveFocus,
      boardCmd,
      clearBoardCmd: () => setBoardCmd(null)
    }),
    [mode, focus, liveFocus, clearLiveFocus, boardCmd]
  )
  /** Everything the rail offers: Watch is a view of its own, the rest are the board's to open. */
  const ask = useCallback((a: BoardAsk): void => {
    if (a.kind === 'watch') return setMode('live')
    setBoardCmd({ ...a, nonce: Date.now() })
    setMode('floor')
  }, [])
  const closeRun = useCallback(() => setRunTarget(null), [])

  // The rail wears the same signal the Board's first lane does: a badge when a
  // run is waiting on you, visible from the editor too.
  const waiting = runs.filter((r) => r.status === 'awaiting').length
  // Live wears a badge for agents held at a pause, waiting on a decision.
  const held = [...control.states.values()].filter((s) => s.pending.length > 0).length

  const place = mode === 'live' ? 'Agents' : mode === 'blueprint' ? 'Playbooks' : screen === 'plan' ? 'Plan' : screen === 'preview' ? 'App' : screen === 'launch' ? 'Launch' : 'Board'

  return (
    <NavContext.Provider value={nav}>
      <TitleBar facts={facts} place={place} onAsk={ask} onSettings={() => setSettingsOpen('models')} />
      <div className="shell">
        <Rail
          facts={facts}
          mode={mode}
          screen={screen}
          held={held}
          awaiting={waiting}
          update={{ dot: updateDot || (newModels.length ? 'new' : ''), what: updateDot ? `version ${update?.latest} is out` : newModels.length ? `update to get ${newModels.join(' and ')}` : undefined }}
          settingsOpen={Boolean(settingsOpen)}
          onAsk={ask}
          onSettings={() => setSettingsOpen(updateDot ? 'updates' : 'models')}
        />

        <div className="shell-view" hidden={mode !== 'floor'}>
          <ErrorBoundary label="The floor">
            <Board active={mode === 'floor'} onFacts={setFacts} onScreen={setScreen} />
          </ErrorBoundary>
        </div>
        <div className="shell-view" hidden={mode !== 'live'}>
          <ErrorBoundary label="The live view">
            <Live active={mode === 'live'} />
          </ErrorBoundary>
        </div>
        <div className="shell-view" hidden={mode !== 'blueprint'}>
          <ErrorBoundary label="The blueprint editor">
            <BlueprintEditor active={mode === 'blueprint'} />
          </ErrorBoundary>
        </div>

        {runTarget && <RunDialog target={runTarget} onClose={closeRun} />}
        {settingsOpen && (
          <SettingsPanel
            initial={settingsOpen}
            onClose={() => setSettingsOpen(null)}
            onOpenPlaybooks={() => {
              setSettingsOpen(null)
              setMode('blueprint')
            }}
          />
        )}
        <SignInHost />
        <Hibernate />
        <ConfirmHost />
      </div>
    </NavContext.Provider>
  )
}
