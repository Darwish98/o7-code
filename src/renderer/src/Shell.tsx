import { useCallback, useMemo, useState, type JSX } from 'react'
import { ConfirmHost } from './components/Confirm'
import { BlueprintEditor } from './blueprint/BlueprintEditor'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Hibernate } from './components/Hibernate'
import { Icon, type IconName } from './components/Icon'
import { RailPip, type BoardStats } from './components/RailPip'
import { Live } from './live/Live'
import { ControlProvider, useControl } from './live/useLive'
import { Floor } from './floor/Floor'
import { WorldProvider } from './hooks/world'
import { NavContext, type FlowFocus, type Mode, type Nav } from './nav'
import { RunDialog, type RunTarget } from './runs/RunDialog'
import { SettingsPanel, type SettingsTab } from './components/SettingsPanel'
import { useUpdateState } from './components/UpdatesPanel'
import { RunsProvider, useRuns } from './runs/RunsProvider'

// The code still says Floor and Blueprint; people see Board and Playbooks.
const MODES: { id: Mode; label: string; icon: IconName }[] = [
  { id: 'floor', label: 'Board', icon: 'board' },
  { id: 'live', label: 'Live', icon: 'eye' },
  { id: 'blueprint', label: 'Playbooks', icon: 'playbook' }
]

/** Mode switcher. Both views stay mounted and only one is shown: the Floor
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
  const [stats, setStats] = useState<BoardStats>({ needs: 0, running: 0, ready: 0 })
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
      clearLiveFocus
    }),
    [mode, focus, liveFocus, clearLiveFocus]
  )
  const closeRun = useCallback(() => setRunTarget(null), [])

  // The rail wears the same signal the Floor's first lane does: a badge when a
  // run is waiting on you, visible from the editor too.
  const waiting = runs.filter((r) => r.status === 'awaiting').length
  // Live wears a badge for agents held at a pause, waiting on a decision.
  const held = [...control.states.values()].filter((s) => s.pending.length > 0).length

  return (
    <NavContext.Provider value={nav}>
      <div className="shell">
        <nav className="rail" aria-label="Views">
          <RailPip stats={stats} />
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`rail-btn${mode === m.id ? ' rail-btn-on' : ''}`}
              onClick={() => setMode(m.id)}
              title={m.label}
              aria-current={mode === m.id ? 'page' : undefined}
            >
              <Icon name={m.icon} size={20} />
              <span className="rail-label">{m.label}</span>
              {m.id === 'floor' && waiting > 0 && <span className="rail-badge">{waiting}</span>}
              {m.id === 'live' && held > 0 && <span className="rail-badge">{held}</span>}
            </button>
          ))}
          <button
            type="button"
            className={`rail-btn rail-settings${settingsOpen ? ' rail-btn-on' : ''}`}
            onClick={() => setSettingsOpen(updateDot ? 'updates' : 'models')}
            title={updateDot ? `Settings: version ${update?.latest} is out` : 'Settings: models, appearance, updates'}
            aria-label={updateDot ? `Settings: version ${update?.latest} is out` : 'Settings'}
          >
            <Icon name="gear" size={19} />
            <span className="rail-label">Settings</span>
            {updateDot && <span className={`rail-version-dot rail-version-${updateDot}`} />}
          </button>
        </nav>

        <div className="shell-view" hidden={mode !== 'floor'}>
          <ErrorBoundary label="The floor">
            <Floor active={mode === 'floor'} onStats={setStats} />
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
        {settingsOpen && <SettingsPanel initial={settingsOpen} onClose={() => setSettingsOpen(null)} />}
        <Hibernate />
        <ConfirmHost />
      </div>
    </NavContext.Provider>
  )
}
