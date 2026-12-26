import { Composer as TalkBox } from '../voice/Composer'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { MindStep, MindView } from '../../../shared/live/mind'
import { Icon, type IconName } from '../components/Icon'
import { colorFor, formatAgo, formatTokens } from '../lib/agentColor'
import { livePip, PipBadge } from '../components/Pip'
import { Orbit } from './Orbit'
import { useControl, useMind, type SentNote } from './useLive'

type Look = 'orbit' | 'stream'
const LOOK_KEY = 'agent-ship:live-look'

/** Which way to watch, remembered on this machine. */
function useLook(): [Look, (l: Look) => void] {
  const [look, setLook] = useState<Look>(() => {
    try {
      return localStorage.getItem(LOOK_KEY) === 'stream' ? 'stream' : 'orbit'
    } catch {
      return 'orbit'
    }
  })
  return [
    look,
    (l) => {
      setLook(l)
      try {
        localStorage.setItem(LOOK_KEY, l)
      } catch {
        // not remembered; still switches
      }
    }
  ]
}

export interface LiveSubject {
  sessionId: string
  title: string
  subtitle: string
  /** From the CLI and the hook: what the session is doing right now. */
  working: boolean
  needsInput: boolean
  waitingFor: string
  live: boolean
  contextLimit?: number
}

const VERB: Record<string, string> = {
  Read: 'Read',
  Edit: 'Edited',
  MultiEdit: 'Edited',
  Write: 'Wrote',
  NotebookEdit: 'Edited',
  Bash: 'Ran',
  PowerShell: 'Ran',
  Grep: 'Searched',
  Glob: 'Listed',
  WebFetch: 'Fetched',
  WebSearch: 'Searched the web for',
  Task: 'Delegated',
  Agent: 'Delegated',
  TodoWrite: 'Updated its plan'
}

/** What a paused agent is about to do, as "wants to …". */
const INTENT: Record<string, string> = {
  Read: 'read',
  Edit: 'edit',
  MultiEdit: 'edit',
  Write: 'write',
  NotebookEdit: 'edit',
  Bash: 'run',
  PowerShell: 'run',
  Grep: 'search for',
  Glob: 'list',
  WebFetch: 'fetch',
  WebSearch: 'search the web for',
  Task: 'delegate',
  Agent: 'delegate',
  TodoWrite: 'update its plan'
}

const TOOL_ICON: Record<string, IconName> = {
  Read: 'file',
  Edit: 'pencil',
  MultiEdit: 'pencil',
  Write: 'pencil',
  NotebookEdit: 'pencil',
  Bash: 'terminal',
  PowerShell: 'terminal',
  Grep: 'search',
  Glob: 'search',
  WebSearch: 'search',
  WebFetch: 'external',
  Task: 'bot',
  Agent: 'bot',
  TodoWrite: 'list'
}

/** A path shown as its last two parts: enough to recognise, short enough to scan. */
function shortTarget(tool: string, target: string): string {
  if (/^(Read|Edit|MultiEdit|Write|NotebookEdit)$/.test(tool)) {
    const parts = target.split(/[\\/]/).filter(Boolean)
    return parts.slice(-2).join('/')
  }
  return target
}

type Row = { kind: 'step'; step: MindStep } | { kind: 'sent'; note: SentNote; delivered: boolean }

/**
 * Inside one agent: what it was asked, what it says, what it does and what came
 * back, live; its own plan and the files it touched; and the controls to step
 * in. What it thought is shown only where the transcript kept the words.
 */
export function MindPanel({ subject, active, compact }: { subject: LiveSubject; active: boolean; compact?: boolean }): JSX.Element {
  const view = useMind(subject.sessionId, active)
  const control = useControl()
  const state = control.states.get(subject.sessionId)
  const sent = control.sent.get(subject.sessionId) ?? []
  const paused = Boolean(state?.paused)
  const pending = state?.pending ?? []
  const [look, setLook] = useLook()
  /** A Codex step: watched from its own log, stopped through its run; it has no hook to pause or take notes. */
  const codex = view?.agent === 'codex'

  const rows = useMemo<Row[]>(() => {
    const steps: Row[] = (view?.steps ?? []).map((step) => ({ kind: 'step', step }))
    const notes: Row[] = sent.map((note) => ({ kind: 'sent', note, delivered: !(state?.queued ?? []).includes(note.text) }))
    const at = (r: Row): number => (r.kind === 'step' ? r.step.at : r.note.at)
    return [...steps, ...notes].sort((a, b) => at(a) - at(b))
  }, [view, sent, state])

  const status = paused
    ? pending.length
      ? { tone: 'needs', text: 'Paused before its next step' }
      : { tone: 'needs', text: 'Pausing at its next step…' }
    : subject.needsInput
      ? { tone: 'needs', text: subject.waitingFor ? `Waiting for you: ${subject.waitingFor}` : 'Waiting for you' }
      : subject.working
        ? { tone: 'run', text: 'Working' }
        : subject.live
          ? { tone: 'muted', text: 'Idle, session open' }
          : { tone: 'muted', text: 'Not running' }

  const limit = subject.contextLimit || 200_000
  const ctx = view ? Math.min(1, view.contextTokens / limit) : 0

  return (
    <section className={`mind${compact ? ' mind-compact' : ''}`} aria-label={`Live view of ${subject.title}`}>
      <header className="mind-head">
        <PipBadge {...livePip(subject, paused)} size={46} crew={colorFor(subject.sessionId).body} />
        <div className="mind-title">
          <strong title={subject.title}>{subject.title}</strong>
          <span>{subject.subtitle}</span>
        </div>
        <div className="mind-views" role="tablist" aria-label="How to watch it">
          <button type="button" role="tab" aria-selected={look === 'orbit'} className={`mind-view${look === 'orbit' ? ' mind-view-on' : ''}`} onClick={() => setLook('orbit')} title="The session as a star chart">
            <Icon name="sparkle" size={13} /> Orbit
          </button>
          <button type="button" role="tab" aria-selected={look === 'stream'} className={`mind-view${look === 'stream' ? ' mind-view-on' : ''}`} onClick={() => setLook('stream')} title="Every step, in order">
            <Icon name="list" size={13} /> Stream
          </button>
        </div>
        <span className={`mind-status mind-tone-${status.tone}`}>
          {status.tone === 'run' && <span className="mind-pulse" />}
          {status.text}
        </span>
      </header>

      {codex ? (
        <WatchOnly sessionId={subject.sessionId} canStop={subject.working} />
      ) : (
        <Controls sessionId={subject.sessionId} paused={paused} pending={pending.length > 0} canControl={subject.live || subject.working} stopping={Boolean(state?.stopping)} />
      )}

      {paused && pending.length > 0 && <PendingCard sessionId={subject.sessionId} tool={pending[0].tool} target={pending[0].target} since={pending[0].since} />}

      <div className={`mind-body${look === 'orbit' ? ' mind-body-orbit' : ''}`}>
        {look === 'orbit' ? <Orbit view={view} working={subject.working && !paused} /> : <Stream rows={rows} working={subject.working && !paused} view={view} />}
        {!compact && look === 'stream' && (
          <aside className="mind-side">
            <Plan view={view} />
            <Files view={view} />
            {view?.model && (
              <div className="mind-meta">
                <span>{view.model}</span>
                <span className="mind-ctx" title={`${formatTokens(view.contextTokens)} of about ${formatTokens(limit)} tokens of context in use`}>
                  <span style={{ width: `${Math.max(2, ctx * 100)}%` }} className={ctx > 0.85 ? 'mind-ctx-hot' : ''} />
                </span>
              </div>
            )}
          </aside>
        )}
      </div>

      {!codex && <Composer sessionId={subject.sessionId} disabled={!(subject.live || subject.working)} />}
    </section>
  )
}

/** A Codex step's controls: Stop ends the run it is a step of. Pausing and notes need Claude Code's hooks. */
function WatchOnly({ sessionId, canStop }: { sessionId: string; canStop: boolean }): JSX.Element {
  const { act } = useControl()
  const [stopping, setStopping] = useState(false)
  return (
    <div className="mind-controls">
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        disabled={!canStop || stopping}
        onClick={() => {
          setStopping(true)
          void act(sessionId, { kind: 'stop' }).then((ok) => !ok && setStopping(false))
        }}
        title="Stops the run this step is part of. What it changed so far is kept on its branch."
      >
        <Icon name="stop" size={11} /> {stopping ? 'Stopping…' : 'Stop'}
      </button>
      <span className="mind-controls-hint">
        <Icon name="bot" size={11} /> Codex: watch and stop. Pausing and notes work with Claude Code.
      </span>
    </div>
  )
}

function Controls({ sessionId, paused, pending, canControl, stopping }: { sessionId: string; paused: boolean; pending: boolean; canControl: boolean; stopping: boolean }): JSX.Element {
  const { act } = useControl()
  return (
    <div className="mind-controls">
      {paused ? (
        <button type="button" className="btn btn-sm btn-primary" onClick={() => void act(sessionId, { kind: 'resume' })}>
          <Icon name="play" size={11} /> Resume
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-sm"
          disabled={!canControl}
          onClick={() => void act(sessionId, { kind: 'pause' })}
          title="Holds the agent before its next action, until you resume it or allow that one action (up to 9 minutes, then it stops)"
        >
          <Icon name="pause" size={12} /> Pause
        </button>
      )}
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        disabled={!canControl || stopping}
        onClick={() => void act(sessionId, { kind: 'stop' })}
        title="Ends its turn cleanly at its next step. The session and its work are kept."
      >
        <Icon name="stop" size={11} /> {stopping ? 'Stopping…' : 'Stop'}
      </button>
      <span className="mind-controls-hint">{paused && !pending ? 'It stops before its next action.' : 'Notes reach it after its current step.'}</span>
    </div>
  )
}

function PendingCard({ sessionId, tool, target, since }: { sessionId: string; tool: string; target: string; since: number }): JSX.Element {
  const { act } = useControl()
  const [denying, setDenying] = useState(false)
  const [reason, setReason] = useState('')
  return (
    <div className="mind-pending" role="alert">
      <div className="mind-pending-head">
        <Icon name="pause" size={14} />
        <span>
          Wants to <strong>{INTENT[tool] ?? `use ${tool}`}</strong>
        </span>
        <span className="mind-pending-since">{formatAgo(since)}</span>
      </div>
      <code className="mind-pending-target">{target || tool}</code>
      {denying ? (
        <div className="mind-deny">
          <input
            autoFocus
            value={reason}
            placeholder="Why not, or what to do instead"
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && reason.trim()) void act(sessionId, { kind: 'deny', reason })
              if (e.key === 'Escape') setDenying(false)
            }}
          />
          <button type="button" className="btn btn-sm btn-primary" disabled={!reason.trim()} onClick={() => void act(sessionId, { kind: 'deny', reason })}>
            Refuse
          </button>
        </div>
      ) : (
        <div className="mind-pending-actions">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void act(sessionId, { kind: 'allow' })} title="This action runs; it pauses again before the next one">
            <Icon name="check" size={12} /> Allow, then pause
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setDenying(true)}>
            <Icon name="x" size={12} /> Refuse…
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void act(sessionId, { kind: 'resume' })}>
            Resume freely
          </button>
        </div>
      )}
    </div>
  )
}

function Stream({ rows, working, view }: { rows: Row[]; working: boolean; view: MindView | null }): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  // Follow the newest step, unless the person has scrolled up to read.
  useLayoutEffect(() => {
    const el = box.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [rows])

  if (!view) return <div className="mind-stream mind-empty">Reading the session…</div>
  if (!view.found) return <div className="mind-stream mind-empty">No transcript yet. It appears once the agent has done something.</div>

  const lastTool = [...rows].reverse().find((r) => r.kind === 'step' && r.step.kind === 'tool')
  return (
    <div
      className="mind-stream"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
    >
      {rows.length === 0 && <p className="mind-empty">Nothing yet.</p>}
      {rows.map((r) =>
        r.kind === 'sent' ? (
          <div key={`sent-${r.note.at}`} className="ms ms-sent">
            <span className="ms-who">You</span>
            <p>{r.note.text}</p>
            <span className="ms-delivery">{r.delivered ? 'delivered' : 'waiting for its next step'}</span>
          </div>
        ) : (
          <StepRow key={r.step.id} step={r.step} running={working && r === lastTool && r.step.ok === undefined} />
        )
      )}
      {working && <div className="ms ms-typing" aria-label="Working">
        <span />
        <span />
        <span />
      </div>}
    </div>
  )
}

function StepRow({ step, running }: { step: MindStep; running: boolean }): JSX.Element {
  const [open, setOpen] = useState(false)
  if (step.kind === 'prompt') {
    return (
      <div className="ms ms-prompt">
        <span className="ms-who">Asked</span>
        <p>{step.text}</p>
      </div>
    )
  }
  if (step.kind === 'thought') {
    return step.text ? (
      <button type="button" className={`ms ms-thought${open ? ' ms-open' : ''}`} onClick={() => setOpen((v) => !v)}>
        <span className="ms-thought-label">Thought</span>
        <span className="ms-thought-text">{step.text}</span>
      </button>
    ) : (
      <div className="ms ms-thought ms-thought-hidden" title="Claude Code kept that it thought here, not what it thought">
        <span className="ms-thought-label">Thought</span>
        <span className="ms-thought-text">not recorded</span>
      </div>
    )
  }
  if (step.kind === 'say') {
    return (
      <div className={`ms ms-say${open ? ' ms-open' : ''}`} onClick={() => setOpen((v) => !v)}>
        <p>{step.text}</p>
      </div>
    )
  }
  const tool = step.tool ?? ''
  const state = running ? 'running' : step.ok === false ? 'failed' : step.ok ? 'ok' : 'idle'
  return (
    <div className={`ms ms-tool ms-tool-${state}`} title={step.target}>
      <span className="ms-tool-icon">
        <Icon name={TOOL_ICON[tool] ?? 'code'} size={13} />
      </span>
      <span className="ms-verb">{VERB[tool] ?? tool}</span>
      {step.target && tool !== 'TodoWrite' && <code className="ms-target">{shortTarget(tool, step.target)}</code>}
      {step.diff && (
        <span className="ms-diff">
          <span className="diff-add">+{step.diff.added}</span> <span className="diff-del">−{step.diff.removed}</span>
        </span>
      )}
      <span className="ms-tool-state">
        {state === 'running' ? <span className="ms-spin" /> : state === 'failed' ? <Icon name="x" size={12} /> : state === 'ok' ? <Icon name="check" size={12} /> : null}
      </span>
      {step.error && <span className="ms-error">{step.error}</span>}
    </div>
  )
}

function Plan({ view }: { view: MindView | null }): JSX.Element {
  const todos = view?.todos ?? []
  const done = todos.filter((t) => t.status === 'completed').length
  return (
    <div className="mind-card">
      <h4>
        Its plan {todos.length > 0 && <span>{done}/{todos.length}</span>}
      </h4>
      {todos.length === 0 ? (
        <p className="mind-none">It has not written a todo list.</p>
      ) : (
        <ul className="mind-todos">
          {todos.map((t, i) => (
            <li key={i} className={`mind-todo mind-todo-${t.status}`}>
              <span className="mind-todo-box">{t.status === 'completed' ? <Icon name="check" size={10} strokeWidth={3} /> : null}</span>
              <span>{t.content}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Files({ view }: { view: MindView | null }): JSX.Element {
  const files = view?.files ?? []
  return (
    <div className="mind-card">
      <h4>
        Files {files.length > 0 && <span>{files.length}</span>}
      </h4>
      {files.length === 0 ? (
        <p className="mind-none">None touched yet.</p>
      ) : (
        <ul className="mind-files">
          {files.slice(0, 14).map((f) => (
            <li key={f.path} title={f.path}>
              <Icon name={f.edits ? 'pencil' : 'file'} size={11} />
              <span className="mind-file-name">{f.path.split(/[\\/]/).pop()}</span>
              <span className="mind-file-n">{f.edits ? `${f.edits} edit${f.edits === 1 ? '' : 's'}` : 'read'}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Composer({ sessionId, disabled }: { sessionId: string; disabled: boolean }): JSX.Element {
  const { act } = useControl()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    setText('')
    setError('')
  }, [sessionId])
  const send = async (): Promise<void> => {
    if (!text.trim()) return
    const ok = await act(sessionId, { kind: 'note', text })
    if (ok) setText('')
    else setError('Could not queue that note.')
  }
  // Type or talk: the note reaches the agent after its current step.
  return (
    <div className="mind-composer">
      <TalkBox
        id={`note:${sessionId}`}
        rows={1}
        value={text}
        onChange={setText}
        disabled={disabled}
        enterSends
        onSubmit={() => void send()}
        ariaLabel="A note for the agent"
        placeholder={disabled ? 'It is not running, so it cannot be steered.' : 'Tell it something: a fact, a correction, a new direction…'}
        end={
          <button type="button" className="btn btn-primary btn-sm" disabled={disabled || !text.trim()} onClick={() => void send()}>
            <Icon name="arrow" size={13} /> Send
          </button>
        }
      />
      {error && <span className="rd-error">{error}</span>}
    </div>
  )
}
