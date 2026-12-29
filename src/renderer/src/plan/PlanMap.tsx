import { isSignInError, SignInButton } from '../components/SignIn'
import { VoiceButton, withSpoken } from '../voice/VoiceButton'
import { Ink } from '../voice/Ink'
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { CheckGoals } from '../board/GoalBoard'
import { ask } from '../components/Confirm'
import { DEFAULT_MODE, MODE_META, modeSettings, parseMode, RUN_MODES, type RunMode } from '../../../shared/plan/mode'
import { addTask, analyzeGraph, applyNeeds, editTask, isQueue, normalizePlan, parsePlan, removeTask, sharesArea, stepsOf, type PlanTask, type TaskEdit } from '../../../shared/plan/planGraph'
import { landedOf, SHIP_SCORE, spentOf, statusLine, tokensOf, type CrewNote, type PlanRunState, type TaskRun, type TaskStatus } from '../../../shared/plan/planRun'
import { estimatePlan, suggestedLimit, typicalTaskUsd, type PlanEstimate } from '../../../shared/plan/estimate'
import { journeyOf } from '../../../shared/plan/journey'
import { Journey } from './Journey'
import { PlanCost } from './PlanCost'
import { PlanFlow, type TaskLook } from './PlanFlow'
import { askedFor, blastRadius, parseKnobs, setKnob, type Knob } from '../../../shared/plan/knobs'
import { goalName, goalOf, mixedNote } from '../../../shared/plan/goals'
import { parseQuality, QUALITIES, type Quality } from '../../../shared/models/router'
import { formatUsd } from '../../../shared/flows/runs'
import { Icon, type IconName } from '../components/Icon'
import { SpendLimit } from '../components/SpendLimit'
import { PipBadge } from '../components/Pip'

const LOOK: Record<TaskStatus | 'draft', { icon: IconName; label: string; tone: string }> = {
  draft: { icon: 'clock', label: 'Planned', tone: 'idle' },
  waiting: { icon: 'clock', label: 'Waiting', tone: 'idle' },
  running: { icon: 'code', label: 'Building', tone: 'run' },
  landing: { icon: 'flag', label: 'Shipping', tone: 'run' },
  landed: { icon: 'check', label: 'Shipped', tone: 'ok' },
  failed: { icon: 'alert', label: 'Failed', tone: 'bad' },
  blocked: { icon: 'alert', label: 'Blocked', tone: 'bad' },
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
  onClose,
  onInterview,
  onOpenRun,
  onStartOver,
  onPreview
}: {
  projectId: string
  projectName: string
  run: PlanRunState | null
  onClose: () => void
  onInterview: () => void
  onOpenRun: (key: string) => void
  /** The plan was started over: whatever is shown of its old run is gone. */
  onStartOver: () => void
  /** Opens App: the project's app, running, on its own screen. */
  onPreview: () => void
}): JSX.Element {
  const [text, setText] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  /** The spending limit the person chose. Null until they do: the plan's own figure stands. */
  const [typedLimit, setLimit] = useState<number | null>(null)
  /** The new work limit typed when the old one is used up. Empty until then: what the rest of the plan needs is offered. */
  const [raise, setRaise] = useState('')
  /** Remembered per project, like how much is handed over. */
  const [quality, setQualityState] = useState<Quality>(() => run?.quality ?? parseQuality(localStorage.getItem(`agentship.quality.${projectId}`)))
  /** How much the person hands over: who answers builders' questions, whether each goal is checked, what happens after. */
  const [mode, setModeState] = useState<RunMode>(() => run?.mode ?? parseMode(localStorage.getItem(`agentship.mode.${projectId}`)) ?? DEFAULT_MODE)
  const { afterBuild, checkGoals } = modeSettings(mode)
  const asked = useRef(false)
  /** What the plan rests on: OVERVIEW (knobs, must-haves) and DIRECTION (signature moments). */
  const [docs, setDocs] = useState<{ overview: string; direction: string } | null>(null)
  /** A knob being tried: what it would touch is shown before anything is written. */
  const [trial, setTrial] = useState<{ knob: string; value: string } | null>(null)
  const [flipping, setFlipping] = useState('')
  const setMode = (m: RunMode): void => {
    setModeState(m)
    localStorage.setItem(`agentship.mode.${projectId}`, m)
  }
  const setQuality = (q: Quality): void => {
    setQualityState(q)
    localStorage.setItem(`agentship.quality.${projectId}`, q)
  }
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
        const next = applyNeeds(cur, inferred.needs, inferred.areas)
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
  /** A decision the person points at in Choices: the tasks resting on it light up on the map. */
  const [pointKnob, setPointKnob] = useState<string | null>(null)
  const hit = new Set(preview?.radius.direct ?? (pointKnob ? tasks.filter((t) => t.restsOn?.includes(pointKnob)).map((t) => t.id) : []))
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
    setBusy(true)
    setError('')
    const r = await window.agentShip.startPlanRun({ projectId, limitUsd: limit, quality, mode })
    setBusy(false)
    if (!r.ok) setError(r.error)
  }

  /** The order before the last sorting, to put back. */
  const [unsorted, setUnsorted] = useState<string | null>(null)
  /** Asks what truly waits for what: a plan written as one queue often has tasks that could be built side by side. */
  async function untangle(): Promise<void> {
    if (text === null) return
    setBusy(true)
    setError('')
    setNote('Looking at what truly waits for what…')
    const found = await window.agentShip.inferPlanNeeds(projectId, text, true).catch(() => null)
    setBusy(false)
    if (!found?.inferred) {
      setNote('')
      return setError('Could not sort the plan. Nothing was changed.')
    }
    const next = applyNeeds(text, found.needs, found.areas, true)
    const [was, is] = [stepsOf(parsePlan(text)), stepsOf(parsePlan(next))]
    if (is >= was) return setNote('Each task really needs the one before it, so the order stays.')
    setUnsorted(text)
    save(next)
    setNote(`${was} steps became ${is}: agents build side by side where they can.`)
  }

  // What this plan will probably cost at the chosen quality, before anything is approved.
  // Goals with their own row, and the foundation's goals together: about one check each.
  const checked = useMemo(() => new Set(tasks.filter((t) => !t.done).map((t) => goalOf(t)).filter((s) => s !== 'other' && !s.startsWith('D'))).size, [tasks])
  const estimates = useMemo(() => Object.fromEntries(QUALITIES.map((q) => [q, estimatePlan(tasks, q, run, afterBuild, checkGoals ? { goals: checked, fix: mode === 'hands-off' } : undefined)])) as Record<Quality, PlanEstimate>, [tasks, run, afterBuild, checkGoals, checked, mode])
  const estimate = estimates[quality]
  // The limit offered is what this plan needs to finish and be tried out, not one figure for every plan.
  const suggested = suggestedLimit(estimate) || 10
  const limit = typedLimit ?? suggested

  // A finished run counts as done, unless the plan has since grown a task it never had.
  const open = tasks.filter((t) => !t.done && !run?.tasks.some((r) => r.key === t.key && r.status === 'landed'))
  const current = tasks.find((t) => t.id === selected) ?? null
  const currentRun = current ? statusOf(current) : undefined

  const line = graph.cycle
    ? `Tasks ${graph.cycle.join(' → ')} wait for each other. Remove one link to continue.`
    : run
      ? statusLine(run)
      : tasks.length
        ? [`${tasks.length} task${tasks.length === 1 ? '' : 's'}. Nothing runs until you approve.`, mixedNote(tasks)].filter(Boolean).join(' ')
        : 'No tasks yet.'

  // Every goal, in the person's words: must-haves first, then the moments people remember.
  const goals = useMemo(() => Object.keys(why).map((id) => ({ id, name: goalName(why[id]) })), [why])
  const taskLook = useCallback(
    (t: PlanTask): TaskLook => {
      const r = statusOf(t)
      const status = r?.status ?? (t.done ? 'landed' : 'draft')
      const lk = LOOK[status]
      // What it waits for is what its line comes from: no need to say it again.
      const detail = (r?.status === 'waiting' ? '' : r?.reason) ?? (r && !['waiting', 'landed'].includes(r.status) ? lk.label : !t.done && !t.doneWhen ? 'Say how to tell it is done' : '')
      return {
        tone: lk.tone as TaskLook['tone'],
        icon: lk.icon,
        label: lk.label,
        detail,
        loop: graph.cycle?.includes(t.id),
        fix: t.polishRound !== undefined,
        hit: hit.has(t.id),
        dim: Boolean(preview || pointKnob) && !hit.has(t.id) && !near.has(t.id)
      }
    },
    // hit and near follow preview and pointKnob.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [statusOf, graph.cycle, preview, pointKnob]
  )

  let action: JSX.Element | null = null
  if (live) {
    action = (
      <button type="button" className="btn" onClick={() => void window.agentShip.stopPlanRun(projectId)}>
        <Icon name="pause" size={14} /> Stop
      </button>
    )
  } else if (run?.status === 'budget' && run.limitUsd > 0) {
    // The limit is in the header's pill for every state; here it is the next step, so it is one field away.
    // Enough for what is left of the plan and a look at the result, on top of what is already spent.
    const enoughFor = Math.max(Math.ceil(run.limitUsd) + 1, Math.ceil(spentOf(run) + suggestedLimit(estimate)))
    const value = raise || String(enoughFor)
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
      <button type="button" className="btn btn-primary" disabled={busy || Boolean(graph.cycle)} onClick={() => void approve()}>
        <Icon name="check" size={14} /> {busy ? 'Starting…' : 'Approve and build'}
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
        <div className="pm-title">
          <h2>{projectName}</h2>
          <p className={`pm-status${graph.cycle ? ' pm-status-bad' : ''}`} role="status" title={line}>
            {line}
          </p>
        </div>
        <Journey journey={journeyOf({ hasPlan: tasks.length > 0, run })} onStep={(st) => (st === 'preview' ? onPreview() : st === 'build' || st === 'check' ? onClose() : st === 'describe' || st === 'pick' ? onInterview() : undefined)} />
        {run && run.limitUsd > 0 && run.status !== 'finished' ? (
          <SpendLimit
            spent={spentOf(run)}
            limit={run.limitUsd}
            carriesOn={run.status === 'budget'}
            note={live ? 'Holds from this moment. Nothing stops for it.' : run.status === 'budget' ? 'What ran out carries on where it stopped.' : 'Holds once you continue.'}
            onSet={(usd) => window.agentShip.setPlanLimit(projectId, usd)}
          />
        ) : (
          run && (
            <span className="pm-spend" title={`${tokensOf(run).toLocaleString()} tokens`}>
              {formatUsd(spentOf(run))}
              {landedOf(run) > 0 && <small>{formatUsd(spentOf(run) / landedOf(run))} per task</small>}
            </span>
          )
        )}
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
          {estimate.tasks > 0 && <PlanCost quality={quality} estimates={estimates} limit={limit} suggested={suggested} typed={typedLimit !== null} onQuality={setQuality} onLimit={setLimit} />}
        </div>
      )}

      {run?.qa?.status === 'review' && <FixesCard key={`${run.qa.round}`} projectId={projectId} run={run} />}

      {knobs.length > 0 && (
        <Choices
          knobs={knobs}
          tasks={tasks}
          onPoint={setPointKnob}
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
          {error && isSignInError(error) ? (
            <>
              Claude needs you to sign in again. <SignInButton small />
            </>
          ) : (
            <>
              {error || note}
              {!error && unsorted !== null && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    save(unsorted)
                    setUnsorted(null)
                    setNote('')
                  }}
                >
                  <Icon name="undo" size={13} /> Undo
                </button>
              )}
            </>
          )}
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
            <PlanFlow tasks={tasks} goals={goals} look={taskLook} selected={selected} onSelect={(id) => setSelected((cur) => (cur === id ? null : id))} onClear={() => setSelected(null)}>
              {tasks.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm"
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
              {!run && isQueue(tasks) && (
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void untangle()} title="Every task waits for the one before. An agent checks which really have to, and lets the rest be built side by side. Costs a few cents at most, and you can undo it.">
                  <Icon name="split" size={13} /> Build side by side
                </button>
              )}
            </PlanFlow>
          )}
          {live && Boolean(run?.crew?.length) && <CrewLine notes={run!.crew!} />}
        </div>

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
                  {currentRun.status === 'failed' && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void window.agentShip.retryPlanTask(projectId, currentRun.key)}>
                      <Icon name="retry" size={13} /> Try again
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

const CREW_ICON: Record<CrewNote['kind'], IconName> = { overlap: 'split', landed: 'flag', said: 'radio', guided: 'radio' }
const crewWords = (n: CrewNote): string =>
  n.kind === 'guided' ? `Orchestrator to task ${n.to.join(', ')}: ${n.text}` : n.kind === 'overlap' ? `Tasks ${n.from} and ${n.to.join(', ')} both change ${n.text}, and know it` : n.kind === 'landed' ? `${n.text} landed. Told task ${n.to.join(', ')}` : `Task ${n.from} to ${n.to.join(', ')}: ${n.text}`

/** What the agents building right now last told each other. */
function CrewLine({ notes }: { notes: readonly CrewNote[] }): JSX.Element {
  const [open, setOpen] = useState(false)
  const last = notes[notes.length - 1]
  return (
    <div className="cr">
      {open && notes.length > 1 && (
        <ul className="cr-list" aria-label="What the agents told each other">
          {notes.slice(0, -1).slice(-5).map((n) => (
            <li key={`${n.at}${n.kind}${n.from}${n.text}`}>
              <Icon name={CREW_ICON[n.kind]} size={13} />
              <span title={crewWords(n)}>{crewWords(n)}</span>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="cr-line" aria-expanded={open} title={`Agents building at the same time tell each other what matters. ${crewWords(last)}`} onClick={() => setOpen(!open)}>
        <Icon name={CREW_ICON[last.kind]} size={13} />
        <span>{crewWords(last)}</span>
      </button>
    </div>
  )
}

/**
 * The decisions the plan rests on, as a deck of small cards: each shows one decision and the option in use, whole.
 * Folded, it is one line. Guesses wait for the person, so the deck opens on its own while any are left. A card opens
 * to its other options; pointing at one lights the tasks resting on it on the map.
 */
function Choices({
  knobs,
  tasks,
  tried,
  busy,
  onTry,
  onPoint
}: {
  knobs: Knob[]
  tasks: PlanTask[]
  tried: Record<string, string>
  busy: boolean
  onTry: (knob: string, value: string) => void
  onPoint: (knob: string | null) => void
}): JSX.Element {
  const guessed = knobs.filter((k) => !k.settled).length
  const mine = knobs.length - guessed
  const [show, setShow] = useState<boolean | null>(null)
  const open = show ?? guessed > 0
  const [card, setCard] = useState<string | null>(null)
  const rests = (id: string): number => tasks.filter((t) => t.restsOn?.includes(id)).length
  // Guesses first: they are the ones that wait for the person.
  const order = [...knobs].sort((a, b) => Number(a.settled) - Number(b.settled))
  return (
    <div className={`ch${open ? ' ch-open' : ''}`} role="group" aria-label="Decisions this plan rests on">
      <button type="button" className="ch-bar" aria-expanded={open} onClick={() => setShow(!open)}>
        <span className="ch-title">Choices</span>
        {mine > 0 && (
          <span className="ch-count ch-count-mine" title="Decisions you made">
            <Icon name="check" size={11} strokeWidth={3} /> {mine} yours
          </span>
        )}
        {guessed > 0 && (
          <span className="ch-count ch-count-guess" title="Picked for you: keep them or change them">
            {guessed} to confirm
          </span>
        )}
        <Icon name="chevron" size={13} className="ch-chev" />
      </button>
      {open && (
        <div className="ch-deck" onMouseLeave={() => onPoint(null)}>
          {order.map((k) => {
            const trying = k.id in tried
            const value = trying ? tried[k.id] : k.value
            const n = rests(k.id)
            const isOpen = card === k.id
            return (
              <div key={k.id} className={`ch-card${k.settled ? '' : ' ch-guess'}${trying ? ' ch-trying' : ''}${isOpen ? ' ch-card-open' : ''}`} onMouseEnter={() => onPoint(k.id)}>
                <button type="button" className="ch-face" aria-expanded={isOpen} onClick={() => setCard(isOpen ? null : k.id)} title={`${k.settled ? 'Your choice.' : 'Picked for you: keep it or pick another.'}${n ? ` ${n} task${n === 1 ? ' rests' : 's rest'} on it.` : ''}`}>
                  <span className="ch-name">
                    {k.settled ? <Icon name="check" size={11} strokeWidth={3} /> : <i className="ch-q" />}
                    {k.name}
                  </span>
                  <span className="ch-value">{value}</span>
                </button>
                {isOpen && (
                  <div className="ch-options" role="radiogroup" aria-label={k.name}>
                    {k.options.map((o) => {
                      const on = o === value
                      return (
                        <button key={o} type="button" role="radio" aria-checked={on} disabled={busy} className={`ch-opt${on ? ' ch-opt-on' : ''}`} onClick={() => onTry(k.id, o)}>
                          <span className="ch-dot" />
                          <span className="ch-opt-text">{o}</span>
                          {on && !k.settled && !trying && <span className="ch-keep">Keep</span>}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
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
      <span className="pm-why-label">For your goal</span>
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
  const titleRef = useRef<HTMLInputElement>(null)
  const [doneWhen, setDoneWhen] = useState(task.doneWhen)
  const needs = task.needs ?? []
  const [adding, setAdding] = useState(false)
  // Not the ones changing everything: they come first or last for every task alike.
  const shares = task.area?.includes('all') ? [] : others.filter((o) => !o.area?.includes('all') && sharesArea(task, o))
  return (
    <>
      <label className="modal-field">
        Task {task.id}: what it builds
        <span className="ivh-box ivh-box-line">
          <input ref={titleRef} value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== task.title && onEdit({ title })} />
          <Ink id={`task:${task.id}`} value={title} field={titleRef} />
          <span className="ivh-mic">
            <VoiceButton
              id={`task:${task.id}`}
              onText={(t) => {
                const next = withSpoken(title, t)
                setTitle(next)
                onEdit({ title: next })
              }}
            />
          </span>
        </span>
      </label>
      <label className="modal-field">
        Done when (how a builder proves it)
        <textarea rows={3} value={doneWhen} placeholder="Something you can check, like a test that passes" onChange={(e) => setDoneWhen(e.target.value)} onBlur={() => doneWhen !== task.doneWhen && onEdit({ doneWhen })} />
      </label>
      <fieldset className="pm-needs">
        <legend>Starts after</legend>
        {needs.length === 0 && !adding && <span className="pm-needs-none">Nothing: it can start at once</span>}
        {others
          .filter((o) => adding || needs.includes(o.id))
          .map((o) => {
            const on = needs.includes(o.id)
            return (
              <button key={o.id} type="button" aria-pressed={on} className={`pm-need${on ? ' pm-need-on' : ''}`} title={on ? `${o.title}. Click to stop waiting for it.` : o.title} onClick={() => onEdit({ needs: on ? needs.filter((n) => n !== o.id) : [...needs, o.id] })}>
                <Icon name={on ? 'check' : 'plus'} size={12} /> <span>{o.title}</span>
              </button>
            )
          })}
        {others.length > needs.length && (
          <button type="button" className="pm-need-more" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            {adding ? 'Done' : 'Change'}
          </button>
        )}
      </fieldset>
      {shares.length > 0 && (
        <p className="pm-shares" title="They change the same part of the app, so they are never built at the same time.">
          <Icon name="layers" size={13} />
          <span>
            Takes turns with {shares.map((o) => o.title).join(', ')}: same part of the app
          </span>
        </p>
      )}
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
          {error || (more ? 'After they ship, it tries the result again.' : 'This was the last look.')}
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
