import { useEffect, useState, type JSX } from 'react'
import type { UpdateState } from '../../../shared/release'
import { Icon } from './Icon'

/** The update state, kept current from the main process. */
export function useUpdateState(): UpdateState | null {
  const [s, setS] = useState<UpdateState | null>(null)
  useEffect(() => {
    void window.agentShip.updateState().then(setS)
    return window.agentShip.onUpdateState(setS)
  }, [])
  return s
}

/** One line: where things stand. */
function said(s: UpdateState): string {
  switch (s.status) {
    case 'checking':
      return 'Looking for a new version…'
    case 'up-to-date':
      return 'You have the newest version.'
    case 'available':
      return s.manual ? `Version ${s.latest} is out. ${s.manual}` : `Version ${s.latest} is out.`
    case 'downloading':
      return `Downloading ${s.latest}… ${Math.round((s.progress ?? 0) * 100)}%`
    case 'ready':
      return `${s.latest} is ready. Restart to finish, or it installs when you next quit.`
    case 'error':
      return s.error ?? 'Something went wrong.'
    default:
      return 'Check for a new version.'
  }
}

/**
 * Updates, as a short line between two stations: the version you have, and the newest one on GitHub. The track
 * between them fills while the new version downloads. One action at a time, and a switch to do it all by
 * itself when Agent Ship starts.
 */
export function UpdatesPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const s = useUpdateState()
  // Opening the panel looks again, unless it looked a moment ago or is busy.
  useEffect(() => {
    void window.agentShip.updateState().then((now) => {
      if (now && (now.status === 'idle' || now.status === 'error' || !now.checkedAt || Date.now() - now.checkedAt > 60_000)) void window.agentShip.checkForUpdate()
    })
  }, [])

  if (!s) {
    return (
      <div className="modal" role="dialog" aria-modal="true" aria-label="Updates">
        <div className="modal-box upd">Loading…</div>
      </div>
    )
  }
  const fresh = s.status === 'available' || s.status === 'downloading' || s.status === 'ready'
  const fill = s.status === 'downloading' ? (s.progress ?? 0) : s.status === 'ready' ? 1 : 0
  const notes = (s.notes ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*#\s]+/, '').trim())
    .filter(Boolean)
    .slice(0, 6)

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Updates" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box upd">
        <h3>
          <Icon name="retry" size={16} /> Updates
        </h3>

        <div className={`upd-line${fresh ? ' upd-fresh' : ''}`} role="img" aria-label={`You have ${s.current}${s.latest ? `, the newest is ${s.latest}` : ''}`}>
          <div className="upd-stop">
            <span className="upd-dot upd-dot-now" />
            <strong>v{s.current}</strong>
            <small>You have</small>
          </div>
          <div className="upd-track">
            <span className="upd-fill" style={{ width: `${fill * 100}%` }} />
            {s.status === 'checking' && <span className="upd-scan" />}
          </div>
          <div className="upd-stop">
            <span className={`upd-dot${fresh ? ' upd-dot-new' : ' upd-dot-same'}`} />
            <strong>{s.latest ? `v${s.latest}` : '…'}</strong>
            <small>Newest</small>
          </div>
        </div>

        <p className={`upd-said upd-said-${s.status}`} role="status">
          {said(s)}
        </p>

        <div className="upd-actions">
          {s.status === 'available' && (
            <button type="button" className="btn btn-primary" onClick={() => void window.agentShip.downloadUpdate()}>
              <Icon name={s.manual ? 'external' : 'arrow'} size={13} /> {s.manual ? 'Open the release page' : `Update to ${s.latest}`}
            </button>
          )}
          {s.status === 'ready' && (
            <button type="button" className="btn btn-primary" onClick={() => void window.agentShip.installUpdate()}>
              <Icon name="retry" size={13} /> Restart now
            </button>
          )}
          {(s.status === 'up-to-date' || s.status === 'error' || s.status === 'idle') && (
            <button type="button" className="btn" onClick={() => void window.agentShip.checkForUpdate()}>
              <Icon name="search" size={13} /> Check again
            </button>
          )}
        </div>

        {fresh && notes.length > 0 && (
          <ul className="upd-notes" aria-label={`What is new in ${s.latest}`}>
            {notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        )}

        <label className="upd-auto">
          <span>
            Update by itself
            <small>When Agent Ship starts, a new version is downloaded and installs on the next restart.</small>
          </span>
          <input type="checkbox" role="switch" checked={s.auto} onChange={(e) => void window.agentShip.setAutoUpdate(e.target.checked)} />
        </label>

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
