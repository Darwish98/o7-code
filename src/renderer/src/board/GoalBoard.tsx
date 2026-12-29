import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { ask } from '../components/Confirm'
import { GOAL_STAGES, deriveGoalBoard, isYourCall, reorderByGoals, rowStage, type GoalBoardModel, type GoalChip, type GoalProof, type GoalRow, type GoalStage, type GoalState } from '../../../shared/plan/goalBoard'
import { goalsOf, goalSummary } from '../../../shared/plan/goals'
import { guessStats, openGuesses, type OpenGuess } from '../../../shared/plan/guesses'
import { fixStats } from '../../../shared/plan/mode'
import { parsePlan } from '../../../shared/plan/planGraph'
import type { WorkItem } from '../../../shared/board'
import type { PlanRunState } from '../../../shared/plan/planRun'
import { Icon, type IconName } from '../components/Icon'
import type { Room } from '../types'
import { liveSessionOf, lookSignal, type BoardActions } from './Cards'
import { formatAgo } from '../lib/agentColor'

interface Docs {
  overview: string
  direction: string
  plan: string | null
}

/** Whatever covers the board: its keys stay out of the way then. */
export const COVERS = '.modal, .pm, .ps, .pv, .lh'

const STAGE_TITLE: Record<GoalStage, string> = { planned: 'Planned', building: 'Building', ready: 'Ready to ship', landed: 'Shipped' }

const STATE_META: Record<GoalState, { icon: IconName; label: string }> = {
  needs: { icon: 'alert', label: 'Needs you' },
  building: { icon: 'play', label: 'Being built' },
  built: { icon: 'check', label: 'Built' },
  planned: { icon: 'clock', label: 'Planned' },
  uncovered: { icon: 'alert', label: 'Nothing in the plan delivers this' }
}

const PROOF_META: Record<Exclude<GoalProof, 'none'>, { icon: IconName; label: string; tone: string }> = {
  proven: { icon: 'shield', label: 'Works', tone: 'ok' },
  failed: { icon: 'x', label: 'Did not work', tone: 'bad' },
  stale: { icon: 'retry', label: 'Check again', tone: 'muted' },
  unchecked: { icon: 'clock', label: 'Not checked yet', tone: 'muted' },
  judge: { icon: 'eye', label: 'Your call', tone: 'muted' },
  tests: { icon: 'check', label: 'Tests pass', tone: 'ok' },
  checking: { icon: 'eye', label: 'Checking…', tone: 'run' }
}

/**
 * What "not checked" means for this run: built and its tests passed, but no agent has tried it in the running app
 * against the person's words yet. Says when that happens, if it will.
 */
function uncheckedNote(run: PlanRunState | undefined): { label: string; title: string } {
  const tests = 'Built, and its tests pass. '
  if (run?.checkGoals && run.status !== 'finished') return { label: 'Checked next', title: `${tests}An agent tries it in the running app against your words next.` }
  if (run && run.afterBuild !== 'off' && run.status !== 'finished')
    return { label: 'Checked at the end', title: `${tests}Once every task has shipped, an agent tries the app against your words and checks each goal.` }
  return { label: 'Not checked', title: `${tests}No agent has tried it against your words in the running app. Try it yourself to see it.` }
}

/** Tasks a run has started or finished: they stay where they are when goals are reordered or dropped. */
const startedIn = (run: PlanRunState | undefined): Set<string> => new Set((run?.tasks ?? []).filter((t) => ['running', 'landing', 'landed'].includes(t.status)).map((t) => t.id))

export function GoalBoard({
  rooms,
  items,
  plans,
  focused,
  query,
  actions,
  changed,
  show
}: {
  /** The projects shown: one when a project is picked, every project otherwise. */
  rooms: Room[]
  items: readonly WorkItem[]
  plans: readonly PlanRunState[]
  focused: boolean
  query: string
  actions: BoardActions
  /** Goes up when a plan was changed elsewhere (New task), to read it again. */
  changed?: number
  /** A goal asked for from the rail: opened and brought into view. */
  show?: { projectId: string; goal: string; nonce: number } | null
}): JSX.Element {
  const [docs, setDocs] = useState<Map<string, Docs>>(new Map())
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<string | null>(null)
  /** The First version group, folded or open by the person's own click (per project). Unset: decided by what is in it. */
  const [groups, setGroups] = useState<Map<string, boolean>>(new Map())
  const [error, setError] = useState('')

  const load = useCallback(async (ids: readonly string[]) => {
    const got = await Promise.all(
      ids.map(async (id) => {
        const [d, p] = await Promise.all([window.agentShip.readPlanDocs(id).catch(() => null), window.agentShip.readPlan(id).catch(() => null)])
        return [id, { overview: d?.overview ?? '', direction: d?.direction ?? '', plan: p?.text ?? null }] as const
      })
    )
    setDocs((prev) => {
      const next = new Map(prev)
      for (const [id, d] of got) next.set(id, d)
      return next
    })
  }, [])

  // The plan changes as tasks land (builders tick them) and as it grows: look again when the run moves.
  const roomKey = rooms.map((r) => r.id).join('|')
  const runKey = plans.map((p) => `${p.projectId}:${p.status}:${p.tasks.length}:${p.tasks.filter((t) => t.status === 'landed').length}`).join('|')
  useEffect(() => {
    void load(roomKey.split('|').filter(Boolean))
  }, [roomKey, runKey, changed, load])

  // j / k (or the arrows) move between goal rows; Enter opens the one in focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey || !['j', 'k', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
      if (document.querySelector(COVERS)) return
      const rows = [...document.querySelectorAll<HTMLButtonElement>('.gb .gb-goal-text')]
      if (!rows.length) return
      e.preventDefault()
      const at = rows.indexOf(document.activeElement as HTMLButtonElement)
      const step = e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1
      const next = rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + step))]
      next.focus()
      next.scrollIntoView({ block: 'nearest' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const boards = useMemo(() => {
    const out: { room: Room; model: GoalBoardModel; docs: Docs | undefined; run: PlanRunState | undefined; guesses: OpenGuess[] }[] = []
    for (const room of rooms) {
      const d = docs.get(room.id)
      const run = plans.find((p) => p.projectId === room.id)
      const tasks = d?.plan ? parsePlan(d.plan) : []
      const model = deriveGoalBoard({
        goals: d ? goalsOf(d.overview, d.direction) : [],
        tasks,
        run,
        items: items.filter((i) => i.projectId === room.id),
        checks: run?.qa?.checks,
        checkedLanded: run?.qa?.checkedLanded
      })
      // A guess shows on its task's goal row; a goal without a row (dropped) leaves it with other work.
      const guesses = openGuesses(run?.tasks ?? [], tasks).map((g) => (model.rows.some((r) => r.slot === g.slot) ? g : { ...g, slot: 'other' }))
      out.push({ room, model, docs: d, run, guesses })
    }
    // Whatever needs you comes first, then what is being built.
    return out.sort((a, b) => b.model.needs - a.model.needs || b.model.building - a.model.building || a.room.name.localeCompare(b.room.name))
  }, [rooms, docs, plans, items])

  const q = query.trim().toLowerCase()
  const matches = (row: GoalRow): boolean =>
    !q || row.title.toLowerCase().includes(q) || Boolean(row.goal?.text.toLowerCase().includes(q)) || row.chips.some((c) => c.title.toLowerCase().includes(q))

  const waiting = boards.flatMap((b) => b.model.rows.flatMap((r) => r.chips.filter((c) => c.needsYou).map((c) => ({ room: b.room, row: r, chip: c }))))
  // Never blocking: the builders' guesses, and built taste only the person can judge.
  const settle = boards.flatMap((b) => [
    ...b.guesses.map((g) => ({ room: b.room, slot: g.slot, key: `g:${g.key}:${g.index}`, what: `${g.guess.decision}: ${g.guess.chosen}?`, where: b.model.rows.find((r) => r.slot === g.slot)?.title ?? 'Other work', guess: true })),
    ...b.model.rows
      .filter(isYourCall)
      .map((r) =>
        r.proof === 'judge'
          ? { room: b.room, slot: r.slot, key: `j:${r.slot}`, what: `Look at it: ${r.title}`, where: 'Taste: you judge', guess: false }
          : { room: b.room, slot: r.slot, key: `f:${r.slot}`, what: `Check failed: ${r.saw ?? r.title}`, where: r.title, guess: false }
      )
  ])
  const live = boards.flatMap((b) => b.model.rows.flatMap((r) => r.chips.flatMap((c) => (c.item && c.stage === 'building' ? [liveSessionOf(c.item)].filter((s): s is string => Boolean(s)) : []))))

  const openChip = (projectId: string, chip: GoalChip): void => {
    if (chip.item) actions.select(chip.item.id)
    else actions.openPlan(projectId)
  }

  async function move(b: (typeof boards)[number], from: string, to: string): Promise<void> {
    if (!b.docs?.plan || from === to) return
    const order = b.model.rows.filter((r) => r.goal).map((r) => r.slot)
    const without = order.filter((s) => s !== from)
    without.splice(without.indexOf(to), 0, from)
    const r = reorderByGoals(b.docs.plan, without, startedIn(b.run))
    setError('')
    if (r.changed) {
      const saved = await window.agentShip.writePlan(b.room.id, r.text)
      if (!saved.ok) return setError(saved.error ?? 'The plan could not be saved.')
    }
    // Work that something earlier needs, or that has started, cannot move: say so rather than doing nothing.
    const after = deriveGoalBoard({ goals: goalsOf(b.docs.overview, b.docs.direction), tasks: parsePlan(r.text), run: b.run, items: [] })
    const placed = after.rows.filter((x) => x.goal).map((x) => x.slot)
    if (placed.indexOf(from) > placed.indexOf(to)) {
      const name = b.model.rows.find((x) => x.slot === from)?.title ?? from
      setError(`"${name}" can only move as far as its tasks allow: work they need, or work already started, stays first.`)
    }
    await load([b.room.id])
  }

  /** A built taste goal, looked at: kept as it is, or changed in the person's words. */
  async function judge(b: (typeof boards)[number], row: GoalRow, keep: boolean, words = ''): Promise<string | null> {
    if (!row.goal) return null
    setError('')
    const r = await window.agentShip.judgeGoal(b.room.id, row.goal.id, keep, words)
    await load([b.room.id])
    return r.ok ? null : r.error
  }

  /** Opens a goal's row and brings it into view. */
  function reveal(roomId: string, slot: string): void {
    setFolded((prev) => {
      const next = new Set(prev)
      next.delete(roomId)
      return next
    })
    setGroups((prev) => new Map(prev).set(roomId, true))
    setOpen(`${roomId}:${slot}`)
    setTimeout(() => document.getElementById(rowId(roomId, slot))?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50)
  }

  const shown = useRef(0)
  useEffect(() => {
    if (!show || shown.current === show.nonce || !docs.has(show.projectId)) return
    shown.current = show.nonce
    reveal(show.projectId, show.goal)
  }, [show, docs])

  async function settleOne(b: (typeof boards)[number], g: OpenGuess, choice: string): Promise<string | null> {
    setError('')
    const r = await window.agentShip.settleGuess(b.room.id, g.key, g.index, choice)
    await load([b.room.id])
    return r.ok ? null : r.error
  }

  async function drop(b: (typeof boards)[number], row: GoalRow): Promise<void> {
    if (!row.goal || !b.docs?.plan) return
    const tasks = parsePlan(b.docs.plan)
    const started = startedIn(b.run)
    const leaving = row.chips.filter((c) => c.taskId && !c.via && !started.has(c.taskId) && !tasks.find((t) => t.id === c.taskId)?.done).length
    const what = leaving === 1 ? 'Its task that has not started leaves the plan. ' : leaving ? `Its ${leaving} tasks that have not started leave the plan. ` : ''
    if (!(await ask({ title: `Drop "${row.title}"?`, body: `${what}Built work stays, and the goal stays in the plan documents, struck through.`, ok: 'Drop it', danger: true }))) return
    setError('')
    const r = await window.agentShip.dropGoal(b.room.id, row.goal.id)
    if (!r.ok) setError(r.error)
    await load([b.room.id])
  }

  return (
    <div className="gb">
      <div className="gb-top">
        {waiting.length > 0 ? (
          <div className="gb-waiting" role="region" aria-label="Needs you">
            <span className="gb-waiting-head">
              <Icon name="alert" size={14} /> Needs you · {waiting.length}
            </span>
            {waiting.map(({ room, row, chip }) => (
              <button key={`${room.id}:${chip.key}`} type="button" className="gb-ask" onClick={() => openChip(room.id, chip)} title={chip.reason ?? chip.title}>
                <span className="gb-ask-what">{chip.reason ?? chip.title}</span>
                <span className="gb-ask-where">
                  {focused ? '' : `${room.name} · `}
                  {row.title}
                </span>
              </button>
            ))}
          </div>
        ) : null}
        {settle.length > 0 && (
          <div className="gb-settle" role="region" aria-label="Your call">
            <span className="gb-settle-head" title="Decisions the builders made on their own, and taste only you can judge. The build does not wait for them.">
              ? Your call · {settle.length}
            </span>
            {settle.map((s) => (
              <button key={`${s.room.id}:${s.key}`} type="button" className="gb-ask gb-ask-q" onClick={() => reveal(s.room.id, s.slot)} title={s.what}>
                <span className="gb-ask-what">{s.what}</span>
                <span className="gb-ask-where">
                  {focused ? '' : `${s.room.name} · `}
                  {s.where}
                </span>
              </button>
            ))}
          </div>
        )}
        {!focused && live.length > 0 && (
          <button type="button" className="gb-live" onClick={() => actions.watch(live[0])} title="See what each agent is doing right now">
            <span className="gb-dot" /> Watch {live.length} agent{live.length === 1 ? '' : 's'} at work
          </button>
        )}
      </div>
      {error && (
        <p className="gb-error" role="alert">
          {error}
        </p>
      )}

      {boards.map((b) => {
        const isFolded = !focused && folded.has(b.room.id)
        // Every goal has its own row, always: nothing the person asked for is folded away.
        const rows = b.model.rows.filter((r) => matches(r))
        const stats = guessStats(b.run?.tasks ?? [])
        const fixed = fixStats(b.run?.fixTries, b.run?.qa?.checks)
        const summary = [
          b.model.goals ? `${b.model.built} of ${b.model.goals} built` : '',
          b.model.proven ? `${b.model.proven} work` : '',
          stats.guesses
            ? `${stats.guesses} guess${stats.guesses === 1 ? '' : 'es'}${stats.fromPicks ? `, ${stats.fromPicks} from your picks` : ''}${stats.changed ? `, ${stats.changed} changed` : ''}`
            : '',
          fixed.goals ? `${fixed.goals} goal${fixed.goals === 1 ? '' : 's'} got fixes, ${fixed.passed} now pass${fixed.passed === 1 ? 'es' : ''}` : '',
          // What needs you is said once, at the top of the board.
          !focused && b.model.needs ? `${b.model.needs} need${b.model.needs === 1 ? 's' : ''} you` : ''
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <section key={b.room.id} className="gb-proj" aria-label={b.room.name}>
            {!focused && (
              <header className="gb-proj-head">
                <button
                  type="button"
                  className="gb-fold"
                  aria-expanded={!isFolded}
                  onClick={() =>
                    setFolded((prev) => {
                      const next = new Set(prev)
                      if (next.has(b.room.id)) next.delete(b.room.id)
                      else next.add(b.room.id)
                      return next
                    })
                  }
                >
                  <Icon name="chevron" size={14} className={isFolded ? '' : 'gb-fold-open'} />
                  <strong>{b.room.name}</strong>
                </button>
                <span className={`gb-proj-sum${b.model.needs ? ' gb-proj-sum-needs' : ''}`}>{summary}</span>
                <LastCheck items={items} projectId={b.room.id} run={b.run} onOpen={actions.select} />
                <CheckGoals run={b.run} projectId={b.room.id} onError={setError} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => actions.openPlan(b.room.id)}>
                  <Icon name="list" size={13} /> Plan
                </button>
              </header>
            )}
            {focused && (summary || b.run || live.length > 0) && (
              <header className="gb-proj-head gb-proj-head-one">
                <span className={`gb-proj-sum${b.model.needs ? ' gb-proj-sum-needs' : ''}`}>{summary}</span>
                {live.length > 0 && (
                  <button type="button" className="gb-live" onClick={() => actions.watch(live[0])} title="See what each agent is doing right now">
                    <span className="gb-dot" /> Watch {live.length} agent{live.length === 1 ? '' : 's'} at work
                  </button>
                )}
                <LastCheck items={items} projectId={b.room.id} run={b.run} onOpen={actions.select} />
                <CheckGoals run={b.run} projectId={b.room.id} onError={setError} />
              </header>
            )}
            {!isFolded &&
              (b.docs && !b.docs.plan && b.model.rows.length === 0 ? (
                <p className="gb-empty">
                  No plan yet.{' '}
                  <button type="button" className="btn btn-sm" onClick={() => actions.openPlan(b.room.id)}>
                    Make a plan
                  </button>
                </p>
              ) : (
                <div className="gc-list" role="list" aria-label={`Goals of ${b.room.name}`}>
                  {(() => {
                    const card = (row: GoalRow, extra: { nested?: boolean; group?: GroupToggle; sum?: string } = {}): JSX.Element => (
                      <GoalLine
                        key={row.slot}
                        id={rowId(b.room.id, row.slot)}
                        row={row}
                        nested={extra.nested}
                        group={extra.group}
                        sum={extra.sum}
                        guesses={b.guesses.filter((g) => g.slot === row.slot)}
                        onSettle={(g, choice) => settleOne(b, g, choice)}
                        open={open === `${b.room.id}:${row.slot}`}
                        onToggle={() => setOpen((cur) => (cur === `${b.room.id}:${row.slot}` ? null : `${b.room.id}:${row.slot}`))}
                        onChip={(c) => openChip(b.room.id, c)}
                        onWatch={(s) => actions.watch(s)}
                        onMove={(from) => void move(b, from, row.slot)}
                        onDrop={() => void drop(b, row)}
                        onTry={() => actions.tryApp(b.room.id)}
                        unchecked={uncheckedNote(b.run)}
                        onJudge={(keep, words) => judge(b, row, keep, words)}
                      />
                    )
                    const foundation = rows.find((r) => r.slot === 'foundation')
                    const nested = rows.filter((r) => r.underFoundation)
                    const own = rows.filter((r) => r.slot !== 'foundation' && r.slot !== 'other' && !r.underFoundation)
                    const other = rows.find((r) => r.slot === 'other')
                    // Open while there is anything in it to look at; folded once all of it is built and fine.
                    const attention = nested.some((r) => r.state !== 'built' || r.proof === 'failed' || r.proof === 'judge' || r.proof === 'stale')
                    const groupOpen = groups.get(b.room.id) ?? (Boolean(q) || attention || !nested.length)
                    const works = nested.filter((r) => r.proof === 'proven' || r.proof === 'tests').length
                    const sum = nested.length
                      ? `Builds ${nested.length} of your goals${works ? `: ${works === nested.length ? 'all' : works} work${works === 1 && works !== nested.length ? 's' : ''}` : ''}`
                      : 'The base every goal builds on'
                    return (
                      <>
                        {foundation && (
                          <div className={`gc-group${groupOpen ? ' gc-group-open' : ''}`}>
                            {card(foundation, {
                              sum,
                              group: nested.length
                                ? { count: nested.length, open: groupOpen, onToggle: () => setGroups((prev) => new Map(prev).set(b.room.id, !groupOpen)) }
                                : undefined
                            })}
                            {groupOpen && nested.length > 0 && <div className="gc-nest">{nested.map((r) => card(r, { nested: true }))}</div>}
                          </div>
                        )}
                        {own.map((r) => card(r))}
                        {other && card(other, { sum: 'Tasks you asked for that are not part of a goal' })}
                      </>
                    )
                  })()}
                  {b.docs?.plan && (
                    <div className="gb-add">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => actions.addWant(b.room.id)}>
                        <Icon name="plus" size={13} /> Add something you want
                      </button>
                    </div>
                  )}
                </div>
              ))}
          </section>
        )
      })}
    </div>
  )
}

/** The project's last goal check, in one chip: how it came out and when. Opens that check's run. */
function LastCheck({ items, projectId, run, onOpen }: { items: readonly WorkItem[]; projectId: string; run: PlanRunState | undefined; onOpen: (id: string) => void }): JSX.Element | null {
  if (run?.goalLook) return null
  const last = items.filter((i) => i.projectId === projectId && i.look?.goals.length && i.lane !== 'running').sort((a, b) => b.updatedAt - a.updatedAt)[0]
  if (!last) return null
  const r = last.look?.result
  const sig = r ? lookSignal(r) : last.lane === 'needs' ? { tone: 'bad', icon: 'alert' as IconName, text: 'Did not finish' } : { tone: 'muted', icon: 'shield' as IconName, text: 'Checked' }
  return (
    <button type="button" className={`gb-last gb-last-${sig.tone}`} onClick={() => onOpen(last.id)} title={`Last goal check, ${formatAgo(last.updatedAt)}: open it`}>
      <Icon name={sig.icon} size={12} />
      <span>{sig.text}</span>
      <span className="gb-last-ago">{formatAgo(last.updatedAt)}</span>
    </button>
  )
}

/**
 * Every goal checked now, in the running app, for a run that is not building. The first press asks, in place:
 * what it costs and that nothing is changed. The second starts the one look.
 */
export function CheckGoals({ run, projectId, onError, size = 'sm' }: { run: PlanRunState | null | undefined; projectId: string; onError: (e: string) => void; size?: 'sm' | 'md' }): JSX.Element | null {
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    if (!asking) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setAsking(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [asking])
  if (!run || run.status === 'running' || run.status === 'blocked') return null
  const sm = size === 'sm' ? ' btn-sm' : ''
  if (busy || run.goalLook) {
    return (
      <span className={`cg cg-busy${sm ? ' cg-sm' : ''}`} role="status">
        <span className="cg-dot" /> Checking your goals…
      </span>
    )
  }
  async function go(): Promise<void> {
    setAsking(false)
    setBusy(true)
    onError('')
    const r = await window.agentShip.checkGoalsNow(projectId)
    setBusy(false)
    if (!r.ok) onError(r.error)
  }
  if (asking) {
    return (
      <span className={`cg cg-ask${sm ? ' cg-sm' : ''}`}>
        <span className="cg-cost" title="An agent uses your app and checks each goal against your words. Nothing is changed or built.">
          Up to $3 of your usage
        </span>
        <button type="button" className={`btn btn-primary${sm}`} autoFocus onClick={() => void go()}>
          <Icon name="shield" size={13} /> Check
        </button>
        <button type="button" className={`btn btn-ghost${sm}`} onClick={() => setAsking(false)}>
          Cancel
        </button>
      </span>
    )
  }
  return (
    <button type="button" className={`btn btn-ghost${sm}`} onClick={() => setAsking(true)} title="An agent uses your app and checks every goal against your words. One look, up to $3 of your usage.">
      <Icon name="shield" size={13} /> Check my goals
    </button>
  )
}

const rowId = (roomId: string, slot: string): string => `gb-row-${roomId}-${slot}`.replace(/[^A-Za-z0-9_-]/g, '_')

/** The First version's fold: how many goals are in it, and whether they show. */
interface GroupToggle {
  count: number
  open: boolean
  onToggle: () => void
}

/** How far a goal has come: four short steps, and the one it is at in words. */
function Progress({ stage, live }: { stage: GoalStage | null; live: boolean }): JSX.Element {
  const at = stage ? GOAL_STAGES.indexOf(stage) : -1
  // Four steps are worth drawing only while it is on its way: before and after, the word says it all.
  const moving = live || (at > 0 && stage !== 'landed')
  return (
    <span className={`gc-prog${moving ? '' : ' gc-prog-still'}`} title={stage ? GOAL_STAGES.map((s, i) => `${i <= at ? '●' : '○'} ${STAGE_TITLE[s]}`).join('   ') : 'No task builds this yet'}>
      {moving && <span className="gc-track" aria-hidden="true">
        {GOAL_STAGES.map((s, i) => (
          <span key={s} className={`gc-seg${i < at || (i === at && s === 'landed') ? ' gc-seg-done' : i === at ? ' gc-seg-now' : ''}${i === at && live ? ' gc-seg-live' : ''}`} />
        ))}
      </span>}
      <span className={`gc-stage gc-stage-${stage ?? 'none'}`}>{stage ? STAGE_TITLE[stage] : 'Not planned'}</span>
    </span>
  )
}

function GoalLine({
  id,
  row,
  nested,
  group,
  sum,
  guesses,
  onSettle,
  open,
  onToggle,
  onChip,
  onWatch,
  onMove,
  onDrop,
  onTry,
  unchecked,
  onJudge
}: {
  id: string
  row: GoalRow
  /** Shown inside the First version group. */
  nested?: boolean
  /** On the First version's card: the fold for the goals it builds. */
  group?: GroupToggle
  /** A line said instead of the goal's own meaning (the First version, other work). */
  sum?: string
  /** The builders' guesses for this goal that wait for the person. */
  guesses: OpenGuess[]
  onSettle: (g: OpenGuess, choice: string) => Promise<string | null>
  open: boolean
  onToggle: () => void
  onChip: (c: GoalChip) => void
  onWatch: (sessionId: string) => void
  onMove: (from: string) => void
  onDrop: () => void
  /** Open the built app, to look at it. */
  onTry: () => void
  /** What "not checked yet" means in this run. */
  unchecked: { label: string; title: string }
  /** Keep a built taste goal as it is, or change it in the person's words. Resolves to an error, or null. */
  onJudge: (keep: boolean, words?: string) => Promise<string | null>
}): JSX.Element {
  const [over, setOver] = useState(false)
  const [changing, setChanging] = useState(false)
  const [words, setWords] = useState('')
  const [judging, setJudging] = useState('')
  const [busy, setBusy] = useState(false)
  async function send(keep: boolean): Promise<void> {
    if (!keep && !words.trim()) return setJudging('Say what should change.')
    setBusy(true)
    const err = await onJudge(keep, words.trim())
    setBusy(false)
    setJudging(err ?? '')
    if (!err) {
      setChanging(false)
      setWords('')
    }
  }
  const state = STATE_META[row.state]
  const proof = row.proof === 'none' ? null : row.proof === 'unchecked' ? { ...PROOF_META.unchecked, ...unchecked } : { ...PROOF_META[row.proof], title: '' }
  const accepts = Boolean(row.goal)
  const isOther = row.slot === 'other'
  const stage = rowStage(row)
  const meaning = sum ?? (row.goal ? goalSummary(row.goal.text) : '')
  // Only what is happening shows as tasks: building, waiting to ship, or waiting on you. The rest is in the detail.
  const active = row.chips.filter((c) => !c.via && (c.needsYou || c.stage === 'building' || c.stage === 'ready' || (isOther && c.stage !== 'landed')))
  const live = active.some((c) => c.stage === 'building')
  return (
    <div
      id={id}
      role="listitem"
      className={`gc gc-${row.state}${nested ? ' gc-nested' : ''}${isOther || row.slot === 'foundation' ? ' gc-quiet' : ''}${open ? ' gc-open' : ''}${over ? ' gc-over' : ''}`}
      onDragOver={(e) => {
        if (!accepts || !e.dataTransfer.types.includes('application/x-goal')) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        const from = e.dataTransfer.getData('application/x-goal')
        if (accepts && from) onMove(from)
      }}
    >
      <div className="gc-main">
        {row.movable && (
          <span
            className="gc-grip"
            draggable
            title="Drag to build this goal sooner or later"
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-goal', row.slot)
              e.dataTransfer.effectAllowed = 'move'
            }}
          >
            ⋮⋮
          </span>
        )}
        <span className={`gc-state gc-state-${row.state}`} title={state.label}>
          <Icon name={row.slot === 'foundation' ? 'layers' : isOther ? 'list' : state.icon} size={14} />
        </span>
        <button type="button" className="gb-goal-text gc-text" onClick={onToggle} aria-expanded={open} title={row.goal ? row.goal.text.replace(/\*\*|`/g, '') : row.title}>
          <span className="gc-name">
            {row.title}
            {row.goal?.taste && (
              <span className="gc-tag" title="How it should feel: you are the judge of this one">
                feel
              </span>
            )}
            {guesses.length > 0 && (
              <span className="gc-tag gc-tag-q" title="Decisions the builders made on their own. Open to keep or change them.">
                {guesses.length} to decide
              </span>
            )}
          </span>
          {meaning && <span className="gc-sum">{meaning}</span>}
        </button>
        {group && (
          <button type="button" className="gc-fold" onClick={group.onToggle} aria-expanded={group.open} title={group.open ? 'Fold the goals the first version builds' : 'Show the goals the first version builds'}>
            {group.count} goal{group.count === 1 ? '' : 's'}
            <Icon name="chevron" size={12} className={group.open ? 'gb-fold-open' : ''} />
          </button>
        )}
        {/* One word on where it stands: whether it works once that is known, how far it is until then. */}
        {proof && !live ? (
          <span className="gc-result">
            <span className={`gc-proof gc-proof-${proof.tone}`} title={row.saw ?? (proof.title || proof.label)}>
              <Icon name={proof.icon} size={12} /> {proof.label}
            </span>
          </span>
        ) : (
          !isOther && <Progress stage={stage} live={live} />
        )}
        {row.goal && (
          <button type="button" className="gc-drop" onClick={onDrop} title="Drop this goal" aria-label={`Drop ${row.title}`}>
            <Icon name="x" size={12} />
          </button>
        )}
      </div>
      {active.length > 0 && (
        <div className="gc-tasks">
          {active.slice(0, 6).map((c) => {
            const session = c.item && c.stage === 'building' ? liveSessionOf(c.item) : undefined
            return (
              <span key={c.key} className={`gc-task gc-task-${c.stage}${c.needsYou ? ' gc-task-needs' : ''}`}>
                <button type="button" className="gc-task-main" onClick={() => onChip(c)} title={c.reason ? `${c.title}: ${c.reason}` : `${c.title} · ${STAGE_TITLE[c.stage]}`}>
                  <span className="gc-task-dot" />
                  {c.title}
                  {c.needsYou && c.reason && <span className="gc-task-why">{c.reason}</span>}
                </button>
                {session && (
                  <button type="button" className="gc-task-watch" onClick={() => onWatch(session)} title="Watch it work" aria-label="Watch it work">
                    <Icon name="eye" size={12} />
                  </button>
                )}
              </span>
            )
          })}
          {active.length > 6 && <span className="gb-more">+{active.length - 6}</span>}
        </div>
      )}
      {(row.proof === 'judge' || row.proof === 'failed') && (
        <div className="gc-judge">
          {row.proof === 'failed' && row.saw && <span className="gc-saw">{row.saw}</span>}
          <button type="button" className="btn btn-sm" onClick={onTry} title="Open your app and use it">
            <Icon name="monitor" size={12} /> Look
          </button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void send(true)} title={row.proof === 'failed' ? 'You looked, and it is what you asked for: mark it as working' : 'It is what you wanted: keep it as built'}>
            <Icon name="check" size={12} /> Keep
          </button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setChanging((v) => !v)} aria-expanded={changing}>
            <Icon name="pencil" size={12} /> Change
          </button>
        </div>
      )}
      {changing && (
        <div className="gb-change">
          <input
            autoFocus
            value={words}
            maxLength={1000}
            placeholder="Softer colours, and the numbers count up more slowly"
            aria-label={`What should change about ${row.title}`}
            onChange={(e) => {
              setWords(e.target.value)
              setJudging('')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void send(false)
              if (e.key === 'Escape') setChanging(false)
            }}
          />
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void send(false)}>
            Add the change
          </button>
          <span className="gb-add-note">{judging || 'It becomes a task for this goal, built with the rest of the plan.'}</span>
        </div>
      )}
      {!changing && judging && <p className="gb-error gc-detail">{judging}</p>}
      {open && (
        <div className="gc-detail">
          {row.goal && <p className="gc-words">{row.goal.text.replace(/\*\*|`/g, '')}</p>}
          {(row.saw || row.proof === 'unchecked' || row.underFoundation) && (
            <p className="gc-note">
              {row.underFoundation ? 'Built as part of the first version. ' : ''}
              {row.saw ? `The last check saw: ${row.saw}` : row.proof === 'unchecked' ? unchecked.title : ''}
            </p>
          )}
          {guesses.length > 0 && (
            <div className="gb-guesses">
              <p className="gb-guesses-note">The builders decided these on their own. Keep is free; another choice adds a small fix task.</p>
              {guesses.map((g) => (
                <GuessLine key={`${g.key}:${g.index}`} g={g} onSettle={(choice) => onSettle(g, choice)} />
              ))}
            </div>
          )}
          {row.chips.some((c) => !c.via) && (
            <ul className="gc-all">
              {row.chips
                .filter((c) => !c.via)
                .map((c) => (
                  <li key={c.key}>
                    <button type="button" className={`gc-all-task gc-task-${c.stage}`} onClick={() => onChip(c)}>
                      <span className="gc-task-dot" />
                      <span className="gc-all-title">{c.title}</span>
                      <span className="gc-all-stage">{STAGE_TITLE[c.stage]}</span>
                    </button>
                  </li>
                ))}
            </ul>
          )}
          {row.state === 'uncovered' && <p className="gc-note">Nothing in the plan builds this yet. Open the plan to add a task for it.</p>}
        </div>
      )}
    </div>
  )
}

function GuessLine({ g, onSettle }: { g: OpenGuess; onSettle: (choice: string) => Promise<string | null> }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [other, setOther] = useState('')
  const [err, setErr] = useState('')
  async function pick(choice: string): Promise<void> {
    if (!choice.trim() || busy) return
    setBusy(true)
    const e = await onSettle(choice.trim())
    setBusy(false)
    setErr(e ?? '')
  }
  return (
    <div className="gb-guess">
      <span className="gb-guess-q" title={`Task ${g.taskId}: ${g.title}`}>
        <b>?</b> {g.guess.decision}
      </span>
      <span className="gb-guess-opts">
        <button type="button" className="btn btn-sm gb-guess-keep" disabled={busy} onClick={() => void pick(g.guess.chosen)} title="What was built. Keeping it is free.">
          <Icon name="check" size={12} /> {g.guess.chosen}
        </button>
        {g.guess.others.map((o) => (
          <button key={o} type="button" className="btn btn-sm" disabled={busy} onClick={() => void pick(o)} title="Adds a small fix task for this goal">
            {o}
          </button>
        ))}
        <input
          value={other}
          maxLength={80}
          disabled={busy}
          placeholder="Something else"
          aria-label={`Something else for: ${g.guess.decision}`}
          onChange={(e) => setOther(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void pick(other)
          }}
        />
      </span>
      {err && <span className="gb-error">{err}</span>}
    </div>
  )
}

