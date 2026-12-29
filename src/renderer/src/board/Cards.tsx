import { useEffect, useRef, useState, type JSX, type SyntheticEvent } from 'react'
import { pendingWork, type TaskPart, type Verification, type WorkItem } from '../../../shared/board'
import { LAND_FLOW, PLAN_TASK_FLOW, PLAN_FLOW } from '../../../shared/flows/patterns'
import { formatUsd, isActive } from '../../../shared/flows/runs'
import { Icon, type IconName } from '../components/Icon'
import { PipBadge, type PipState, type PipTone } from '../components/Pip'
import { colorFor, formatAgo } from '../lib/agentColor'
import { ResumeButton } from '../runs/RunDetail'
import { PipelineStrip } from './PipelineStrip'

/** Everything a card can ask the Board to do. Cards stay dumb; the Board owns
 *  dialogs and IPC. */
export interface BoardActions {
  select: (id: string) => void
  dismiss: (runId: string) => void
  editFlow: (item: WorkItem) => void
  /** Start the same flow again with the same inputs (through the run confirmation). */
  rerun: (item: WorkItem) => void
  openSession: (sessionId: string) => void
  stopOrRemove: (item: WorkItem) => void
  /** Opens the "land this branch" dialog. */
  land: (item: WorkItem) => void
  /** Commit a session's uncommitted files and land them. */
  landWork: (item: WorkItem) => void
  stopRun: (runId: string) => void
  /** Open the Agents screen on a session: watch it, steer it. */
  watch: (sessionId: string) => void
  /** Open the project's plan map. */
  openPlan: (projectId: string) => void
  /** Open the plan map with the project's app running next to it, to look at what was built. */
  tryApp: (projectId: string) => void
  /** Opens New task for this project, as something the person wants: a new goal, with the task that builds it. */
  addWant: (projectId: string) => void
}

/** The session to watch for this card: its own while open, or the step a running flow is on. */
export function liveSessionOf(item: WorkItem): string | undefined {
  if (item.session && (item.session.live || item.session.working)) return item.session.sessionId
  const run = item.landRun && isActive(item.landRun.status) ? item.landRun : item.run
  if (run && isActive(run.status) && run.currentNodeId) return run.nodes[run.currentNodeId]?.sessionId
  return undefined
}

interface CardProps {
  item: WorkItem
  selected: boolean
  projectName: string | null
  actions: BoardActions
  /** A pull request opened for this card's branch. */
  pr?: { url: string; number: number | null }
}

export function VerifyBadge({ v }: { v: Verification }): JSX.Element {
  if (v.state === 'verified') {
    return (
      <span className="vfy vfy-ok" title={`A gate proved this: ${v.by}`}>
        <Icon name="shield" size={12} /> Verified
      </span>
    )
  }
  if (v.state === 'failed') {
    return (
      <span className="vfy vfy-bad" title={`The gate "${v.by}" failed on this branch`}>
        <Icon name="alert" size={12} /> Gate failed
      </span>
    )
  }
  return (
    <span className="vfy vfy-none" title="No gate has checked this work. It may be fine; nothing has shown that it is.">
      Unverified
    </span>
  )
}

/** What a task is made of, as the small tags shown in its drawer. */
export const PART_LABEL: Record<TaskPart['kind'], string> = { session: 'Session', flow: 'Flow', branch: 'Branch', landing: 'Shipping' }

export function PartTags({ parts }: { parts: TaskPart[] }): JSX.Element {
  return (
    <span className="fc-parts">
      {parts.map((p, i) => (
        <span key={i} className={`fc-part fc-part-${p.kind}`} title={p.label}>
          {PART_LABEL[p.kind]}
        </span>
      ))}
    </span>
  )
}

/** A finished session that left uncommitted files behind: the one case where the next step is "commit, then land". */
export function canCommitAndLand(item: WorkItem): boolean {
  const s = item.session
  return Boolean(s && !s.working && !s.needsInput && s.dirtyFiles > 0)
}

/** How long Pip celebrates a landing on the board. */
const CELEBRATE_MS = 15 * 60 * 1000

/** Which animation Pip plays for a card, and the colour of its ring. */
export function pipOf(item: WorkItem, now = Date.now()): { state: PipState; tone: PipTone } {
  const run = item.run ?? item.landRun
  if (item.lane === 'planned') return item.planTask?.status === 'blocked' ? { state: 'failed', tone: 'failed' } : { state: 'idle', tone: 'done' }
  if (item.lane === 'needs') {
    const broke = [item.run, item.landRun].some((r) => r && (r.status === 'failed' || r.status === 'budget'))
    return broke ? { state: 'failed', tone: 'failed' } : { state: 'waiting', tone: 'needs' }
  }
  if (item.lane === 'running') {
    // Past building: a gate, the reviewer, a merge or a landing is looking the work over.
    const at = run?.blueprint.nodes.find((n) => n.id === run.currentNodeId)
    const checking = at && at.kind !== 'agent' && at.kind !== 'trigger'
    return { state: checking ? 'review' : 'working', tone: 'running' }
  }
  if (item.lane === 'ready') return { state: 'review', tone: 'ready' }
  const landing = item.landRun ?? (item.run?.flowSlug === LAND_FLOW ? item.run : undefined)
  if (landing?.status === 'passed' && now - (landing.endedAt ?? 0) < CELEBRATE_MS) return { state: 'jumping', tone: 'ready' }
  return { state: 'idle', tone: 'done' }
}

/** Who the card is: Pip, the agent, doing what the card is doing. A resting Pip waves when you hover it. */
export function Avatar({ item, size = 34, hovered }: { item: WorkItem; size?: number; hovered?: boolean }): JSX.Element {
  const { state, tone } = pipOf(item)
  const key = item.session?.sessionId ?? item.run?.runId ?? item.branch?.branch ?? item.id
  const resting = state === 'idle' || state === 'review'
  return <PipBadge state={hovered && resting ? 'waving' : state} tone={tone} size={size} crew={colorFor(key).body} dim={item.lane === 'done' && state === 'idle'} />
}

export type Tone = 'needs' | 'bad' | 'run' | 'ok' | 'muted'

/** The one line a card says about itself: the most useful fact for its lane. */
/** How a finished goal check came out, in one line. */
export function lookSignal(r: { total: number; pass: number; fail: number }): { tone: Tone; icon: IconName; text: string } {
  if (r.pass === r.total) return { tone: 'ok', icon: 'shield', text: r.total === 1 ? 'It passes' : `All ${r.total} pass` }
  if (r.fail) return { tone: 'bad', icon: 'x', text: `${r.fail} of ${r.total} failed` }
  return { tone: 'muted', icon: 'eye', text: `${r.pass} of ${r.total} pass, the rest unsure` }
}

export function signalOf(item: WorkItem): { tone: Tone; icon: IconName; text: string } {
  const run = item.run
  const s = item.session
  if (item.lane === 'planned') {
    // A task paused mid-build: its work is kept, and Continue picks it up.
    if (run?.status === 'interrupted') return { tone: 'muted', icon: 'pause', text: 'Paused. Continue the plan to pick it up.' }
    const blocked = item.planTask?.status === 'blocked'
    return { tone: blocked ? 'bad' : 'muted', icon: blocked ? 'alert' : 'clock', text: item.planTask?.reason ?? 'Next up' }
  }
  if (item.lane === 'needs') {
    const text = item.reasons[0] ?? item.subtitle
    if (text.startsWith('Question: ')) return { tone: 'needs', icon: 'user', text: `Asks: ${text.slice('Question: '.length)}` }
    if (run?.status === 'awaiting' || item.landRun?.status === 'awaiting') return { tone: 'needs', icon: 'pause', text: text.replace(/^Approval needed[^:]*:\s*/, 'Approve: ') }
    if (s?.needsInput) return { tone: 'needs', icon: 'user', text: s.waitingFor ? `Waiting for you: ${s.waitingFor}` : 'Waiting for your input' }
    if (run?.status === 'interrupted') return { tone: 'needs', icon: 'pause', text: 'Interrupted. Resume to pick up where it stopped.' }
    return { tone: 'bad', icon: 'alert', text: text.replace(/^(Failed|Hit its budget|Shipping stopped|Landing stopped):\s*/, '') }
  }
  if (item.lane === 'running') {
    if (s?.working && !item.landRun) return { tone: 'run', icon: 'code', text: s.status || 'Working' }
    return { tone: 'run', icon: 'clock', text: item.subtitle.replace(/^Step:\s*/, '') }
  }
  if (item.lane === 'ready') {
    if (item.reasons[0]) return { tone: 'needs', icon: 'retry', text: item.reasons[0].replace(/^Shipping stopped:\s*/, 'Did not ship: ') }
    if (canCommitAndLand(item) || (s && pendingWork(s) && !item.branch)) return { tone: 'muted', icon: 'file', text: pendingWork(s!) }
    const v = item.verification ?? { state: 'unverified' as const }
    const commits = item.branch ? `${item.branch.ahead} commit${item.branch.ahead === 1 ? '' : 's'}` : ''
    if (v.state === 'verified') return { tone: 'ok', icon: 'shield', text: ['Verified', commits].filter(Boolean).join(' · ') }
    if (v.state === 'failed') return { tone: 'bad', icon: 'alert', text: [`Failed at ${v.by}`, commits].filter(Boolean).join(' · ') }
    return { tone: 'muted', icon: 'branch', text: ['Unverified', commits].filter(Boolean).join(' · ') }
  }
  const result = item.look?.result
  if (result) return lookSignal(result)
  const landing = item.landRun ?? (run?.flowSlug === LAND_FLOW ? run : undefined)
  if (landing?.status === 'passed') return { tone: 'ok', icon: 'flag', text: 'Shipped by Agent Ship' }
  // A failure you have already seen: quiet, but never a tick.
  if (run && (run.status === 'failed' || run.status === 'budget')) return { tone: 'muted', icon: 'x', text: item.subtitle }
  return { tone: 'muted', icon: 'check', text: s && !run ? s.task || 'Finished' : item.subtitle }
}

/** Dollars the task has cost through Agent Ship, and the limit it was held to. */
function spendOf(item: WorkItem): { spent: number; ceiling: number } | null {
  const runs = [item.run, item.landRun].filter((r): r is NonNullable<typeof r> => Boolean(r))
  const spent = runs.reduce((sum, r) => sum + r.spentUsd, 0)
  if (spent <= 0) return null
  return { spent, ceiling: runs.reduce((sum, r) => sum + r.ceilingUsd, 0) }
}

const stop = (e: SyntheticEvent): void => e.stopPropagation()

/** The single next step a card offers, if any. Everything else lives in the drawer. */
function primaryAction(item: WorkItem, actions: BoardActions): JSX.Element | null {
  const run = item.run
  const s = item.session
  const land = item.landRun
  // Nothing to decide yet, but something to watch.
  const watching = item.lane === 'running' ? liveSessionOf(item) : undefined
  const watch = watching ? <Btn icon="eye" label="Watch" onClick={() => actions.watch(watching)} /> : null
  if (item.kind === 'run' && run) {
    if (run.status === 'awaiting') return <Btn primary label={item.reasons[0]?.startsWith('Question: ') ? 'Answer' : 'Review'} onClick={() => actions.select(item.id)} />
    if (item.lane !== 'needs') return watch
    if (run.status === 'interrupted') return <ResumeButton runId={run.runId} className="btn btn-primary btn-sm" />
    if (run.flowSlug === PLAN_TASK_FLOW) return <Btn primary icon="list" label="Open plan" onClick={() => actions.openPlan(run.projectId)} />
    if (run.flowSlug !== LAND_FLOW && run.flowSlug !== PLAN_FLOW) return <Btn primary icon="retry" label="Run again" onClick={() => actions.rerun(item)} />
    return null
  }
  if (item.kind === 'plan') return item.lane === 'needs' ? <Btn primary icon="list" label="Open plan" onClick={() => actions.openPlan(item.projectId)} /> : null
  if (item.kind === 'session' && s) {
    if (s.needsInput) return <Btn primary icon="terminal" label="Open" onClick={() => actions.openSession(s.sessionId)} />
    if (canCommitAndLand(item)) return <Btn primary icon="flag" label="Commit & ship" onClick={() => actions.landWork(item)} />
    return watch
  }
  if (item.kind === 'branch' && item.branch) {
    if (land && isActive(land.status) && land.status !== 'awaiting') return <Btn icon="stop" label="Stop shipping" onClick={() => actions.stopRun(land.runId)} />
    if (land?.status === 'awaiting') return <Btn primary label="Review" onClick={() => actions.select(item.id)} />
    if ((item.lane === 'needs' || (item.lane === 'ready' && item.reasons.length)) && land) return <Btn primary icon="retry" label="Try again" onClick={() => actions.land(item)} />
    if (item.lane === 'ready') return <Btn primary icon="flag" label={item.verification?.state === 'failed' ? 'Ship anyway' : 'Ship'} onClick={() => actions.land(item)} />
  }
  return watch
}

function Btn({ label, icon, primary, onClick }: { label: string; icon?: IconName; primary?: boolean; onClick: () => void }): JSX.Element {
  return (
    <button type="button" className={`btn btn-sm${primary ? ' btn-primary' : ''}`} onClick={onClick}>
      {icon && <Icon name={icon} size={13} />}
      {label}
    </button>
  )
}

/** The run (flow or landing) a "dismiss" on this card would acknowledge. */
function dismissable(item: WorkItem): string | null {
  if (item.lane !== 'needs') return null
  const r = item.kind === 'run' ? item.run : item.landRun
  return r && (r.status === 'failed' || r.status === 'budget' || r.status === 'interrupted') ? r.runId : null
}

export function WorkCard({ item, selected, projectName, actions, pr }: CardProps): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState(false)
  // Keep a card picked from the keyboard in view, scrolling only its own lane:
  // scrollIntoView would also scroll the window, which is never meant to move.
  useEffect(() => {
    const card = ref.current
    const lane = card?.closest('.fl-cards')
    if (!selected || !card || !lane) return
    const c = card.getBoundingClientRect()
    const l = lane.getBoundingClientRect()
    if (c.top < l.top) lane.scrollBy({ top: c.top - l.top - 8, behavior: 'smooth' })
    else if (c.bottom > l.bottom) lane.scrollBy({ top: c.bottom - l.bottom + 8, behavior: 'smooth' })
  }, [selected])

  // A branch that is up for review says so, and its next step is the review.
  const inReview = Boolean(pr && item.lane === 'ready')
  const signal = inReview ? { tone: 'run' as Tone, icon: 'external' as IconName, text: `Pull request${pr!.number ? ` #${pr!.number}` : ''} open for review` } : signalOf(item)
  const spend = spendOf(item)
  const pressure = spend && spend.ceiling > 0 ? spend.spent / spend.ceiling : 0
  const dismiss = dismissable(item)
  const action = inReview ? <Btn primary icon="external" label="View PR" onClick={() => void window.open(pr!.url, '_blank')} /> : primaryAction(item, actions)
  // The playbook that did the work, when the title is what was asked of it.
  const playbook = item.run && !item.look && item.run.flowSlug !== LAND_FLOW && item.title !== item.run.blueprint.name ? item.run.blueprint.name : null

  return (
    <div
      ref={ref}
      // `fc-k-*` (not `fc-session` / `fc-branch`, which were once inner elements'
      // classes: sharing the name restyled whole cards as if they were that row).
      className={`fc fc-k-${item.kind} fc-lane-${item.lane}${selected ? ' fc-selected' : ''}`}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-card-id={item.id}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => actions.select(item.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          actions.select(item.id)
        }
      }}
    >
      <div className="fc-head">
        <Avatar item={item} hovered={hovered} />
        <div className="fc-heading">
          <strong className="fc-title" title={item.title}>
            {item.title}
          </strong>
          <span className="fc-meta">
            {projectName && <span className="fc-proj">{projectName}</span>}
            {playbook && !projectName && <span className="fc-playbook">{playbook}</span>}
            <span>{formatAgo(item.updatedAt)}</span>
          </span>
        </div>
        {spend && (
          <span
            className={`fc-cost${pressure > 0.8 ? ' fc-cost-hot' : ''}`}
            title={`${formatUsd(spend.spent)} spent of a ${formatUsd(spend.ceiling)} limit`}
          >
            {formatUsd(spend.spent)}
          </span>
        )}
        {dismiss && (
          <button
            type="button"
            className="fc-dismiss"
            title="Dismiss: you have seen it. The work stays, and can be tried again."
            aria-label="Dismiss"
            onClick={(e) => {
              stop(e)
              actions.dismiss(dismiss)
            }}
          >
            <Icon name="x" size={13} />
          </button>
        )}
      </div>

      {item.look ? (
        // A look at the app: the goals it checks, not a build track it never runs.
        <div className={`fc-look${item.lane === 'running' ? ' fc-look-live' : ''}`} aria-label="Goals it checks">
          <Icon name="eye" size={12} />
          {item.look.goals.length ? item.look.goals.slice(0, 10).map((g) => <span key={g} className="fc-look-goal">{g}</span>) : <span className="fc-look-goal">The whole app</span>}
          {item.look.goals.length > 10 && <span className="fc-look-more">+{item.look.goals.length - 10}</span>}
        </div>
      ) : (
        <PipelineStrip stages={item.pipeline} compact />
      )}

      <p className={`fc-signal fc-tone-${signal.tone}`} title={signal.text}>
        <Icon name={signal.icon} size={13} />
        <span>{signal.text}</span>
      </p>

      {action && (
        <div className="fc-actions" onClick={stop}>
          {action}
        </div>
      )}
    </div>
  )
}
