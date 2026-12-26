import { useEffect, useState, type JSX } from 'react'
import { resolveForDisplay, summarizeRun, unrunnableReasons, usdCeiling } from '../../../shared/flows/blueprint'
import { MCP_CATALOG, type McpId } from '../../../shared/toolkit'
import { allowedMcp, DEFAULT_PRIVACY } from '../../../shared/privacy'
import { formatUsd } from '../../../shared/flows/runs'
import type { Blueprint } from '../../../shared/flows/schema'
import { useRuns } from './RunsProvider'
import { Icon, type IconName } from '../components/Icon'
import { Composer as TalkBox } from '../voice/Composer'
import { MONEY } from '../../../../config/limits'

/** What a run may spend unless the person says otherwise. */
const DEFAULT_LIMIT_USD = MONEY.defaultRunLimitUsd
const MIN_LIMIT_USD = MONEY.minRunLimitUsd

export interface RunTarget {
  projectId: string
  slug: string
  /** Pre-fills matching input fields; still editable, still requires Start. */
  initialInputs?: Record<string, string>
}

interface StepTile {
  icon: IconName
  label: string
  /** Two or three words. */
  tag: string
  /** The exact sentence, on hover. */
  full: string
  warn?: boolean
}

/** What will run, one tile per step, from the flow file on disk. */
function stepsOf(summary: ReturnType<typeof summarizeRun>, privacy: typeof DEFAULT_PRIVACY): StepTile[] {
  const out: StepTile[] = []
  for (const p of summary.parallel) {
    const then =
      p.strategy === 'best'
        ? 'a judge agent reads every passing branch and keeps the best; the other branches are deleted'
        : p.strategy === 'first'
          ? 'keeps the first to pass and stops the rest'
          : p.strategy === 'quorum'
            ? `continues once ${p.quorum} pass and stops the rest`
            : 'waits for all of them'
    out.push({ icon: 'split', label: p.label, tag: `${p.copies} copies`, full: `Runs ${p.copies} copies of ${p.steps.join(' → ') || 'its chain'} (at most 4 at a time, each in its own branch), then ${then}.` })
  }
  for (const a of summary.agents) {
    const tools = allowedMcp(a.mcp, privacy)
    const where = a.ownBranch ? ', in its own git branch (your checkout is untouched)' : a.inScratch ? ", in the merge step's scratch copy (your checkout is untouched)" : a.edits ? ', directly in the working directory it is given' : ''
    out.push({
      icon: a.edits ? 'pencil' : 'eye',
      label: a.label,
      tag: [a.edits ? (a.ownBranch ? 'edits a branch' : 'edits') : 'reads', a.model !== 'default' ? a.model : ''].filter(Boolean).join(' · '),
      full:
        `${a.edits ? 'Can modify files' : 'Read-only'}${where}${a.model !== 'default' ? ` · ${a.model}` : ''}.` +
        (a.brain ? " With Agent Ship's brain: test first, verify before done, ask when stuck, learn from mistakes; edits that switch tests off are refused." : '') +
        (tools.length ? ` Tools: ${tools.map((m) => MCP_CATALOG[m as McpId]?.label ?? m).join(', ')} (via npx, downloaded on first use).` : '')
    })
  }
  for (const g of summary.questionGates) out.push({ icon: 'user', label: g, tag: 'if it asks', full: 'Pauses only if the builder asks you a question; your answer goes back to it.' })
  for (const r of summary.reviewers)
    out.push({ icon: 'check', label: r.label, tag: `reviews · ${r.maxRetries}×`, full: `A separate, read-only agent${r.model !== 'default' ? ` (${r.model})` : ''} reviews the work before it merges; what it rejects goes back to the builder, up to ${r.maxRetries} time${r.maxRetries === 1 ? '' : 's'}.` })
  for (const c of summary.commands) out.push({ icon: 'terminal', label: c.label, tag: c.command || '(empty command)', full: `Runs ${c.command || '(empty command)'} on your machine.` })
  for (const m of summary.merges)
    out.push({ icon: 'merge', label: m.label, tag: `into ${m.base || '?'} · scratch`, full: `Merges the branch into ${m.base || '(no branch set)'} in a scratch copy${m.agentOnConflict ? '; an agent resolves conflicts if there are any' : ''}. Nothing in your checkout changes yet.` })
  for (const l of summary.lands) out.push({ icon: 'flag', label: l.label, tag: `moves ${l.base || '?'}`, full: `Moves your ${l.base || '(no branch set)'} branch to the result that was just tested. This changes your repository.`, warn: true })
  for (const g of summary.humanGates) out.push({ icon: 'pause', label: g, tag: 'waits for you', full: 'Pauses for your approval.' })
  for (const g of summary.agentGates)
    out.push({ icon: 'retry', label: g.label, tag: `up to ${g.maxRetries}×`, full: `An agent judges whether to continue, up to ${g.maxRetries} time${g.maxRetries === 1 ? '' : 's'} (its loop cap)${g.maxUsd !== null ? `, at most ${formatUsd(g.maxUsd)} each time` : ''}.` })
  return out
}

/** The last thing between a click and real spending. It states, from the file
 *  on disk, exactly what will execute; nothing here is a marketing summary. */
export function RunDialog({ target, onClose }: { target: RunTarget; onClose: () => void }): JSX.Element {
  const { start } = useRuns()
  const [bp, setBp] = useState<Blueprint | null>(null)
  const [project, setProject] = useState('')
  const [loadError, setLoadError] = useState('')
  const [inputs, setInputs] = useState<Record<string, string>>(target.initialInputs ?? {})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [limit, setLimit] = useState('')
  const [toolCheck, setToolCheck] = useState<{ tool: string; found: boolean } | null>(null)
  // The run leaves out Context7 when docs lookups are off (Settings, Privacy), so the list shown does too.
  const [privacy, setPrivacy] = useState(DEFAULT_PRIVACY)
  useEffect(() => {
    void window.agentShip.privacy().then(setPrivacy)
  }, [])

  useEffect(() => {
    void (async () => {
      const [flow, projects] = await Promise.all([
        window.agentShip.loadFlow(target.projectId, target.slug),
        window.agentShip.listProjects()
      ])
      setProject(projects.find((p) => p.id === target.projectId)?.name ?? '')
      if (flow.ok) setBp(flow.blueprint)
      else setLoadError(flow.error)
    })()
  }, [target])

  // The flow's own worst case is rarely what a person means to risk; start from a modest limit they can change.
  useEffect(() => {
    if (!bp || limit !== '') return
    const worst = usdCeiling(bp)
    if (worst) setLimit(String(Math.min(worst, DEFAULT_LIMIT_USD)))
  }, [bp, limit])

  // A flow that takes a `test` command: say so now if the program it starts is not installed.
  const testCommand = inputs.test ?? ''
  const hasTestInput = Boolean(bp?.inputs.some((i) => i.name === 'test'))
  useEffect(() => {
    if (!hasTestInput || !testCommand.trim()) return setToolCheck(null)
    const t = setTimeout(() => void window.agentShip.commandExists(testCommand).then(setToolCheck), 300)
    return () => clearTimeout(t)
  }, [hasTestInput, testCommand])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const reasons = bp ? unrunnableReasons(bp) : []
  const summary = bp ? summarizeRun(resolveForDisplay(bp, inputs)) : null
  const missing = bp?.inputs.find((i) => i.required && !(inputs[i.name] ?? '').trim())
  const worstCase = bp ? usdCeiling(bp) : null
  const limitUsd = Number(limit)
  const limitOk = Number.isFinite(limitUsd) && limitUsd >= MIN_LIMIT_USD
  const effectiveLimit = worstCase === null ? null : Math.min(worstCase, limitOk ? limitUsd : worstCase)

  async function go(): Promise<void> {
    setBusy(true)
    setError('')
    const r = await start(target.projectId, target.slug, inputs, limitOk ? limitUsd : undefined)
    setBusy(false)
    if (r.ok) onClose()
    else setError(r.error)
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box rdlg">
        <h3>Run {bp?.name ?? 'flow'}</h3>
        <div className="modal-subtitle">in {project || '…'}</div>

        {loadError && <div className="modal-error">{loadError}</div>}

        {bp && summary && (
          <>
            {/* Every step, at a glance; the exact sentence about each is on hover. What changes your repository is said in words. */}
            <ul className="rdlg-steps" aria-label="This run will">
              {stepsOf(summary, privacy).map((t, i) => (
                <li key={i} className={`rdlg-step${t.warn ? ' rdlg-step-warn' : ''}`} title={t.full}>
                  <Icon name={t.icon} size={15} />
                  <b>{t.label}</b>
                  <span>{t.tag}</span>
                </li>
              ))}
            </ul>
            {summary.lands.length > 0 ? (
              <p className="rdlg-safe rdlg-safe-warn">
                <Icon name="alert" size={13} /> Moves your <code>{summary.lands[0].base || 'base'}</code> branch to the tested result
              </p>
            ) : (
              <p className="rdlg-safe" title="Every edit happens in its own branch or a scratch copy.">
                <Icon name="shield" size={13} /> Your checkout is untouched{summary.merges.length === 0 ? ' · you land the result yourself' : ''}
              </p>
            )}

            {reasons.length > 0 ? (
              <div className="modal-error">
                <strong>Cannot run yet:</strong>
                <ul className="rdlg-reasons">
                  {reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <>
                {bp.inputs.map((input) => (
                  <label className="modal-field" key={input.name}>
                    {input.label || input.name}
                    {input.name === 'test' || input.name === 'base' ? (
                      <input value={inputs[input.name] ?? ''} spellCheck={false} onChange={(e) => setInputs((prev) => ({ ...prev, [input.name]: e.target.value }))} />
                    ) : (
                      <TalkBox
                        id={`run:${input.name}`}
                        rows={3}
                        value={inputs[input.name] ?? ''}
                        onChange={(next) => setInputs((prev) => ({ ...prev, [input.name]: typeof next === 'function' ? next(prev[input.name] ?? '') : next }))}
                        onSubmit={() => void go()}
                      />
                    )}
                    {input.name === 'test' && toolCheck && !toolCheck.found && (
                      <span className="modal-error">
                        &quot;{toolCheck.tool}&quot; was not found on this machine, so the tests cannot run. Install it, or change this command.
                      </span>
                    )}
                  </label>
                ))}
                {worstCase !== null && (
                  <label
                    className="rdlg-limit"
                    title={`Spends at most ${effectiveLimit !== null ? formatUsd(effectiveLimit) : 'what you set'}. A hard stop for the whole run: it ends, with whatever it has landed so far, once it has spent this much. The CLI checks it after each model call, so a step may go over by one call.`}
                  >
                    <Icon name="receipt" size={14} /> Stops at <span className="rdlg-usd">$</span>
                    <input type="number" min={MIN_LIMIT_USD} step="0.5" value={limit} onChange={(e) => setLimit(e.target.value)} aria-label="Stop the run after spending (USD)" />
                  </label>
                )}
              </>
            )}
          </>
        )}

        {error && <div className="modal-error">{error}</div>}

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !bp || reasons.length > 0 || Boolean(missing) || (worstCase !== null && !limitOk)}
            onClick={() => void go()}
          >
            {busy ? 'Starting…' : 'Start run'}
          </button>
        </div>
      </div>
    </div>
  )
}
