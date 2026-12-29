import { useEffect, type JSX } from 'react'
import type { BoardAsk, RailFacts } from '../../../shared/rail'
import { Icon, type IconName } from '../components/Icon'
import type { BoardScreen, Mode } from '../nav'
import { ProjectSwitch } from './ProjectSwitch'
import { RailPip } from './RailPip'
import { UsageRing } from './UsageGauge'

type Place = 'plan' | 'board' | 'preview' | 'watch' | 'launch'

/**
 * The places, in the order a project goes through them: its plan, the board where it is built and checked, the app
 * itself, the agents at work, and showing it to people. Playbooks, the editor for developers, lives in Settings.
 */
const PLACES: { id: Place; label: string; icon: IconName; hint: string }[] = [
  { id: 'plan', label: 'Plan', icon: 'list', hint: 'Describe what you want and see the plan' },
  { id: 'board', label: 'Board', icon: 'board', hint: 'Your goals: what is built, checked, and what needs you' },
  { id: 'preview', label: 'App', icon: 'monitor', hint: 'Your app, running: use it, point at any part and change it' },
  { id: 'watch', label: 'Agents', icon: 'bot', hint: 'Who is working: see each agent, pause it, or send it a note' },
  { id: 'launch', label: 'Launch', icon: 'rocket', hint: 'Get it ready, and show it to people' }
]

/**
 * The bar beside every screen, and only what no screen says better: Pip, who knows the next move; the places; and at
 * the foot the project in view, what is left of each company's usage, and Settings.
 */
export function Rail({
  facts,
  mode,
  screen,
  held,
  awaiting,
  update,
  settingsOpen,
  onAsk,
  onSettings
}: {
  facts: RailFacts
  mode: Mode
  screen: BoardScreen
  /** Agents held at a pause, waiting on a decision. */
  held: number
  /** Runs waiting on an answer. */
  awaiting: number
  /** Something newer: Agent Ship itself (ready to install, or out), or models an old Claude Code keeps back. */
  update: { dot: '' | 'ready' | 'new'; what?: string }
  settingsOpen: boolean
  onAsk: (a: BoardAsk) => void
  onSettings: () => void
}): JSX.Element {
  const here: Place | null = mode === 'live' ? 'watch' : mode === 'floor' ? (screen ?? 'board') : null

  // Ctrl (or Cmd) and a number goes to a place, from anywhere but the previewed app itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const to = PLACES[Number(e.key) - 1]
      if (!to || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || document.querySelector('.modal')) return
      e.preventDefault()
      onAsk({ kind: to.id })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onAsk])

  return (
    <nav className="rail" aria-label="Views">
      <RailPip facts={facts} onAsk={onAsk} />
      <div className="rail-places">
        {PLACES.map((p, i) => {
          const on = here === p.id
          const badge = p.id === 'board' ? awaiting + facts.needs : p.id === 'watch' ? held : 0
          return (
            <button key={p.id} type="button" className={`rail-btn${on ? ' rail-btn-on' : ''}`} onClick={() => onAsk({ kind: p.id })} title={`${p.hint} (Ctrl+${i + 1})`} aria-current={on ? 'page' : undefined}>
              <span className="rail-icon">
                <Icon name={p.icon} size={21} />
                {badge > 0 ? (
                  <span className="rail-badge" aria-label={`${badge} need you`}>
                    {badge}
                  </span>
                ) : (
                  p.id === 'watch' && facts.running > 0 && <span className="rail-live" role="img" aria-label={`${facts.running} at work`} />
                )}
              </span>
              <span className="rail-label">{p.label}</span>
            </button>
          )
        })}
      </div>
      <div className="rail-foot">
        <ProjectSwitch project={facts.project} projects={facts.projects} goals={facts.goals} onAsk={onAsk} />
        <UsageRing spentToday={facts.spentToday} />
        <button
          type="button"
          className={`rail-btn rail-mark${settingsOpen ? ' rail-mark-on' : ''}`}
          onClick={onSettings}
          title={update.dot ? `Settings: ${update.what}` : 'Settings'}
          aria-label={update.dot ? `Settings: ${update.what}` : 'Settings'}
        >
          <span className="rail-icon">
            <Icon name="gear" size={21} />
            {update.dot && <span className={`rail-dot rail-dot-${update.dot}`} />}
          </span>
        </button>
      </div>
    </nav>
  )
}
