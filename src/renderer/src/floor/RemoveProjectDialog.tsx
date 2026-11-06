import { useEffect, useState, type JSX } from 'react'
import { Icon } from '../components/Icon'

/**
 * Taking a project off the Floor, two ways: keep its history (adding it back brings everything
 * back), or forget everything Agent Ship kept about it, plan ticks included. Neither touches its code or branches.
 */
export function RemoveProjectDialog({
  name,
  live,
  onRemove,
  onForget,
  onClose
}: {
  name: string
  /** It has work in progress, which forgetting stops. */
  live: boolean
  onRemove: () => Promise<void>
  onForget: () => Promise<void>
  onClose: () => void
}): JSX.Element {
  const [busy, setBusy] = useState<'remove' | 'forget' | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  const act = async (which: 'remove' | 'forget'): Promise<void> => {
    setBusy(which)
    await (which === 'remove' ? onRemove() : onForget())
    onClose()
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Remove ${name}`} onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal-box rdlg rpd">
        <h3>Remove {name}?</h3>
        <div className="modal-subtitle">Its code and branches are never touched.</div>
        <div className="rpd-choices">
          <button type="button" className="rpd-choice" disabled={Boolean(busy)} onClick={() => void act('remove')}>
            <Icon name="x" size={16} />
            <span>
              <strong>{busy === 'remove' ? 'Removing…' : 'Remove'}</strong>
              <small>Off the list. Add it again and its history is back.</small>
            </span>
          </button>
          <button type="button" className="rpd-choice rpd-forget" disabled={Boolean(busy)} onClick={() => void act('forget')}>
            <Icon name="alert" size={16} />
            <span>
              <strong>{busy === 'forget' ? 'Forgetting…' : 'Forget everything'}</strong>
              <small>
                Also erases its run history{live ? ', stops the work in progress' : ''} and unticks every task in its plan. Adding it again builds the plan from task 1.
              </small>
            </span>
          </button>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
