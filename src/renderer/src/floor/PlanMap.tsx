import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { CheckGoals } from './GoalBoard'
import { ask } from '../components/Confirm'
import { DEFAULT_MODE, MODE_META, modeSettings, parseMode, RUN_MODES, type RunMode } from '../../../shared/mode'
import { addTask, analyzeGraph, applyNeeds, editTask, normalizePlan, parsePlan, removeTask, type PlanTask, type TaskEdit } from '../../../shared/planGraph'
import { defaultAfterBuild, landedOf, lookRounds, parseAfterBuild, SHIP_SCORE, spentOf, statusLine, tokensOf, type AfterBuild, type LandVia, type PlanRunState, type TaskRun, type TaskStatus } from '../../../shared/planRun'
import { estimateLine, estimatePlan, limitTooLow, suggestedLimit, typicalTaskUsd } from '../../../shared/estimate'
import { askedFor, blastRadius, parseKnobs, setKnob, type Knob } from '../../../shared/knobs'
import { goalOf, mixedNote } from '../../../shared/goals'
import { parseQuality, type Quality } from '../../../shared/router'
import { formatUsd } from '../../../shared/runs'
import { Icon, type IconName } from '../components/Icon'
import { AppPane } from './AppPane'
import { PipBadge, type PipState, type PipTone } from '../components/Pip'

/** What each quality spends on, in one line for the person choosing. */
const QUALITY_HINT: Record<Quality, string> = {
  fast: 'Cheapest: Sonnet builds, and Opus only where a mistake would cost most.',
  balanced: 'Opus plans, builds the first usable version and judges the result.',
  best: 'The latest Opus everywhere it matters, at max effort for the plan and the first usable version.'
}

/** What happens once every task has landed, in one line for the person choosing. */
const AFTER_HINT: Record<AfterBuild, (rounds: number) => string> = {
  off: () => 'Stop when every task has landed. Nothing more is spent.',
  suggest: (n) => `An agent uses the finished app, scores it and suggests fixes. Nothing is built until you pick. Up to ${n} look${n === 1 ? '' : 's'}.`,
  auto: (n) => `An agent uses the finished app, and the fixes it finds are built straight away. Up to ${n} looks, without asking.`
}

const AFTER_LABEL: Record<AfterBuild, string> = { off: "Don't try it out", suggest: 'Suggest fixes', auto: 'Fix automatically' }

const COL_W = 252
const ROW_H = 92
const NODE_W = 216
const NODE_H = 72
const PAD = 20

const LOOK: Record<TaskStatus | 'draft', { icon: IconName; label: string; tone: string }> = {
  draft: { icon: 'clock', label: 'Planned', tone: 'idle' },
  waiting: { icon: 'clock', label: 'Waiting', tone: 'idle' },
  running: { icon: 'code', label: 'Building', tone: 'run' },
  landing: { icon: 'flag', label: 'Landing', tone: 'run' },
  landed: { icon: 'check', label: 'Landed', tone: 'ok' },
  failed: { icon: 'alert', label: 'Failed', tone: 'bad' },
  blocked: { icon: 'alert', label: 'Blocked', tone: 'bad' },
  attention: { icon: 'user', label: 'Needs you', tone: 'needs' }
}

/**
 * A link between neighbouring columns is a plain curve. One that skips a column
 * runs along the gap under its starting row, so it never passes behind a task.
 */
function linkPath(x1: number, y1: number, x2: number, y2: number): string {
  if (x2 - x1 <= COL_W) {
    const bend = Math.max(18, (x2 - x1) / 2)
    return `M${x1} ${y1} C${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
  }
  const gap = y1 + NODE_H / 2 + (ROW_H - NODE_H) / 2
  const r = 14
  return `M${x1} ${y1} C${x1 + r} ${y1}, ${x1 + r} ${gap}, ${x1 + r * 2} ${gap} L${x2 - r * 2} ${gap} C${x2 - r} ${gap}, ${x2 - r} ${y2}, ${x2} ${y2}`
}

function headPip(run: PlanRunState | null, cycle: boolean): { state: PipState; tone: PipTone } {
  if (cycle) return { state: 'failed', tone: 'failed' }
  if (!run) return { state: 'waving', tone: 'done' }
  if (run.status === 'finished') return { state: 'jumping', tone: 'ready' }
  if (run.status === 'blocked') return { state: 'waiting', tone: 'needs' }
  if (run.status === 'running') return { state: 'working', tone: 'running' }
  return { state: 'idle', tone: 'done' }
}

/**
 * The whole plan, as one map, before anything runs: every task, what it waits
 * for, and one action. Once approved the same map shows each task's live status.
 * The plan file stays the source of truth; every edit here is written to it.
 */
export function PlanMap({
  projectId,
  projectName,
  run,
  defaults,
  onClose,
  onInterview,
  onOpenRun,
  onStartOver,
  openApp = false
}: {
  projectId: string
  projectName: string
  run: PlanRunState | null
  defaults: { base: string; test: string } | null
  onClose: () => void
  onInterview: () => void
  onOpenRun: (key: string) => void
  /** The plan was started over: whatever is shown of its old run is gone. */
  onStartOver: () => void
  /** Open with the project's app already running next to the plan. */
  openApp?: boolean
}): JSX.Element {
  const [text, setText] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [via, setVia] = useState<LandVia>(run?.landVia ?? 'local')
  const [test, setTest] = useState('')
  /** What the person typed as the work limit. Empty until they do: the plan's own figure stands. */
  const [typedLimit, setLimit] = useState('')
  /** The new work limit typed when the old one is used up. Empty until then: what the rest of the plan needs is offered. */
  const [raise, setRaise] = useState('')
  const [parallel, setParallel] = useState(2)
  const [quality, setQuality] = useState<Quality>(run?.quality ?? 'balanced')
  /** How much the person hands over, remembered per project. Its presets fill the settings below, which can still be changed. */
  const [mode, setModeState] = useState<RunMode>(() => run?.mode ?? parseMode(localStorage.getItem(`agentship.mode.${projectId}`)) ?? DEFAULT_MODE)
  const [afterBuild, setAfterBuild] = useState<AfterBuild>(run?.afterBuild ?? (run ? defaultAfterBuild(run.quality ?? 'balanced') : modeSettings(mode).afterBuild))
  const [access, setAccess] = useState<{ ok: boolean; code?: string; reason?: string } | null>(null)
  const [repoName, setRepoName] = useState(projectName.replace(/[^A-Za-z0-9._-]+/g, '-'))
  const asked = useRef(false)
  /** What the plan rests on: OVERVIEW (knobs, must-haves) and DIRECTION (signature moments). */
  const [docs, setDocs] = useState<{ overview: string; direction: string } | null>(null)
  /** A knob being tried: what it would touch is shown before anything is written. */
  const [trial, setTrial] = useState<{ knob: string; value: string } | null>(null)
  const [flipping, setFlipping] = useState('')
  /** The project's own app, running next to the plan. */
  const [showApp, setShowApp] = useState(openApp)
  /** Check each goal as soon as its own tasks land. Off unless chosen: each check uses a look. */
  const [checkGoals, setCheckGoals] = useState(run?.checkGoals ?? (run ? false : modeSettings(mode).checkGoals))
  const setMode = (m: RunMode): void => {
    setModeState(m)
    localStorage.setItem(`agentship.mode.${projectId}`, m)
    const s = modeSettings(m)
    setAfterBuild(s.afterBuild)
    setCheckGoals(s.checkGoals)
  }
  /** The tasks that built the part of the app being pointed at. */
  const [pointed, setPointed] = useState<string[]>([])
  const onPointed = useCallback((ids: string[]) => setPointed((p) => (p.join() === ids.join() ? p : ids)), [])
  const closeRef = useRef<HTMLButtonElement>(null)
  // Keyboard and screen reader users land inside the map, not behind it.
  useEffect(() => closeRef.current?.focus(), [])
  const mapRef = useRef<HTMLDivElement>(null)
  // Tab goes round the map, never to the board hidden behind it, wherever focus is: a click on
  // empty space leaves it on the page itself.
  useEffect(() => {
    const onTab = (e: KeyboardEvent): void => {
      const map = mapRef.current
      if (e.key !== 'Tab' || !map) return
      const all = [...map.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')]
      const at = document.activeElement
      const [start, end] = e.shiftKey ? [all[all.length - 1], all[0]] : [all[0], all[all.length - 1]]
      if (!map.contains(at) || at === end) {
        e.preventDefault()
        start?.focus()
      }
    }
    window.addEventListener('keydown', onTab)
    return () => window.removeEventListener('keydown', onTab)
  }, [])

  useEffect(() => setTest((t) => t || defaults?.test || ''), [defaults])

  const loadDocs = useCallback(() => void window.agentShip.readPlanDocs(projectId).then((d) => setDocs(d)), [projectId])
  useEffect(loadDocs, [loadDocs])
  // While a knob's change is being planned, show what the planner is doing.
  useEffect(() => window.agentShip.onPlanAddActivity((a) => a.projectId === projectId && setFlipping((f) => (f ? a.line : f))), [projectId])

  const save = useCallback(
    (next: string) => {
      setText(next)
      void window.agentShip.writePlan(projectId, next).then((r) => setError(r.ok ? '' : (r.error ?? 'Could not save the plan.')))
    },
    [projectId]
  )

  // Load, and work out dependencies the plan does not state. One cheap call, and it never blocks editing.
  useEffect(() => {
    let gone = false
    void window.agentShip.readPlan(projectId).then(async (p) => {
      if (gone) return
      if (!p) return setText('')
      const tidy = normalizePlan(p.text)
      setText(tidy)
      if (run || asked.current || !parsePlan(tidy).some((t) => t.needs === null && !t.done)) return
      asked.current = true
      setNote('Working out what depends on what…')
      const inferred = await window.agentShip.inferPlanNeeds(projectId, tidy).catch(() => null)
      if (gone) return
      if (!inferred) return setNote('')
      setText((cur) => {
        if (cur === null) return cur
        const next = applyNeeds(cur, inferred.needs)
        void window.agentShip.writePlan(projectId, next)
        return next
      })
      setNote(inferred.inferred ? '' : 'Could not work out dependencies, so tasks run in order. Change any of them below.')
    })
    return () => {
      gone = true
    }
    // Only on opening: a run starting later must not reload over an edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (selected) setSelected(null)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, selected])

  useEffect(() => {
    if (via === 'pr') void window.agentShip.githubAccess(projectId).then(setAccess)
  }, [via, projectId])

  // Builders tick tasks in the file as they land, so a run ending means the text here is out of date. So does a
  // run that grew: fixes from trying the result out were written into the plan.
  const runStatus = run?.status
  const runTasks = run?.tasks.length ?? 0
  const seenTasks = useRef(runTasks)
  useEffect(() => {
    const grew = runTasks > seenTasks.current
    seenTasks.current = runTasks
    if (runStatus !== 'finished' && !grew) return
    void window.agentShip.readPlan(projectId).then((p) => p && setText(normalizePlan(p.text)))
  }, [runStatus, runTasks, projectId])

  const tasks = useMemo(() => (text ? parsePlan(text) : []), [text])
  const graph = useMemo(() => analyzeGraph(tasks), [tasks])
  const live = run && !['stopped', 'interrupted', 'budget', 'finished'].includes(run.status) ? run : null
  const statusOf = useCallback((t: PlanTask): TaskRun | undefined => run?.tasks.find((x) => x.id === t.id || x.key === t.key), [run])

  // Columns are dependency depth; a column's tasks stack in plan order.
  const place = useMemo(() => {
    const rows = new Map<number, number>()
    const out = new Map<string, { x: number; y: number }>()
    for (const t of tasks) {
      const col = graph.layer[t.id] ?? 0
      const row = rows.get(col) ?? 0
      rows.set(col, row + 1)
      out.set(t.id, { x: PAD + col * COL_W, y: PAD + row * ROW_H })
    }
    return { out, width: PAD * 2 + (Math.max(0, ...rows.keys()) + 1) * COL_W, height: PAD * 2 + Math.max(1, ...rows.values()) * ROW_H }
  }, [tasks, graph])

  const knobs = useMemo(() => (docs ? parseKnobs(docs.overview) : []), [docs])
  const why = useMemo(() => (docs ? askedFor(docs.overview, docs.direction) : {}), [docs])
  // A knob being tried: what it changes (with any knob it forces), which tasks rest on it, what follows from them.
  const preview = useMemo(() => {
    if (!trial || !docs) return null
    const { changes } = setKnob(docs.overview, trial.knob, trial.value)
    if (!changes.length) return null
    const radius = blastRadius(tasks, changes.map((c) => c.id))
    const built = radius.direct.filter((id) => {
      const t = tasks.find((x) => x.id === id)
      return Boolean(t && (t.done || statusOf(t)?.status === 'landed'))
    })
    // Planning the change, and one task to change what is already built.
    const change: PlanTask = { id: '0', key: 'change', title: 'Change', detail: '', done: false, doneWhen: '', inApp: '', needs: [], kind: 'feature', size: 'M', start: 0, end: 0 }
    const usd = 0.3 + (built.length ? typicalTaskUsd(change, run?.quality ?? 'balanced') : 0)
    return { changes, radius, built, usd }
  }, [trial, docs, tasks, statusOf, run?.quality])
  const hit = new Set(preview?.radius.direct ?? [])
  const near = new Set(preview?.radius.downstream ?? [])

  async function applyFlip(): Promise<void> {
    if (!trial) return
    setFlipping('Changing the plan…')
    setError('')
    const r = await window.agentShip.flipKnob(projectId, trial.knob, trial.value)
    setFlipping('')
    if (!r.ok) return setError(r.error)
    setTrial(null)
    loadDocs()
    const p = await window.agentShip.readPlan(projectId)
    if (p) setText(normalizePlan(p.text))
    setNote([r.summary, r.added ? `Task ${r.added} will change what is already built.` : ''].filter(Boolean).join(' '))
  }

  const inCycle = (a: string, b: string): boolean => {
    const c = graph.cycle
    if (!c) return false
    const i = c.indexOf(a)
    return i >= 0 && c.includes(b) && (c[(i + 1) % c.length] === b || c[(i - 1 + c.length) % c.length] === b)
  }

  const edit = (id: string, change: TaskEdit): void => {
    if (text !== null) save(editTask(text, id, change))
  }

  /** Every task back to not done and any old run forgotten: the plan builds again from task 1. */
  async function startOver(): Promise<void> {
    if (!(await ask({ title: 'Start this plan over?', body: 'Every task is unticked and the old run is dropped, so it builds again from task 1. The code already in the project stays.', ok: 'Start over', danger: true }))) return
    setBusy(true)
    setError('')
    await window.agentShip.startOverPlan(projectId)
    onStartOver()
    const p = await window.agentShip.readPlan(projectId)
    if (p) setText(normalizePlan(p.text))
    setBusy(false)
  }

  async function approve(): Promise<void> {
    if (!defaults) return
    setBusy(true)
    setError('')
    const r = await window.agentShip.startPlanRun({ projectId, base: defaults.base, test: test.trim(), landVia: via, parallel, limitUsd: Number(limit) || 0, quality, afterBuild, checkGoals, mode })
    setBusy(false)
    if (!r.ok) setError(r.error)
  }

  async function createRepo(): Promise<void> {
    setBusy(true)
    setError('')
    const r = await window.agentShip.createGithubRepo(projectId, repoName.trim())
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setAccess(await window.agentShip.githubAccess(projectId))
  }

  // What this plan will probably cost at the chosen quality, before anything is approved.
  // Goals with their own row, and the foundation's goals together: about one check each.
  const checked = useMemo(() => new Set(tasks.filter((t) => !t.done).map((t) => goalOf(t)).filter((s) => s !== 'other' && !s.startsWith('D'))).size, [tasks])
  const estimate = useMemo(() => estimatePlan(tasks, quality, run, afterBuild, checkGoals ? { goals: checked, fix: mode === 'hands-off' } : undefined), [tasks, quality, run, afterBuild, checkGoals, checked, mode])
  // The limit offered is what this plan needs to finish and be tried out, not one figure for every plan.
  const limit = typedLimit || String(suggestedLimit(estimate) || 10)
  const tooLow = limitTooLow(estimate, Number(limit) || 0)

  // A finished run counts as done, unless the plan has since grown a task it never had.
  const open = tasks.filter((t) => !t.done && !run?.tasks.some((r) => r.key === t.key && r.status === 'landed'))
  const current = tasks.find((t) => t.id === selected) ?? null
  const currentRun = current ? statusOf(current) : undefined
  const pip = headPip(run, Boolean(graph.cycle))
  const line = graph.cycle
    ? `Tasks ${graph.cycle.join(' → ')} wait for each other. Remove one link to continue.`
    : run
      ? statusLine(run)
      : tasks.length
        ? [`${tasks.length} task${tasks.length === 1 ? '' : 's'}. Nothing runs until you approve.`, mixedNote(tasks)].filter(Boolean).join(' ')
        : 'No tasks yet.'
  const blockedByAccess = via === 'pr' && !run && !access?.ok

  let action: JSX.Element | null = null
  if (live) {
    action = (
      <button type="button" className="btn" onClick={() => void window.agentShip.stopPlanRun(projectId)}>
        <Icon name="pause" size={14} /> Stop
      </button>
    )
  } else if (run?.status === 'budget' && run.limitUsd > 0) {
    // Enough for what is left of the plan and a look at the result, on top of what is already spent.
    const suggested = Math.max(Math.ceil(run.limitUsd) + 1, Math.ceil(spentOf(run) + suggestedLimit(estimate)))
    const value = raise || String(suggested)
    const enough = Number(value) > run.limitUsd
    action = (
      <span className="pm-raise">
        <label title="What the work would cost at API prices. On a Pro or Max plan you are not charged this.">
          Limit $
          <input className="pm-short" type="number" min={Math.ceil(run.limitUsd) + 1} value={value} onChange={(e) => setRaise(e.target.value)} />
        </label>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!enough}
          title={enough ? undefined : `Set a limit above ${formatUsd(run.limitUsd)} to continue.`}
          onClick={() => void window.agentShip.resumePlanRun(projectId, Number(value))}
        >
          <Icon name="play" size={14} /> Continue
        </button>
      </span>
    )
  } else if (run && run.status !== 'finished') {
    action = (
      <button type="button" className="btn btn-primary" onClick={() => void window.agentShip.resumePlanRun(projectId)}>
        <Icon name="play" size={14} /> Continue
      </button>
    )
  } else {
    action = open.length ? (
      <button type="button" className="btn btn-primary" disabled={busy || Boolean(graph.cycle) || !test.trim() || blockedByAccess} onClick={() => void approve()}>
        <Icon name="check" size={14} /> {busy ? 'Starting…' : 'Approve and run'}
      </button>
    ) : run ? (
      <button type="button" className="btn btn-primary" onClick={onClose}>
        Done
      </button>
    ) : null
  }

  return (
    <div ref={mapRef} className="pm" role="dialog" aria-modal="true" aria-label={`Plan for ${projectName}`}>
      <header className="pm-head">
        <PipBadge state={pip.state} tone={pip.tone} size={44} />
        <div className="pm-title">
          <h2>{projectName}</h2>
          <p className={`pm-status${graph.cycle ? ' pm-status-bad' : ''}`} role="status" title={line}>
            {line}
          </p>
        </div>
        {run && (
          <span className="pm-spend" title={`${tokensOf(run).toLocaleString()} tokens`}>
            {formatUsd(spentOf(run))}
            {landedOf(run) > 0 && <small>{formatUsd(spentOf(run) / landedOf(run))} per task</small>}
          </span>
        )}
        <button type="button" className={`btn btn-ghost${showApp ? ' pm-app-on' : ''}`} aria-pressed={showApp} title="Run your app here, and point at any part of it to see why it is there" onClick={() => setShowApp((v) => !v)}>
          <Icon name="eye" size={14} /> Try it
        </button>
        {!live && <CheckGoals run={run} projectId={projectId} onError={setError} size="md" />}
        {!live && (run || tasks.some((t) => t.done)) && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void startOver()} title="Untick every task and drop the old run, so the plan builds again from task 1">
            <Icon name="retry" size={14} /> Start over
          </button>
        )}
        {action}
        <button ref={closeRef} type="button" className="btn btn-ghost pm-close" aria-label="Close" title="Close" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </header>

      {(!run || run.status === 'finished') && open.length > 0 && (
        <div className="pm-mode">
          <div className="pm-seg" role="group" aria-label="How much you hand over">
            {RUN_MODES.map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} className={mode === m ? 'pm-seg-on' : ''} title={MODE_META[m].line} onClick={() => setMode(m)}>
                {MODE_META[m].label}
              </button>
            ))}
          </div>
          <span className="pm-mode-line">{MODE_META[mode].line}</span>
        </div>
      )}
      {(!run || run.status === 'finished') && open.length > 0 && (
        <div className="pm-settings">
          <div className="pm-seg" role="group" aria-label="Where finished work lands">
            {(['local', 'pr'] as const).map((v) => (
              <button key={v} type="button" aria-pressed={via === v} className={via === v ? 'pm-seg-on' : ''} onClick={() => setVia(v)}>
                <Icon name={v === 'local' ? 'flag' : 'external'} size={13} /> {v === 'local' ? `Land on ${defaults?.base ?? 'base'}` : 'Through GitHub PRs'}
              </button>
            ))}
          </div>
          <label>
            Test command
            <input value={test} onChange={(e) => setTest(e.target.value)} spellCheck={false} placeholder="npm test" />
          </label>
          <label title={QUALITY_HINT[quality]}>
            Quality
            <select
              value={quality}
              onChange={(e) => {
                const q = parseQuality(e.target.value)
                // Left as it came, the choice after building follows the quality; once picked by hand, it stays.
                if (afterBuild === defaultAfterBuild(quality)) setAfterBuild(defaultAfterBuild(q))
                setQuality(q)
              }}
            >
              <option value="fast">Fast</option>
              <option value="balanced">Balanced</option>
              <option value="best">Best</option>
            </select>
          </label>
          <label title={AFTER_HINT[afterBuild](lookRounds(quality, afterBuild))}>
            After building
            <select value={afterBuild} onChange={(e) => setAfterBuild(parseAfterBuild(e.target.value, quality))}>
              {(['off', 'suggest', 'auto'] as const).map((m) => (
                <option key={m} value={m}>
                  {AFTER_LABEL[m]}
                </option>
              ))}
            </select>
          </label>
          <label className="pm-check" title="An agent uses the app to check each goal in your words as soon as its tasks have landed, not only at the end. Each check uses some of your usage, so it is off unless you turn it on.">
            <input type="checkbox" checked={checkGoals} onChange={(e) => setCheckGoals(e.target.checked)} />
            Check each goal as it lands
          </label>
          <label title="What the work would cost at API prices. On a Pro or Max plan you are not charged this: it caps how much work the run does, and the work uses your plan's allowance.">
            Work limit ($, API prices)
            <input className="pm-short" type="number" min="1" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <label>
            Tasks at once
            <select value={parallel} onChange={(e) => setParallel(Number(e.target.value))}>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </label>
          {estimate.tasks > 0 && (
            <span
              className={`pm-estimate${tooLow ? ' pm-estimate-low' : ''}`}
              role="status"
              title={`A rough range at API prices for the ${estimate.tasks} task${estimate.tasks === 1 ? '' : 's'} left, from what real runs cost${estimate.calibrated ? ', corrected by what this project has spent so far' : ''}. On a Pro or Max plan you are not charged this.`}
            >
              <Icon name={tooLow ? 'alert' : 'receipt'} size={13} />
              {tooLow ? `${estimateLine(estimate)}. A $${limit} limit will probably stop it early.` : estimateLine(estimate)}
            </span>
          )}
          {via === 'pr' && access && !access.ok && (
            <div className="pm-access" role="alert">
              <Icon name="alert" size={14} /> <span>{access.reason}</span>
              {access.code === 'no-remote' && (
                <>
                  <input aria-label="New repository name" value={repoName} onChange={(e) => setRepoName(e.target.value)} spellCheck={false} />
                  <button type="button" className="btn btn-sm" disabled={busy || !repoName.trim()} onClick={() => void createRepo()}>
                    Create a private repository
                  </button>
                </>
              )}
            </div>
          )}
          {via === 'pr' && access?.ok && (
            <span className="pm-ok">
              <Icon name="check" size={13} /> Merges only after tests and review pass, and follows your branch protection
            </span>
          )}
        </div>
      )}

      {run?.qa?.status === 'review' && <FixesCard key={`${run.qa.round}`} projectId={projectId} run={run} />}

      {knobs.length > 0 && (
        <KnobStrip
          knobs={knobs}
          tried={Object.fromEntries((preview?.changes ?? []).map((c) => [c.id, c.to]))}
          busy={Boolean(flipping)}
          onTry={(knob, value) => {
            setError('')
            const k = knobs.find((x) => x.id === knob)
            // The option already in use, on a guess: the person confirms it. Free, the plan does not change, so a run may go on.
            if (k?.value === value) {
              setTrial(null)
              if (!k.settled) void window.agentShip.keepKnob(projectId, knob).then((r) => (r.ok ? loadDocs() : setError(r.error)))
              return
            }
            if (live) return setError('Stop the plan first: a decision can only change while nothing is building.')
            setTrial({ knob, value })
          }}
        />
      )}
      {preview && (
        <div className="pm-flip" role="status">
          <Icon name="zap" size={14} />
          <span className="pm-flip-text">
            {preview.changes.map((c, i) => (
              <b key={c.id}>
                {i > 0 && ' and '}
                {c.name}: {c.to}
              </b>
            ))}
            {' · '}
            {preview.radius.direct.length
              ? `${preview.radius.direct.length} task${preview.radius.direct.length === 1 ? '' : 's'} change${preview.radius.direct.length === 1 ? 's' : ''}${preview.radius.downstream.length ? `, ${preview.radius.downstream.length} may follow` : ''}${preview.built.length ? `, ${preview.built.length} already built` : ''}`
              : 'no task says it rests on this'}
            {` · about ${formatUsd(preview.usd)}`}
          </span>
          {flipping ? (
            <span className="pm-flip-busy">{flipping}</span>
          ) : (
            <>
              <button type="button" className="btn btn-sm" onClick={() => setTrial(null)}>
                Keep it
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => void applyFlip()}>
                <Icon name="check" size={13} /> Change the plan
              </button>
            </>
          )}
        </div>
      )}

      {(note || error) && (
        <p className={error ? 'pm-note pm-note-bad' : 'pm-note'} role={error ? 'alert' : undefined}>
          {error || note}
        </p>
      )}

      <div className="pm-body">
        <div className="pm-canvas">
          {text !== null && tasks.length === 0 ? (
            <div className="pm-empty">
              <PipBadge state="waving" tone="done" size={72} />
              <h3>No tasks to map yet</h3>
              <p>Answer a few questions and the plan is written for you, or add the tasks yourself.</p>
              <div className="pm-empty-actions">
                <button type="button" className="btn btn-primary" onClick={onInterview}>
                  <Icon name="user" size={14} /> Interview me
                </button>
                <button type="button" className="btn" onClick={() => save(addTask(text ?? '', 'First task', '', []).text)}>
                  <Icon name="plus" size={14} /> Add a task
                </button>
              </div>
            </div>
          ) : (
            <div className="pm-map" style={{ width: place.width, height: place.height }}>
              <svg className="pm-links" width={place.width} height={place.height} aria-hidden="true">
                {tasks.flatMap((t) =>
                  (t.needs ?? []).flatMap((n) => {
                    const a = place.out.get(n)
                    const b = place.out.get(t.id)
                    if (!a || !b) return []
                    const x1 = a.x + NODE_W
                    const y1 = a.y + NODE_H / 2
                    const x2 = b.x
                    const y2 = b.y + NODE_H / 2
                    const from = run?.tasks.find((r) => r.id === n)?.status
                    const cls = inCycle(n, t.id) ? 'pm-link-bad' : from === 'landed' ? 'pm-link-ok' : from === 'failed' || from === 'blocked' || from === 'attention' ? 'pm-link-bad' : ''
                    return [<path key={`${n}-${t.id}`} className={`pm-link ${cls}`} d={linkPath(x1, y1, x2, y2)} />]
                  })
                )}
              </svg>
              {tasks.map((t) => {
                const r = statusOf(t)
                const status = r?.status ?? (t.done ? 'landed' : 'draft')
                const look = LOOK[status]
                const pos = place.out.get(t.id)!
                const loop = graph.cycle?.includes(t.id)
                const needs = t.needs ?? []
                const detail = r?.reason ?? (r && r.status !== 'waiting' ? look.label : t.done ? 'Done' : !t.doneWhen ? 'Add how to tell it is done' : needs.length ? `Waits for ${needs.join(', ')}` : 'Can start right away')
                return (
                  <button
                    key={t.key + t.id}
                    type="button"
                    className={`pm-node pm-tone-${loop ? 'bad' : look.tone}${selected === t.id ? ' pm-node-on' : ''}${hit.has(t.id) ? ' pm-node-hit' : near.has(t.id) ? ' pm-node-near' : preview ? ' pm-node-dim' : ''}${pointed.includes(t.id) ? ' pm-node-pointed' : ''}`}
                    style={{ left: pos.x, top: pos.y, width: NODE_W, height: NODE_H }}
                    aria-pressed={selected === t.id}
                    aria-label={`Task ${t.id}, ${t.title}. ${look.label}.`}
                    onClick={() => setSelected((s) => (s === t.id ? null : t.id))}
                  >
                    <span className="pm-node-icon">
                      <Icon name={look.icon} size={14} />
                    </span>
                    <span className="pm-node-text">
                      <strong>
                        <em>{t.id}</em> {t.title}
                      </strong>
                      {t.polishRound !== undefined && (
                        <i className="pm-node-fix" title={`A fix suggested by trying the result out (look ${t.polishRound})`}>
                          <Icon name="sparkle" size={10} /> Fix
                        </i>
                      )}
                      <span title={detail}>{detail}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          )}
          {tasks.length > 0 && (
            <button
              type="button"
              className="btn btn-sm pm-add"
              onClick={() => {
                if (text === null) return
                const added = addTask(text, 'New task', '', [])
                save(added.text)
                setSelected(added.id)
              }}
            >
              <Icon name="plus" size={13} /> Add a task
            </button>
          )}
        </div>

        {showApp && (
          <AppPane
            projectId={projectId}
            tasks={tasks}
            why={why}
            knobs={knobs}
            radius={preview?.radius ?? null}
            onHoverTasks={onPointed}
            onPlanChanged={() => void window.agentShip.readPlan(projectId).then((p) => p && setText(normalizePlan(p.text)))}
            onClose={() => setShowApp(false)}
          />
        )}

        {current && (
          <aside className="pm-side" aria-label={`Task ${current.id}`}>
            <TaskWhy task={current} why={why} knobs={knobs} />
            {currentRun && !['waiting', 'blocked'].includes(currentRun.status) ? (
              <>
                <h3>
                  <em>{current.id}</em> {current.title}
                </h3>
                <p className={`pm-side-status pm-tone-${LOOK[currentRun.status].tone}`}>
                  <Icon name={LOOK[currentRun.status].icon} size={14} /> {currentRun.reason ?? LOOK[currentRun.status].label}
                </p>
                {current.doneWhen && (
                  <p>
                    <b>Done when</b> {current.doneWhen}
                  </p>
                )}
                {currentRun.summary && <p>{currentRun.summary}</p>}
                {(currentRun.costUsd > 0 || currentRun.model) && (
                  <p className="pm-side-cost" title={currentRun.kind ? `Routed as ${currentRun.kind} work` : undefined}>
                    {[currentRun.model, currentRun.costUsd > 0 ? `${formatUsd(currentRun.costUsd)} · ${currentRun.tokens.toLocaleString()} tokens` : ''].filter(Boolean).join(' · ')}
                  </p>
                )}
                <div className="pm-side-actions">
                  {currentRun.waitsForYou && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void window.agentShip.approveLanding(projectId, currentRun.key)} title="It was built and reviewed: merge it into the project">
                      <Icon name="check" size={13} /> Land it
                    </button>
                  )}
                  {(currentRun.status === 'failed' || currentRun.status === 'attention') && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void window.agentShip.retryPlanTask(projectId, currentRun.key)}>
                      <Icon name="retry" size={13} /> Try again
                    </button>
                  )}
                  {currentRun.prUrl && (
                    <button type="button" className="btn btn-sm" onClick={() => window.open(currentRun.prUrl, '_blank')}>
                      <Icon name="external" size={13} /> Pull request
                    </button>
                  )}
                  {currentRun.runId && (
                    <button type="button" className="btn btn-sm" onClick={() => onOpenRun(currentRun.key)}>
                      <Icon name="eye" size={13} /> See it on the board
                    </button>
                  )}
                </div>
              </>
            ) : (
              <TaskEditor
                key={current.id}
                task={current}
                others={tasks.filter((t) => t.id !== current.id)}
                onEdit={(change) => edit(current.id, change)}
                onDelete={() => {
                  if (text !== null) save(removeTask(text, current.id))
                  setSelected(null)
                }}
              />
            )}
          </aside>
        )}
      </div>
    </div>
  )
}

/**
 * The decisions the plan rests on. Guesses show with their options, since they wait for the person; the ones the
 * person already made fold into one button, so a long list does not push the plan off the screen.
 */
function KnobStrip({ knobs, tried, busy, onTry }: { knobs: Knob[]; tried: Record<string, string>; busy: boolean; onTry: (knob: string, value: string) => void }): JSX.Element {
  const [all, setAll] = useState(false)
  const guessed = knobs.filter((k) => !k.settled).length
  const mine = knobs.length - guessed
  // One being tried stays open, so the person sees what they picked.
  const shown = knobs.filter((k) => all || !k.settled || k.id in tried)
  return (
    <div className="pm-knobs" role="group" aria-label="Decisions this plan rests on">
      <span className="pm-knobs-label" title="A tick is your choice; the rest were guessed for you. Click a guess's highlighted option to keep it, or another to see what it would change.">
        <Icon name="layers" size={13} /> Decisions
        {guessed > 0 && <span className="pm-knobs-guessed">{guessed} guessed</span>}
      </span>
      {mine > 0 && (
        <button
          type="button"
          className="pm-knobs-mine"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
          title={all ? 'Fold the decisions you made' : knobs.filter((k) => k.settled).map((k) => `${k.name}: ${k.value}`).join('\n')}
        >
          <Icon name="check" size={11} strokeWidth={3} /> {mine} yours
          <Icon name="chevron" size={11} className={all ? 'pm-knobs-open' : ''} />
        </button>
      )}
      {shown.map((k) => (
        <span key={k.id} className={`pm-knob${k.settled ? ' pm-knob-mine' : ''}`}>
          <span className="pm-knob-name" title={`${k.id}: ${k.settled ? 'your choice' : 'guessed for you'}`}>
            {k.settled ? <Icon name="check" size={11} strokeWidth={3} /> : <span className="pm-knob-q">?</span>}
            {k.name}
          </span>
          <span className="pm-seg">
            {k.options.map((o) => {
              // A knob the tried one forces shows its new value too.
              const trying = tried[k.id] === o
              const on = k.id in tried ? trying : k.value === o
              return (
                <button key={o} type="button" disabled={busy} aria-pressed={on} title={o} className={`${on ? 'pm-seg-on' : ''}${trying ? ' pm-seg-try' : ''}`} onClick={() => onTry(k.id, o)}>
                  {o}
                </button>
              )
            })}
          </span>
        </span>
      ))}
    </div>
  )
}

/** Why a task exists, in the person's own words, and the decisions it rests on. */
function TaskWhy({ task, why, knobs }: { task: PlanTask; why: Record<string, string>; knobs: Knob[] }): JSX.Element | null {
  if (task.covers === undefined && task.restsOn === undefined) return null
  const covers = (task.covers ?? []).filter((c) => why[c])
  const rests = (task.restsOn ?? []).map((id) => knobs.find((k) => k.id === id)).filter((k): k is Knob => Boolean(k))
  return (
    <div className="pm-why">
      {covers.length ? (
        covers.map((c) => (
          <p key={c} className="pm-why-words">
            <Icon name="user" size={12} /> {why[c]}
          </p>
        ))
      ) : (
        <p className="pm-why-none">
          <Icon name="alert" size={12} /> Nobody asked for this: the planner added it on its own.
        </p>
      )}
      {rests.length > 0 && (
        <p className="pm-why-rests">
          {rests.map((k) => (
            <span key={k.id} className="pm-why-chip">
              {k.name}: {k.value}
            </span>
          ))}
        </p>
      )}
    </div>
  )
}

function TaskEditor({ task, others, onEdit, onDelete }: { task: PlanTask; others: PlanTask[]; onEdit: (e: TaskEdit) => void; onDelete: () => void }): JSX.Element {
  const [title, setTitle] = useState(task.title)
  const [doneWhen, setDoneWhen] = useState(task.doneWhen)
  const needs = task.needs ?? []
  return (
    <>
      <label className="modal-field">
        Task {task.id}
        <input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== task.title && onEdit({ title })} />
      </label>
      <label className="modal-field">
        Done when
        <textarea rows={3} value={doneWhen} placeholder="Something you can check, like a test that passes" onChange={(e) => setDoneWhen(e.target.value)} onBlur={() => doneWhen !== task.doneWhen && onEdit({ doneWhen })} />
      </label>
      <fieldset className="pm-needs">
        <legend>Starts after</legend>
        {others.length === 0 && <span className="pm-needs-none">No other tasks</span>}
        {others.map((o) => {
          const on = needs.includes(o.id)
          return (
            <button key={o.id} type="button" aria-pressed={on} className={`pm-need${on ? ' pm-need-on' : ''}`} title={o.title} onClick={() => onEdit({ needs: on ? needs.filter((n) => n !== o.id) : [...needs, o.id] })}>
              {on && <Icon name="check" size={12} />} {o.id}. {o.title}
            </button>
          )
        })}
      </fieldset>
      <div className="pm-side-actions">
        <button type="button" className="btn btn-sm btn-ghost pm-delete" onClick={onDelete}>
          <Icon name="trash" size={13} /> Remove task
        </button>
      </div>
    </>
  )
}

const SCORE_NAMES = { works: 'Works', looks: 'Looks', feels: 'Feels' } as const

/**
 * What trying the result out found, waiting for the person (Suggest): three scores, the fixes it suggests, each
 * one ticked, and two answers. Nothing joins the plan until they pick.
 */
function FixesCard({ projectId, run }: { projectId: string; run: PlanRunState }): JSX.Element {
  const qa = run.qa!
  const fixes = qa.suggested ?? []
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set(fixes.map((_, i) => i)))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const more = qa.round < qa.maxRounds
  const toggle = (i: number): void =>
    setPicked((p) => {
      const next = new Set(p)
      if (!next.delete(i)) next.add(i)
      return next
    })
  async function answer(picks: number[]): Promise<void> {
    setBusy(true)
    setError('')
    const r = await window.agentShip.reviewFixes(projectId, picks)
    setBusy(false)
    if (!r.ok) setError(r.error ?? 'That did not work.')
  }
  return (
    <section className="pm-fixes" aria-label="Suggested fixes">
      <header className="pm-fixes-head">
        <Icon name="sparkle" size={15} />
        <strong>{qa.verdict === 'ship' ? 'Tried it out: ready to ship' : 'Tried it out'}</strong>
        {qa.scores &&
          (Object.keys(SCORE_NAMES) as (keyof typeof SCORE_NAMES)[]).map((k) => {
            const n = qa.scores![k]
            return (
              <span key={k} className={`pm-score pm-score-${n >= SHIP_SCORE ? 'ok' : n >= 6 ? 'mid' : 'low'}`}>
                {SCORE_NAMES[k]} <b>{n}</b>
              </span>
            )
          })}
        {qa.summary && (
          <span className="pm-fixes-said" title={qa.summary}>
            {qa.summary}
          </span>
        )}
      </header>
      <ul className="pm-fixes-list">
        {fixes.map((f, i) => (
          <li key={i}>
            <label title={[f.detail, f.doneWhen && `Done when: ${f.doneWhen}`].filter(Boolean).join('\n')}>
              <input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} disabled={busy} />
              <span>{f.title}</span>
              {f.detail && <small>{f.detail}</small>}
            </label>
          </li>
        ))}
      </ul>
      <footer className="pm-fixes-foot">
        <span className={error ? 'pm-fixes-err' : 'pm-fixes-next'} role={error ? 'alert' : undefined}>
          {error || (more ? 'After they land, it tries the result again.' : 'This was the last look.')}
        </span>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void answer([])}>
          Done, ship it
        </button>
        <button type="button" className="btn btn-sm btn-primary" disabled={busy || picked.size === 0} onClick={() => void answer([...picked].sort((a, b) => a - b))}>
          <Icon name="check" size={13} /> Build {picked.size} fix{picked.size === 1 ? '' : 'es'}
        </button>
      </footer>
    </section>
  )
}
