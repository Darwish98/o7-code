import { SignInHost } from './components/SignIn'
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
import { NavContext, type FloorCmd, type FloorCmdKind, type FloorScreen, type FlowFocus, type Mode, type Nav } from './nav'
import { UsageRing } from './components/UsageGauge'
import { RunDialog, type RunTarget } from './runs/RunDialog'
import { SettingsPanel, type SettingsTab } from './components/SettingsPanel'
import { useUpdateState } from './components/UpdatesPanel'
import { RunsProvider, useRuns } from './runs/RunsProvider'

/**
 * The rail follows a project's journey: its plan, the board where it is built and checked, the app itself,
 * and the agents at work. The code still says Floor and Live; people see Board and Watch. Playbooks, the
 * workflow editor for developers, lives in Settings.
 */
type RailItem = { label: string; icon: IconName; hint: string } & ({ mode: Mode } | { cmd: FloorCmdKind })
const RAIL: RailItem[] = [
  { cmd: 'plan', label: 'Plan', icon: 'list', hint: 'Describe what you want and see the plan' },
  { mode: 'floor', label: 'Board', icon: 'board', hint: 'Your goals: what is built, checked, and what needs you' },
  { cmd: 'preview', label: 'Preview', icon: 'monitor', hint: 'Use your app, point at any part and change it' },
  { mode: 'live', label: 'Watch', icon: 'eye', hint: 'Watch each agent at work, pause it, or send it a note' }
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
  const [floorCmd, setFloorCmd] = useState<FloorCmd | null>(null)
  const [screen, setScreen] = useState<FloorScreen>(null)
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
      sendFloor: (kind) => {
        setFloorCmd({ kind, nonce: Date.now() })
        setMode('floor')
      },
      floorCmd,
      clearFloorCmd: () => setFloorCmd(null)
    }),
    [mode, focus, liveFocus, clearLiveFocus, floorCmd]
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
          {RAIL.map((m) => {
            // Plan and Preview open full screens over the Board; the rail stays, and lights the one in view.
            const on = 'mode' in m ? mode === m.mode && (m.mode !== 'floor' || !screen) : mode === 'floor' && screen === m.cmd
            const badge = 'mode' in m ? (m.mode === 'floor' ? waiting + stats.needs : m.mode === 'live' ? held : 0) : 0
            return (
              <button
                key={m.label}
                type="button"
                className={`rail-btn${on ? ' rail-btn-on' : ''}`}
                onClick={() => ('mode' in m ? (m.mode === 'floor' ? nav.sendFloor('board') : setMode(m.mode)) : nav.sendFloor(m.cmd))}
                title={m.hint}
                aria-current={on ? 'page' : undefined}
              >
                <Icon name={m.icon} size={20} />
                <span className="rail-label">{m.label}</span>
                {badge > 0 && (
                  <span className="rail-badge" aria-label={`${badge} need you`}>
                    {badge}
                  </span>
                )}
              </button>
            )
          })}
          <span className="rail-gap" />
          <UsageRing spentToday={stats.spentToday} />
          <button
            type="button"
            className={`rail-btn${settingsOpen ? ' rail-btn-on' : ''}`}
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
            <Floor active={mode === 'floor'} onStats={setStats} onScreen={setScreen} />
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
