import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import { ask } from '../components/Confirm'
import { GOAL_STAGES, deriveGoalBoard, reorderByGoals, type GoalBoardModel, type GoalChip, type GoalProof, type GoalRow, type GoalStage, type GoalState } from '../../../shared/goalBoard'
import { goalsOf } from '../../../shared/goals'
import { guessStats, openGuesses, type OpenGuess } from '../../../shared/guesses'
import { fixStats } from '../../../shared/mode'
import { parsePlan } from '../../../shared/planGraph'
import type { WorkItem } from '../../../shared/floor'
import type { PlanRunState } from '../../../shared/planRun'
import { Icon, type IconName } from '../components/Icon'
import type { Room } from '../types'
import { liveSessionOf, lookSignal, type FloorActions } from './Cards'
import { formatAgo } from '../lib/crew'

interface Docs {
  overview: string
  direction: string
  plan: string | null
}

const STAGE_TITLE: Record<GoalStage, string> = { planned: 'Planned', building: 'Building', ready: 'Ready to land', landed: 'Landed' }

const STATE_META: Record<GoalState, { icon: IconName; label: string }> = {
  needs: { icon: 'alert', label: 'Needs you' },
  building: { icon: 'play', label: 'Being built' },
  built: { icon: 'check', label: 'Built' },
  planned: { icon: 'clock', label: 'Planned' },
  uncovered: { icon: 'alert', label: 'Nothing in the plan delivers this' }
}

const PROOF_META: Record<Exclude<GoalProof, 'none'>, { icon: IconName; label: string; tone: string }> = {
  proven: { icon: 'shield', label: 'Proven', tone: 'ok' },
  failed: { icon: 'x', label: 'Check failed', tone: 'bad' },
  stale: { icon: 'retry', label: 'Needs a new check', tone: 'muted' },
  unchecked: { icon: 'clock', label: 'Not checked yet', tone: 'muted' },
  judge: { icon: 'eye', label: 'You judge', tone: 'muted' },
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
    return { label: 'Checked at the end', title: `${tests}Once every task has landed, an agent tries the app against your words and checks each goal.` }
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
  actions
}: {
  /** The projects shown: one when a project is picked, every project otherwise. */
  rooms: Room[]
  items: readonly WorkItem[]
  plans: readonly PlanRunState[]
  focused: boolean
  query: string
  actions: FloorActions
}): JSX.Element {
  const [docs, setDocs] = useState<Map<string, Docs>>(new Map())
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<string | null>(null)
  /** Projects whose foundation row is unfolded, showing the goals only the foundation builds. */
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set())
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
  }, [roomKey, runKey, load])

  // j / k (or the arrows) move between goal rows; Enter opens the one in focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey || !['j', 'k', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
      if (document.querySelector('.modal, .pm')) return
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
    ...b.model.rows.filter((r) => r.proof === 'judge').map((r) => ({ room: b.room, slot: r.slot, key: `j:${r.slot}`, what: `Look at it: ${r.title}`, where: 'Taste: you judge', guess: false })),
    // A check that failed, and that no fix is coming for: the person decides what happens next.
    ...b.model.rows
      .filter((r) => r.proof === 'failed' && !r.chips.some((c) => !c.via && c.stage !== 'landed'))
      .map((r) => ({ room: b.room, slot: r.slot, key: `f:${r.slot}`, what: `Check failed: ${r.saw ?? r.title}`, where: r.title, guess: false }))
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
    setUnfolded((prev) => new Set(prev).add(roomId))
    setOpen(`${roomId}:${slot}`)
    setTimeout(() => document.getElementById(rowId(roomId, slot))?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50)
  }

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
        ) : (
          <span className="gb-clear">
            <Icon name="check" size={14} /> Nothing needs you
          </span>
        )}
        {settle.length > 0 && (
          <div className="gb-settle" role="region" aria-label="To settle">
            <span className="gb-settle-head" title="Decisions the builders made on their own, and taste only you can judge. The build does not wait for them.">
              ? To settle · {settle.length}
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
        {live.length > 0 && (
          <button type="button" className="gb-live" onClick={() => actions.watch(live[0])} title="Open the agent at work in Live">
            <span className="gb-dot" /> {live.length} agent{live.length === 1 ? '' : 's'} working · Watch live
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
        // Goals only the foundation builds fold under its row; a failed check, or a search, unfolds them.
        const nested = b.model.rows.filter((r) => r.underFoundation)
        const groupOpen = unfolded.has(b.room.id) || nested.some((r) => r.proof === 'failed') || Boolean(q)
        const rows = b.model.rows.filter((r) => matches(r) && (!r.underFoundation || groupOpen))
        const stats = guessStats(b.run?.tasks ?? [])
        const fixed = fixStats(b.run?.fixTries, b.run?.qa?.checks)
        const summary = [
          b.model.goals ? `${b.model.built} of ${b.model.goals} built` : '',
          b.model.proven ? `${b.model.proven} proven` : '',
          stats.guesses
            ? `${stats.guesses} guess${stats.guesses === 1 ? '' : 'es'}${stats.fromPicks ? `, ${stats.fromPicks} from your picks` : ''}${stats.changed ? `, ${stats.changed} changed` : ''}`
            : '',
          fixed.goals ? `${fixed.goals} goal${fixed.goals === 1 ? '' : 's'} got fixes, ${fixed.passed} now pass${fixed.passed === 1 ? 'es' : ''}` : '',
          b.model.needs ? `${b.model.needs} need${b.model.needs === 1 ? 's' : ''} you` : ''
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
            {focused && (summary || b.run) && (
              <header className="gb-proj-head gb-proj-head-one">
                <span className={`gb-proj-sum${b.model.needs ? ' gb-proj-sum-needs' : ''}`}>{summary}</span>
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
                <div className="gb-grid" role="table" aria-label={`Goals of ${b.room.name}`}>
                  <div className="gb-row gb-head" role="row">
                    <span role="columnheader">Your goals</span>
                    {GOAL_STAGES.map((s) => (
                      <span key={s} role="columnheader">
                        {STAGE_TITLE[s]}
                      </span>
                    ))}
                    <span role="columnheader">
                      <Icon name="shield" size={12} /> Proven
                    </span>
                  </div>
                  {rows.map((row) => (
                    <GoalLine
                      key={row.slot}
                      id={rowId(b.room.id, row.slot)}
                      row={row}
                      group={
                        row.slot === 'foundation' && nested.length
                          ? {
                              count: nested.length,
                              open: groupOpen,
                              waiting: nested.filter((r) => r.proof === 'judge' || r.proof === 'failed').length,
                              onToggle: () =>
                                setUnfolded((prev) => {
                                  const next = new Set(prev)
                                  if (next.has(b.room.id)) next.delete(b.room.id)
                                  else next.add(b.room.id)
                                  return next
                                })
                            }
                          : undefined
                      }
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
                  ))}
                  {b.docs?.plan && <AddGoal projectId={b.room.id} onAdded={() => void load([b.room.id])} />}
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

function GoalLine({
  id,
  row,
  group,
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
  /** On the foundation's row: the goals only it builds, folded under it. */
  group?: { count: number; open: boolean; waiting: number; onToggle: () => void }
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
  return (
    <div
      id={id}
      className={`gb-row gb-line gb-state-${row.state}${row.slot === 'foundation' || row.slot === 'other' ? ' gb-line-quiet' : ''}${row.underFoundation ? ' gb-line-nested' : ''}${over ? ' gb-over' : ''}`}
      role="row"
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
      <div className="gb-goal" role="cell">
        {row.movable ? (
          <span
            className="gb-grip"
            draggable
            title="Drag to build this goal sooner or later"
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-goal', row.slot)
              e.dataTransfer.effectAllowed = 'move'
            }}
          >
            ⋮⋮
          </span>
        ) : (
          <span className="gb-grip gb-grip-off" aria-hidden="true">
            {row.slot === 'foundation' ? <Icon name="layers" size={13} /> : ''}
          </span>
        )}
        <span className={`gb-state gb-state-icon-${row.state}`} title={state.label}>
          <Icon name={state.icon} size={14} />
        </span>
        <button type="button" className="gb-goal-text" onClick={onToggle} aria-expanded={open} title={row.title}>
          {row.title}
          {row.goal?.taste && <span className="gb-tag">taste</span>}
          {guesses.length > 0 && (
            <span className="gb-tag gb-tag-q" title="Decisions the builders made on their own. Open to keep or change them.">
              ? {guesses.length} guess{guesses.length === 1 ? '' : 'es'}
            </span>
          )}
        </button>
        {group && (
          <button
            type="button"
            className={`gb-group${group.waiting ? ' gb-group-waiting' : ''}`}
            onClick={group.onToggle}
            aria-expanded={group.open}
            title={group.open ? 'Fold the goals the foundation builds' : 'Show the goals the foundation builds'}
          >
            <Icon name="chevron" size={12} className={group.open ? 'gb-fold-open' : ''} />
            {group.count} goal{group.count === 1 ? '' : 's'}
            {group.waiting > 0 && <span className="gb-group-dot" aria-label={`${group.waiting} to look at`} />}
          </button>
        )}
        {row.goal && (
          <button type="button" className="gb-drop" onClick={onDrop} title="Drop this goal" aria-label={`Drop ${row.title}`}>
            <Icon name="x" size={12} />
          </button>
        )}
      </div>
      {GOAL_STAGES.map((s) => (
        <div key={s} className="gb-cell" role="cell">
          {row.chips
            .filter((c) => c.stage === s && !c.via)
            .slice(0, 6)
            .map((c) => {
              const session = c.item && c.stage === 'building' ? liveSessionOf(c.item) : undefined
              return (
                <span key={c.key} className={`gb-chip${c.needsYou ? ' gb-chip-needs' : ''}${c.via ? ' gb-chip-via' : ''}`}>
                  <button type="button" className="gb-chip-main" onClick={() => onChip(c)} title={c.reason ? `${c.title}: ${c.reason}` : c.title}>
                    {session && <span className="gb-dot" />}
                    {c.taskId && <span className="gb-chip-id">{c.taskId}</span>}
                    {c.title}
                  </button>
                  {session && (
                    <button type="button" className="gb-chip-watch" onClick={() => onWatch(session)} title="Watch it work" aria-label="Watch it work">
                      <Icon name="eye" size={12} />
                    </button>
                  )}
                </span>
              )
            })}
          {row.chips.filter((c) => c.stage === s).length > 6 && <span className="gb-more">+{row.chips.filter((c) => c.stage === s).length - 6}</span>}
        </div>
      ))}
      <div className="gb-cell gb-proof-cell" role="cell">
        {proof && (
          <span className={`gb-proof gb-proof-${proof.tone}`} title={row.saw ?? (proof.title || proof.label)}>
            <Icon name={proof.icon} size={12} /> {proof.label}
          </span>
        )}
        {row.proof === 'failed' && row.saw && <span className="gb-saw">{row.saw}</span>}
        {(row.proof === 'judge' || row.proof === 'failed') && (
          <span className="gb-judge">
            <button type="button" className="btn btn-sm" onClick={onTry} title="Open the built app next to the plan">
              <Icon name="eye" size={12} /> Look
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void send(true)} title={row.proof === 'failed' ? 'You looked, and it is what you asked for: mark it proven by you' : 'It is what you wanted: keep it as built'}>
              Keep
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setChanging((v) => !v)} aria-expanded={changing}>
              Change
            </button>
          </span>
        )}
      </div>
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
      {!changing && judging && <p className="gb-error gb-detail">{judging}</p>}
      {open && (
        <div className="gb-detail">
          {row.goal && row.goal.text !== row.title && <p className="gb-detail-words">{row.goal.text}</p>}
          <p>
            <strong>{state.label}.</strong> {row.underFoundation ? 'The foundation builds it. ' : ''}
            {row.saw ? `The last check saw: ${row.saw}` : row.proof === 'unchecked' ? unchecked.title : ''}
          </p>
          {guesses.length > 0 && (
            <div className="gb-guesses">
              <p className="gb-guesses-note">The builders decided these on their own. Keep is free; another choice adds a small fix task.</p>
              {guesses.map((g) => (
                <GuessLine key={`${g.key}:${g.index}`} g={g} onSettle={(choice) => onSettle(g, choice)} />
              ))}
            </div>
          )}
          {row.chips
            .filter((c) => !c.via)
            .map((c) => (
              <p key={c.key} className="gb-detail-task">
                {c.taskId ? `Task ${c.taskId}` : 'Work'} · {c.title} · {STAGE_TITLE[c.stage]}
                {c.reason ? `: ${c.reason}` : ''}
              </p>
            ))}
          {row.state === 'uncovered' && <p className="gb-detail-task">Nothing in the plan delivers this yet. Open the plan to add a task for it.</p>}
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

function AddGoal({ projectId, onAdded }: { projectId: string; onAdded: () => void }): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function add(): Promise<void> {
    if (!text.trim()) return setError('Say what you want.')
    setBusy(true)
    setError('')
    const r = await window.agentShip.addGoal(projectId, text.trim())
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setText('')
    setEditing(false)
    onAdded()
  }
  if (!editing)
    return (
      <div className="gb-add">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(true)}>
          <Icon name="plus" size={13} /> Add something you want
        </button>
      </div>
    )
  return (
    <div className="gb-add gb-add-open">
      <input
        autoFocus
        value={text}
        placeholder="Export a list as PDF"
        aria-label="What you want"
        maxLength={500}
        onChange={(e) => {
          setText(e.target.value)
          setError('')
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void add()
          if (e.key === 'Escape') setEditing(false)
        }}
      />
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void add()} title="A planner adds the task that delivers it: one short turn of your usage">
        {busy ? 'Adding…' : 'Add'}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setEditing(false)}>
        Cancel
      </button>
      <span className="gb-add-note">{error || 'A planner adds its task: one short turn of your usage.'}</span>
    </div>
  )
}
