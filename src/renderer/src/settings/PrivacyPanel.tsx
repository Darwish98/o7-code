import { useEffect, useState, type JSX } from 'react'
import { PRIVACY_URL, type PrivacySettings } from '../../../shared/privacy'
import { Icon, type IconName } from '../components/Icon'

const SWITCHES: { key: keyof PrivacySettings; icon: IconName; title: string; what: string }[] = [
  { key: 'updateChecks', icon: 'retry', title: 'Check for new versions', what: 'Asks GitHub for a newer Agent Ship, and npm for a newer Claude Code and Codex. They see your IP address. Off: only when you press Check again in Updates.' },
  { key: 'docsLookups', icon: 'search', title: 'Look up library docs online', what: 'While building, agents read the latest instructions for the code libraries your project uses, from a free online service (Context7). Off: they rely on what they already know.' },
  { key: 'liveHook', icon: 'eye', title: 'Show Claude Code sessions in Agents', what: 'A hook in your Claude Code settings tells Agent Ship what sessions do. Stays on this computer. Off: Live and steering stop.' }
]

/** Settings, Privacy: what leaves this computer, and a switch for each thing beyond the AI company you chose. */
export function PrivacyPanel(): JSX.Element {
  const [p, setP] = useState<PrivacySettings | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.agentShip.privacy().then(setP)
  }, [])

  if (!p) return <div className="priv">Loading…</div>

  const flip = (key: keyof PrivacySettings, on: boolean): void => {
    setP({ ...p, [key]: on })
    void window.agentShip.setPrivacy({ [key]: on }).then((r) => {
      setP(r.settings)
      setError(r.error ?? null)
    })
  }

  return (
    <div className="priv">
      <p className="priv-said" role="status">
        <Icon name="shield" size={16} />
        No analytics, no crash reports. Nothing about you goes to Agent Ship.
      </p>

      <div className="priv-list">
        {SWITCHES.map((s) => (
          <label key={s.key} className="priv-row">
            <Icon name={s.icon} size={16} />
            <span>
              {s.title}
              <small>{s.what}</small>
            </span>
            <input type="checkbox" role="switch" checked={p[s.key]} onChange={(e) => flip(s.key, e.target.checked)} />
          </label>
        ))}
      </div>
      {error && <p className="adv-rejected">{error}</p>}

      <p className="priv-note">
        <Icon name="bot" size={14} />
        Your prompts and the code agents read go to the AI company you chose (Anthropic or OpenAI), under your own account.
      </p>
      <a className="priv-link" href={PRIVACY_URL} target="_blank" rel="noreferrer">
        <Icon name="external" size={12} /> The full privacy notice
      </a>
    </div>
  )
}
