import { useEffect, useState, type JSX } from 'react'
import { useThemeChoice, type ThemeChoice } from '../lib/theme'
import { AdvancedSettings } from './AdvancedSettings'
import { Icon, type IconName } from '../components/Icon'
import { ModelsPanel } from './ModelsPanel'
import { PrivacyPanel } from './PrivacyPanel'
import { UpdatesPanel, useUpdateState } from './UpdatesPanel'

export type SettingsTab = 'models' | 'appearance' | 'updates' | 'privacy' | 'playbooks' | 'advanced'

const TABS: { id: SettingsTab; label: string; icon: IconName }[] = [
  { id: 'models', label: 'Models', icon: 'bot' },
  { id: 'appearance', label: 'Appearance', icon: 'sun' },
  { id: 'updates', label: 'Updates', icon: 'retry' },
  { id: 'privacy', label: 'Privacy', icon: 'shield' },
  { id: 'playbooks', label: 'Playbooks', icon: 'playbook' },
  { id: 'advanced', label: 'Advanced', icon: 'sliders' }
]

const THEMES: { id: ThemeChoice; label: string; icon: IconName }[] = [
  { id: 'light', label: 'Light', icon: 'sun' },
  { id: 'dark', label: 'Dark', icon: 'moon' },
  { id: 'system', label: 'Match system', icon: 'monitor' }
]

/** Settings, from the gear at the foot of the rail: one place for the models, the look, updates and the rest. */
export function SettingsPanel({ initial = 'models', onClose, onOpenPlaybooks }: { initial?: SettingsTab; onClose: () => void; onOpenPlaybooks: () => void }): JSX.Element {
  const [tab, setTab] = useState<SettingsTab>(initial)
  const update = useUpdateState()
  const fresh = update?.status === 'available' || update?.status === 'downloading' || update?.status === 'ready'
  // Escape closes Settings, as it does every other window (a window opened over it, like signing in, takes it first).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Settings" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box set">
        <nav className="set-nav" aria-label="Settings">
          <h3>
            <Icon name="gear" size={16} /> Settings
          </h3>
          {TABS.map((t) => (
            <button key={t.id} type="button" className={`set-tab${tab === t.id ? ' set-tab-on' : ''}`} aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
              <Icon name={t.icon} size={15} />
              <span>{t.label}</span>
              {t.id === 'updates' && fresh && <i className={`set-dot${update?.status === 'ready' ? ' set-dot-ready' : ''}`} aria-label="A new version" />}
            </button>
          ))}
          <span className="set-version">v{update?.current ?? '…'}</span>
          <button type="button" className="btn set-done" onClick={onClose}>
            Done
          </button>
        </nav>
        <section className="set-body">
          {tab === 'models' && <ModelsPanel />}
          {tab === 'appearance' && <Appearance />}
          {tab === 'updates' && <UpdatesPanel />}
          {tab === 'privacy' && <PrivacyPanel />}
          {tab === 'playbooks' && (
            <div className="set-pb">
              <h4>Playbooks</h4>
              <p>A playbook is your own recipe for putting agents to work: which agent does what, in which order, and what has to pass before anything ships.</p>
              <p>Plans do not need one. Agent Ship builds, tests, reviews and checks every plan by itself. Playbooks are for developers who want a custom way to run one-off tasks, picked under New task.</p>
              <button type="button" className="btn" onClick={onOpenPlaybooks}>
                <Icon name="playbook" size={14} /> Open the playbook editor
              </button>
            </div>
          )}
          {tab === 'advanced' && <AdvancedSettings />}
        </section>
      </div>
    </div>
  )
}

function Appearance(): JSX.Element {
  const { choice, choose } = useThemeChoice()
  return (
    <div className="set-look" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => (
        <button key={t.id} type="button" role="radio" aria-checked={choice === t.id} className={`set-theme set-theme-${t.id}${choice === t.id ? ' set-theme-on' : ''}`} onClick={() => choose(t.id)}>
          <span className="set-swatch" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="set-theme-name">
            <Icon name={t.icon} size={14} /> {t.label}
          </span>
        </button>
      ))}
    </div>
  )
}
