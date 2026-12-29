import { readReceipt } from '../../../shared/plan/receipt'
import { useEffect, useState, type JSX } from 'react'
import { MONEY } from '../../../../config/limits'
import type { LandPlan } from '../../../preload'
import { formatUsd } from '../../../shared/flows/runs'
import { Icon } from '../components/Icon'

export interface LandTarget {
  projectId: string
  projectName: string
  branch: string
  /** The task's receipt, as a pull request's title and body. */
  draft?: { title: string; body: string }
}

type Mode = 'pr' | 'here'

/** Shows exactly what landing will do, in the order it does it, before it
 *  does anything. Nothing here touches your files until the last step.
 *  A team lands through a pull request; landing here is the solo option. */
export function LandDialog({ target, onClose }: { target: LandTarget; onClose: () => void }): JSX.Element {
  const [plan, setPlan] = useState<LandPlan | null>(null)
  const [testCommand, setTestCommand] = useState('')
  const [resolve, setResolve] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<Mode | null>(null)
  const [prReady, setPrReady] = useState<{ ok: true; remote: string } | { ok: false; reason: string } | null>(null)
  const [title, setTitle] = useState(target.draft?.title ?? target.branch)
  const [body, setBody] = useState(target.draft?.body ?? '')
  const [opened, setOpened] = useState<string | null>(null)

  useEffect(() => {
    void window.agentShip.landPlan(target.projectId, target.branch).then((p) => {
      setPlan(p)
      if (p.ok) setTestCommand(p.testCommand)
    })
    void window.agentShip.prReady(target.projectId).then((r) => {
      setPrReady(r)
      // A repository on GitHub lands through review by default.
      setMode((m) => m ?? (r.ok ? 'pr' : 'here'))
    })
  }, [target])

  async function openPr(): Promise<void> {
    if (!plan?.ok) return
    setBusy(true)
    setError('')
    const r = await window.agentShip.openPr(target.projectId, target.branch, plan.baseBranch, title, body)
    setBusy(false)
    if (r.ok) setOpened(r.url)
    else setError(r.error)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const base = plan?.ok ? plan.baseBranch : '…'
  const tests = testCommand.trim()

  async function go(): Promise<void> {
    if (!plan?.ok) return
    setBusy(true)
    setError('')
    const r = await window.agentShip.landBranch(target.projectId, target.branch, plan.baseBranch, tests, resolve)
    setBusy(false)
    if (r.ok) onClose()
    else setError(r.error)
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box rdlg">
        <h3>Ship {target.branch}</h3>
        <div className="modal-subtitle">
          {target.projectName} → {base}
        </div>

        {plan && !plan.ok && <div className="modal-error">{plan.error}</div>}

        {plan?.ok && (
          <div className="ld-modes" role="tablist" aria-label="How to ship">
            <button type="button" role="tab" aria-selected={mode === 'pr'} className={`ld-mode${mode === 'pr' ? ' ld-mode-on' : ''}`} onClick={() => setMode('pr')}>
              <strong>Pull request</strong>
              <span>Push it and open a PR. Your team’s review and CI decide.</span>
            </button>
            <button type="button" role="tab" aria-selected={mode === 'here'} className={`ld-mode${mode === 'here' ? ' ld-mode-on' : ''}`} onClick={() => setMode('here')}>
              <strong>Merge here</strong>
              <span>Test the merged result, then move {plan.baseBranch} on this machine.</span>
            </button>
          </div>
        )}

        {plan?.ok && mode === 'pr' && (
          <>
            {prReady && !prReady.ok && <div className="modal-warning">{prReady.reason}</div>}
            {opened ? (
              <div className="ld-opened">
                <strong>Pull request open</strong>
                <a href={opened} target="_blank" rel="noreferrer">
                  {opened}
                </a>
              </div>
            ) : (
              <>
                <div className="rdlg-plan">
                  <h4>What happens</h4>
                  <ol className="ld-steps">
                    <li>
                      <strong>Push</strong> <code>{target.branch}</code> to <code>{prReady?.ok ? prReady.remote : 'origin'}</code>.
                    </li>
                    <li>
                      <strong>Open a pull request</strong> into <code>{plan.baseBranch}</code> with the title and receipt below. Your branch protection, CI and
                      reviewers take it from there.
                    </li>
                  </ol>
                  <p className="rd-note">Nothing local changes: no checkout, no merge. If a pull request is already open for this branch, you get that one.</p>
                </div>
                <label className="modal-field">
                  Title
                  <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
                </label>
                <ReceiptField body={body} onChange={setBody} />
              </>
            )}
          </>
        )}

        {plan?.ok && mode === 'here' && (
          <>
            <div className="rdlg-plan">
              <h4>What happens, in order</h4>
              <ol className="ld-steps">
                <li>
                  <strong>Merge</strong> it into a scratch copy of <code>{plan.baseBranch}</code>.{' '}
                  {resolve ? `What git cannot combine by itself, an agent settles; what it settles is kept, so trying again never starts over (up to ${formatUsd(MONEY.mergeUsd)}, usually far less).` : 'If it conflicts, shipping stops and nothing changes.'}
                </li>
                <li>
                  <strong>Test the merged result</strong>
                  {tests ? (
                    <>
                      {' '}
                      by running <code>{tests}</code> there, once. This is what actually lands, and it catches two good changes that break each other.
                    </>
                  ) : (
                    ' is skipped: no test command is set.'
                  )}
                  {tests && resolve
                    ? ` If it fails, an agent works out whether the code or an out-of-date test is wrong, fixes it in the scratch copy, and it is tested again (up to 2 repairs, up to ${formatUsd(MONEY.repairUsd)} each).`
                    : tests
                      ? ' If it fails, shipping stops and nothing changes.'
                      : ''}
                </li>
                <li>
                  <strong>Ship</strong>: only now does <code>{plan.baseBranch}</code> move.{' '}
                  {plan.baseCheckedOutAt ? 'It is checked out in your project, so your files update with it.' : 'It is not checked out anywhere, so none of your files change.'}
                </li>
              </ol>
              <p className="rd-note">If any step fails, {plan.baseBranch} is left exactly as it is now.</p>
            </div>

            {plan.baseHasUncommittedChanges && (
              <div className="modal-warning">
                You have uncommitted changes on {plan.baseBranch}. They are left as they are; only if this work changes the same files does it stop at the last step, and say which.
              </div>
            )}

            <label className="modal-field">
              Test command
              <input value={testCommand} onChange={(e) => setTestCommand(e.target.value)} placeholder="e.g. npm test (leave empty to ship without tests)" />
            </label>
            <p className="rd-note ld-hint">
              {plan.testSource ? `Detected from ${plan.testSource}. ` : 'Nothing detected for this project. '}
              It runs on your machine.
            </p>
            {!tests && <div className="modal-warning">No tests: this lands unverified. The Test stages will show as skipped.</div>}

            <label className="insp-check ld-check">
              <input type="checkbox" checked={resolve} onChange={(e) => setResolve(e.target.checked)} />
              Let an agent resolve merge conflicts and repair failing tests
            </label>
          </>
        )}

        {error && <div className="modal-error">{error}</div>}

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {opened ? 'Done' : 'Cancel'}
          </button>
          {mode === 'pr' ? (
            !opened && (
              <button type="button" className="btn btn-primary" disabled={busy || !plan?.ok || !prReady?.ok || !title.trim()} onClick={() => void openPr()}>
                {busy ? 'Pushing…' : 'Open pull request'}
              </button>
            )
          ) : (
            <button type="button" className="btn btn-primary" disabled={busy || !plan?.ok || mode === null} onClick={() => void go()}>
              {busy ? 'Starting…' : 'Ship it'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * The pull request's description, shown as the receipt it is: what was asked, and a row per fact. The Markdown
 * behind it is one click away, and shows by itself once it no longer reads as a receipt.
 */
function ReceiptField({ body, onChange }: { body: string; onChange: (next: string) => void }): JSX.Element {
  const [raw, setRaw] = useState(false)
  const r = readReceipt(body)
  if (raw || r.rows.length === 0)
    return (
      <label className="modal-field">
        Description
        <textarea rows={8} className="ld-body" value={body} onChange={(e) => onChange(e.target.value)} />
      </label>
    )
  return (
    <div className="modal-field ld-receipt">
      <span className="ld-receipt-head">
        Description
        <button type="button" className="ld-edit" onClick={() => setRaw(true)}>
          <Icon name="pencil" size={11} /> Edit
        </button>
      </span>
      <div className="ld-card">
        {r.asked && <p className="ld-asked">{r.asked}</p>}
        <dl>
          {r.rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}
