import { useEffect, useState, type JSX } from 'react'
import { parseGateOutput } from '../../../shared/flows/gateParse'
import { LAND_FLOW, PLAN_FLOW, PLAN_QA_FLOW, PLAN_TASK_FLOW } from '../../../shared/flows/patterns'
import { STAGE_LABEL, verificationOf, type StageId, type WorkItem } from '../../../shared/board'
import { formatUsd } from '../../../shared/flows/runs'
import { Icon } from '../components/Icon'
import { formatAgo, formatTokens } from '../lib/agentColor'
import { formatDuration, RunDetail } from '../runs/RunDetail'
import { Avatar, canCommitAndLand, liveSessionOf, PartTags, signalOf, VerifyBadge, type BoardActions } from './Cards'
import { PipelineStrip } from './PipelineStrip'

interface Props {
  item: WorkItem
  projectName: string
  projectPath: string
  baseBranch: string
  actions: BoardActions
  onRunOf: (branch: string) => void
  onClose: () => void
}

const KIND_OF_STAGE: Record<StageId, string> = { build: 'agent', test: 'gate', merge: 'merge', land: 'land' }
const STEP_GLYPH: Record<string, string> = { idle: '·', running: '●', passed: '✓', failed: '✕', awaiting: '⏸' }

/** The detail view for whatever is selected on the board: the receipt first,
 *  then everything behind it. */
export function Drawer({ item, projectName, projectPath, baseBranch, actions, onRunOf, onClose }: Props): JSX.Element {
  const signal = signalOf(item)
  const liveSession = liveSessionOf(item)
  return (
    <aside className="fl-drawer" aria-label="Details">
      <header className="fl-drawer-head">
        <Avatar item={item} size={40} />
        <div className="fl-drawer-title">
          <h3 title={item.title}>{item.title}</h3>
          <span className="fl-drawer-proj">
            {projectName} · {formatAgo(item.updatedAt)}
          </span>
        </div>
        {liveSession && (
          <button type="button" className="btn btn-sm" onClick={() => actions.watch(liveSession)} title="See what it is doing step by step, and steer it">
            <Icon name="eye" size={13} /> Watch
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close details" title="Close (Esc)">
          <Icon name="x" size={16} />
        </button>
      </header>

      <p className={`fl-drawer-signal fc-tone-${signal.tone}`}>
        <Icon name={signal.icon} size={14} />
        <span>{signal.text}</span>
      </p>

      <Setback item={item} actions={actions} />

      <Receipt item={item} />

      <PipelinePanel item={item} actions={actions} />

      {item.parts.length > 1 && (
        <div className="fl-drawer-parts">
          <PartTags parts={item.parts} />
        </div>
      )}

      {/* A branch's own flow is reached through "View the run that built it". */}
      {item.run && item.kind !== 'branch' && (
        <>
          {item.parts.length > 1 && <h4 className="rd-h fl-h-pad">Flow run</h4>}
          <RunDetail run={item.run} summarized={item.kind === 'run'} />
        </>
      )}

      {item.session && (
        <div className="rd">
          {item.parts.length > 1 && <h4 className="rd-h">Session</h4>}
          <dl className="fl-dl">
            <dt>State</dt>
            <dd>{item.session.live ? item.session.status || 'open' : `idle, ${formatAgo(item.session.lastActive)}`}</dd>
            <dt>Branch</dt>
            <dd>{item.session.branch ? <code>{item.session.branch}</code> : 'none'}</dd>
            <dt>Context</dt>
            <dd>{formatTokens(item.session.contextTokens)} used</dd>
            {item.session.task && (
              <>
                <dt>Last task</dt>
                <dd>{item.session.task}</dd>
              </>
            )}
          </dl>
          <p className="rd-note">Ad-hoc session: no spending limit or test gate. Start a task to get both.</p>
          <div className="rd-actions">
            {canCommitAndLand(item) && (
              <button type="button" className="btn btn-primary" onClick={() => actions.landWork(item)}>
                <Icon name="flag" size={14} /> Commit &amp; land…
              </button>
            )}
            <button type="button" className="btn" onClick={() => actions.openSession(item.session!.sessionId)}>
              <Icon name="terminal" size={14} /> Open in Claude Code
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => actions.stopOrRemove(item)}>
              {item.session.live && item.session.pid ? 'Stop' : 'Remove from board'}
            </button>
          </div>
        </div>
      )}

      {item.branch && (
        <>
          {item.parts.length > 1 && <h4 className="rd-h fl-h-pad">Branch</h4>}
          <BranchPanel item={item} projectPath={projectPath} baseBranch={baseBranch} actions={actions} onRunOf={onRunOf} />
          {item.landRun && (
            <>
              <h4 className="rd-h fl-h-pad">Shipping run</h4>
              <RunDetail run={item.landRun} />
            </>
          )}
        </>
      )}
    </aside>
  )
}

/**
 * A task that stopped short: what went wrong, in a line or a few failing tests, and the one thing to do next.
 * Trying again goes through the run confirmation, so nothing is spent without a yes.
 */
function Setback({ item, actions }: { item: WorkItem; actions: BoardActions }): JSX.Element | null {
  const run = item.run
  if (!run || !(run.status === 'failed' || run.status === 'budget')) return null
  // The last command check that failed says what broke, test by test.
  const failedGate = [...run.steps].reverse().find((s) => {
    const n = run.blueprint.nodes.find((x) => x.id === s.nodeId)
    return s.state === 'failed' && n?.kind === 'gate' && n.config.check === 'command' && s.detail
  })
  const parsed = failedGate?.detail ? parseGateOutput(failedGate.detail) : null
  const failures = parsed?.failures ?? []
  const fromPlan = run.flowSlug === PLAN_TASK_FLOW || run.flowSlug === PLAN_FLOW || run.flowSlug === PLAN_QA_FLOW
  const canRerun = run.flowSlug !== LAND_FLOW && run.flowSlug !== PLAN_FLOW
  return (
    <section className="sb" aria-label="What went wrong">
      {failures.length > 0 ? (
        <ul className="sb-fails">
          {failures.slice(0, 3).map((f, i) => (
            <li key={i} title={f.message || f.name}>
              <Icon name="x" size={12} />
              <code>{f.name}</code>
              {f.message && <span>{f.message}</span>}
            </li>
          ))}
          {failures.length > 3 && <li className="sb-more">and {failures.length - 3} more</li>}
        </ul>
      ) : (
        parsed?.summary && <p className="sb-line">{parsed.summary}</p>
      )}
      <div className="sb-actions">
        {fromPlan ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => actions.openPlan(run.projectId)}>
            <Icon name="list" size={13} /> Open it in the plan
          </button>
        ) : (
          canRerun && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => actions.rerun(item)} title="Runs it again from the start, after you confirm">
              <Icon name="retry" size={13} /> Try again
            </button>
          )
        )}
      </div>
    </section>
  )
}

/** The four numbers a lead asks about any piece of agent work. */
function Receipt({ item }: { item: WorkItem }): JSX.Element {
  const runs = [item.run, item.landRun].filter((r): r is NonNullable<typeof r> => Boolean(r))
  const spent = runs.reduce((s, r) => s + r.spentUsd, 0)
  const ceiling = runs.reduce((s, r) => s + r.ceilingUsd, 0)
  const started = runs.length ? Math.min(...runs.map((r) => r.startedAt)) : undefined
  const ended = runs.length && runs.every((r) => r.endedAt) ? Math.max(...runs.map((r) => r.endedAt!)) : undefined
  // A run's own card carries no verdict; its gates are the verdict.
  const v = item.verification ?? (item.run ? verificationOf(item.run) : { state: 'unverified' as const })
  const change = item.branch
    ? `${item.branch.ahead} commit${item.branch.ahead === 1 ? '' : 's'}`
    : item.session && item.session.dirtyFiles
      ? `${item.session.dirtyFiles} file${item.session.dirtyFiles === 1 ? '' : 's'}`
      : ''
  return (
    <dl className="rcpt">
      {runs.length > 0 && (
        <div>
          <dt>Cost</dt>
          <dd title={`${formatUsd(spent)} of a ${formatUsd(ceiling)} limit`}>
            {formatUsd(spent)}
            <span className="rcpt-sub">of {formatUsd(ceiling)}</span>
          </dd>
        </div>
      )}
      <div>
        <dt>Proof</dt>
        <dd>
          <VerifyBadge v={v} />
        </dd>
      </div>
      {/* Only what is known: an empty tile is noise. */}
      {change && (
        <div>
          <dt>Change</dt>
          <dd>{change}</dd>
        </div>
      )}
      {started && (ended ?? Date.now()) - started >= 1000 && (
        <div>
          <dt>Time</dt>
          <dd>{formatDuration((ended ?? Date.now()) - started)}</dd>
        </div>
      )}
    </dl>
  )
}

/**
 * The task's pipeline, and what is behind each stage. The strip is the same on
 * every card; here you can open a stage to see the real steps, sessions and
 * output that made it, even when they belong to different runs.
 */
function PipelinePanel({ item, actions }: { item: WorkItem; actions: BoardActions }): JSX.Element {
  const [stage, setStage] = useState<StageId | null>(null)
  const active = stage ? item.pipeline.find((s) => s.id === stage) : null

  // The run whose steps back the Test, Merge and Land stages.
  const source = item.landRun ?? item.run
  const nodes = source && stage ? source.blueprint.nodes.filter((n) => n.kind === KIND_OF_STAGE[stage]) : []
  const steps = source ? source.steps.filter((s) => nodes.some((n) => n.id === s.nodeId)) : []
  const nameOf = (id: string): string => {
    const n = source?.blueprint.nodes.find((x) => x.id === id)
    return n?.label || n?.kind || id
  }

  return (
    <section className="pp" aria-label="Pipeline" title={active ? undefined : 'Pick a stage to see what is behind it'}>
      <PipelineStrip stages={item.pipeline} selected={stage} onSelect={(id) => setStage((cur) => (cur === id ? null : id))} />
      {active && (
        <div className="pp-detail">
          <strong>{STAGE_LABEL[active.id]}</strong>
          <p>{active.note}</p>

          {active.id === 'build' && item.session && (
            <button type="button" className="btn btn-sm pp-btn" onClick={() => actions.openSession(item.session!.sessionId)}>
              <Icon name="terminal" size={13} /> Open the session
            </button>
          )}
          {active.id === 'build' &&
            item.authorSessions.map((s) => (
              <button type="button" key={s.sessionId} className="btn btn-sm pp-btn" onClick={() => actions.openSession(s.sessionId)}>
                <Icon name="terminal" size={13} /> Open “{s.name}”
              </button>
            ))}

          {active.id !== 'build' && steps.length === 0 && active.state !== 'skipped' && <p className="rd-note">Nothing has run for this stage yet.</p>}
          {active.id !== 'build' && (
            <ol className="rd-steps">
              {steps.map((s, i) => (
                <li key={i} className={`rd-step rd-step-${s.state}`}>
                  <div className="rd-step-head pp-step-head">
                    <span className="rd-glyph">{STEP_GLYPH[s.state] ?? '·'}</span>
                    <span className="rd-step-name">
                      {nameOf(s.nodeId)}
                      {s.attempt > 1 ? ` · attempt ${s.attempt}` : ''}
                    </span>
                    <span className="rd-step-meta">
                      {s.costUsd > 0 ? `${formatUsd(s.costUsd)} ` : ''}
                      {s.endedAt ? formatDuration(s.endedAt - s.startedAt) : ''}
                    </span>
                  </div>
                  {s.detail && <pre className="rd-out">{s.detail}</pre>}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  )
}

function BranchPanel({
  item,
  projectPath,
  baseBranch,
  actions,
  onRunOf
}: Pick<Props, 'item' | 'projectPath' | 'baseBranch' | 'actions' | 'onRunOf'>): JSX.Element {
  const b = item.branch!
  const [summary, setSummary] = useState<{ files: number; added: number; removed: number } | null>(null)

  useEffect(() => {
    setSummary(null)
    if (!baseBranch) return
    let live = true
    void window.agentShip.branchSummary(projectPath, baseBranch, b.branch).then((s) => live && setSummary(s))
    return () => {
      live = false
    }
  }, [projectPath, baseBranch, b.branch])

  const landing = item.landRun && item.landRun.status === 'running'
  return (
    <div className="rd">
      <dl className="fl-dl">
        <dt>Branch</dt>
        <dd>
          <code>{b.branch}</code>
        </dd>
        <dt>Into</dt>
        <dd>
          <code>{baseBranch || 'unknown'}</code>
        </dd>
        <dt>Changes</dt>
        <dd>
          {summary ? (
            <>
              {summary.files} file{summary.files === 1 ? '' : 's'} <span className="diff-add">+{summary.added}</span> <span className="diff-del">−{summary.removed}</span>
            </>
          ) : (
            '…'
          )}
        </dd>
        {item.authors.length > 0 && (
          <>
            <dt>By</dt>
            <dd>{item.authors.join(', ')}</dd>
          </>
        )}
        <dt>Latest</dt>
        <dd>
          {b.subject} <span className="rd-note">({formatAgo(b.lastCommitAt)})</span>
        </dd>
      </dl>
      {item.verification?.state === 'failed' && !landing && (
        <p className="rd-note">
          Its run stopped at “{item.verification.by}”, so it was never verified. Landing re-tests the merged result, but cannot fix a problem in the branch’s own setup.
        </p>
      )}
      <div className="rd-actions">
        {!landing && (
          <button type="button" className="btn btn-primary" onClick={() => actions.land(item)}>
            <Icon name="flag" size={14} />
            {item.lane === 'needs' || item.reasons.length ? 'Try shipping again…' : item.verification?.state === 'failed' ? 'Ship anyway…' : 'Ship…'}
          </button>
        )}
        {item.authors.some((a) => a.endsWith(' run')) && (
          <button type="button" className="btn" onClick={() => onRunOf(b.branch)}>
            View the run that built it
          </button>
        )}
      </div>
    </div>
  )
}
