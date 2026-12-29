// The crew's radio: agents building at the same time hear about each other while it still helps, instead of finding out
// when their work is merged. Three things are worth a word: two are changing the same file, a task's work has landed,
// and something a builder said with `echo "CREW: ..."`. Nothing is sent when nothing is relevant, so it costs nothing then.
//
// Agents never talk to each other: everything passes here. What to say, and to whom, is the orchestrator's to decide (an
// agent, orchestrator.ts), a few seconds' worth of news at a time. It is not asked where there is nothing to decide (one
// other agent, told a plain fact), and when it cannot answer, the same news goes out by rule, so none is lost.
//
// It listens to the hook events Live already gets, and speaks through the same hook (live/control.ts). A builder with no
// hook (Codex, or Live switched off) is told at its next prompt instead.
import path from 'node:path'
import type { RunEvent } from '../../shared/flows/runs'
import type { CrewNote } from '../../shared/plan/planRun'
import type { AtWork, Message } from './orchestrator'
import { LAND_FLOW, PLAN_TASK_FLOW } from '../../shared/flows/patterns'

export interface CrewRadioDeps {
  /** Says something to a session at its next tool call. */
  tell(sessionId: string, text: string): void
  /** Takes back what a session has not heard yet. */
  untell(sessionId: string): string[]
  /** Whether a session hears notes while it works. One that does not is told at its next prompt. */
  hears?(sessionId: string): boolean
  /** The files a landed branch brought in. */
  filesOf(projectPath: string, branch: string): Promise<string[]>
  /** What the task behind a branch is, when a plan knows. */
  taskOf?(projectId: string, branch: string): { id: string; title: string; summary?: string } | undefined
  note?(projectId: string, note: CrewNote): void
  now?(): number
  /** Asks the orchestrator who should hear what. Null: it could not say, or there is no money for it. Left out: rules only. */
  decide?(project: { id: string; path: string }, builders: AtWork[], news: string[]): Promise<Message[] | null>
  /** How long news is gathered before the orchestrator is asked. */
  gatherMs?: number
}

/** Something that happened, and who hears what about it when rules decide. */
interface News {
  fact: string
  /** The orchestrator may word this its own way, but these may not be left without a word. */
  must: string[]
  byRule: { to: string; text: string }[]
  note: Omit<CrewNote, 'at'>
}

interface Builder {
  runId: string
  projectId: string
  projectPath: string
  /** "3" or "3, 4". */
  ids: string
  title: string
  brief: string
  cwd: string
  sessionId: string
  /** Files it has changed, relative to the project. */
  files: Set<string>
  /** What it is to be told at its next prompt. */
  waiting: string[]
  /** What it told the others: one that starts beside it hears that too. */
  said: string[]
}

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** `echo "CREW: ..."`: how a builder says something, with nothing but the shell it already has. */
const SAID = /^\s*echo\s+(["'])CREW:\s*([\s\S]+?)(?:\1|$)/
/** One builder's messages, at most: it is there for the few changes others stand on. */
const MAX_SAID = 5
const FROM = 'From the orchestrator, which sees every agent building this project right now. Take it into account and carry on; it is not a new task:'
/** News that comes together is decided together. */
const GATHER_MS = 4000

const plain = (s: string, n: number): string => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
const list = (files: readonly string[], n = 8): string => files.slice(0, n).join(', ') + (files.length > n ? ` and ${files.length - n} more` : '')

const saying = (b: Builder, said: string): string => `the agent building task ${b.ids} (${b.title}) says: "${said}"`

export class CrewRadio {
  private readonly builders = new Map<string, Builder>()
  private readonly landings = new Map<string, { projectId: string; projectPath: string; branch: string }>()
  private readonly overlaps = new Set<string>()
  /** Per project: news the orchestrator has not been asked about yet, and whether it is being asked now. */
  private readonly inbox = new Map<string, News[]>()
  private readonly asking = new Set<string>()

  constructor(private readonly deps: CrewRadioDeps) {}

  /** Every engine event passes through here. */
  async onRun(e: RunEvent): Promise<void> {
    if (e.type === 'run.started') {
      if (e.flowSlug === LAND_FLOW) this.landings.set(e.runId, { projectId: e.projectId, projectPath: e.projectPath, branch: e.inputs.branch ?? '' })
      if (e.flowSlug === PLAN_TASK_FLOW) {
        // What the ones at work have already said is not in the base yet: a builder that starts now could not know.
        const heard = this.others(e.projectId, e.runId).flatMap((o) => o.said.map((s) => saying(o, s)))
        this.builders.set(e.runId, { runId: e.runId, projectId: e.projectId, projectPath: e.projectPath, ids: (e.inputs.ids ?? '').split(',').join(', '), title: plain(e.inputs.task?.split('\n')[0] ?? '', 90), brief: e.inputs.task ?? '', cwd: '', sessionId: '', files: new Set(), waiting: heard, said: [] })
      }
      return
    }
    const b = this.builders.get(e.runId)
    if (b && e.type === 'node.started' && e.nodeId === 'build') {
      b.sessionId = e.sessionId ?? ''
      b.cwd = e.cwd
    }
    // Not at its keyboard: what it has not heard is kept for its next prompt.
    if (b && e.type === 'node.finished' && e.nodeId === 'build' && b.sessionId) {
      b.waiting.push(...this.deps.untell(b.sessionId))
      b.sessionId = ''
    }
    if (e.type !== 'run.finished') return
    const landing = this.landings.get(e.runId)
    this.landings.delete(e.runId)
    this.builders.delete(e.runId)
    for (const k of this.overlaps) if (k.includes(e.runId)) this.overlaps.delete(k)
    if (landing && e.status === 'passed') await this.landed(landing)
  }

  /** Every hook event passes through here. */
  onHook(e: { sessionId: string; hookEvent: string; toolName: string; toolTarget?: string }): void {
    if (e.hookEvent !== 'PreToolUse' || !e.toolTarget) return
    const me = [...this.builders.values()].find((b) => b.sessionId && b.sessionId === e.sessionId)
    if (!me) return
    if (EDITS.has(e.toolName)) return this.edited(me, e.toolTarget)
    const said = e.toolName === 'Bash' ? plain(SAID.exec(e.toolTarget)?.[2] ?? '', 260) : ''
    if (!said || me.said.length >= MAX_SAID) return
    me.said.push(said)
    const others = this.others(me.projectId, me.runId)
    const text = saying(me, said)
    this.post(me, { fact: text, must: [], byRule: others.map((o) => ({ to: o.runId, text })), note: { kind: 'said', from: me.ids, to: others.map((o) => o.ids), text: said } })
  }

  /** What a builder has not heard yet, for the start of its next prompt. */
  take(runId: string): string {
    const b = this.builders.get(runId)
    if (!b?.waiting.length) return ''
    const out = `${FROM}\n${b.waiting.map((w) => `- ${w}`).join('\n')}`
    b.waiting = []
    return out
  }

  private edited(me: Builder, target: string): void {
    const file = path.relative(me.cwd, path.resolve(me.cwd, target)).replace(/\\/g, '/')
    // The plan's own files are changed by every task: they merge by rule.
    if (!file || file.startsWith('..') || path.isAbsolute(file) || file.startsWith('planning/')) return
    me.files.add(file)
    for (const o of this.others(me.projectId, me.runId)) {
      if (!o.files.has(file)) continue
      const key = `${[me.runId, o.runId].sort().join(' ')} ${file}`
      if (this.overlaps.has(key)) continue
      this.overlaps.add(key)
      const about = (x: Builder): string => `the agent building task ${x.ids} (${x.title}) is also changing ${file}. Keep your change to it small and in one place, and do not move or reformat what is not yours: the two are merged later.`
      this.post(me, {
        fact: `Tasks ${me.ids} and ${o.ids} are both changing ${file}. The two are merged later.`,
        must: [me.runId, o.runId],
        byRule: [{ to: me.runId, text: about(o) }, { to: o.runId, text: about(me) }],
        note: { kind: 'overlap', from: me.ids, to: [o.ids], text: file }
      })
    }
  }

  private async landed(l: { projectId: string; projectPath: string; branch: string }): Promise<void> {
    const others = this.others(l.projectId)
    if (!others.length || !l.branch) return
    const files = (await this.deps.filesOf(l.projectPath, l.branch).catch(() => [])).filter((f) => !f.startsWith('planning/'))
    const task = this.deps.taskOf?.(l.projectId, l.branch)
    const what = task ? `task ${task.id} (${plain(task.title, 90)})` : `"${l.branch}"`
    const said = task?.summary ? ` Its builder said: "${plain(task.summary, 300)}"` : ''
    const landed = `${what} has landed. It changed ${files.length ? list(files) : 'nothing outside the plan'}.${said}`
    this.post(
      { projectId: l.projectId, projectPath: l.projectPath },
      {
        fact: landed,
        must: others.filter((o) => files.some((f) => o.files.has(f))).map((o) => o.runId),
        byRule: others.map((o) => {
          const both = files.filter((f) => o.files.has(f))
          return { to: o.runId, text: `${landed}${both.length ? ` You are changing ${list(both)} too.` : ''} It is merged into your branch before your tests run, so do not build it again or copy it over.` }
        }),
        note: { kind: 'landed', from: task?.id ?? l.branch, to: others.map((o) => o.ids), text: task?.title ?? l.branch }
      }
    )
  }

  /** News arrives. With somebody to decide about, it waits a moment for the orchestrator; otherwise it goes out now. */
  private post(p: { projectId: string; projectPath: string }, n: News): void {
    if (!n.byRule.length) return
    const queue = this.inbox.get(p.projectId)
    if (queue) return void queue.push(n)
    if (!this.deps.decide || (n.byRule.length < 2 && !n.must.length)) return this.byRule(p.projectId, [n])
    this.inbox.set(p.projectId, [n])
    if (!this.asking.has(p.projectId)) this.gather(p)
  }

  private gather(p: { projectId: string; projectPath: string }): void {
    this.asking.add(p.projectId)
    const t = setTimeout(() => void this.ask(p), this.deps.gatherMs ?? GATHER_MS)
    t.unref?.()
  }

  private async ask(p: { projectId: string; projectPath: string }): Promise<void> {
    const news = this.inbox.get(p.projectId) ?? []
    this.inbox.delete(p.projectId)
    const here = this.others(p.projectId)
    // Those it was about may have finished meanwhile.
    const live = news.filter((n) => n.byRule.some((r) => this.builders.has(r.to)))
    if (live.length && here.length) {
      const shown = here.map((b) => ({ ids: b.ids, title: b.title, brief: b.brief, files: [...b.files] }))
      const said = await this.deps.decide!({ id: p.projectId, path: p.projectPath }, shown, live.map((n) => n.fact)).catch(() => null)
      if (said) this.asDecided(p.projectId, here, live, said)
      else this.byRule(p.projectId, live)
    }
    if (this.inbox.has(p.projectId)) this.gather(p)
    else this.asking.delete(p.projectId)
  }

  private asDecided(projectId: string, here: readonly Builder[], news: readonly News[], messages: readonly Message[]): void {
    const told = new Set<string>()
    for (const m of messages) {
      const to = here.filter((b) => m.to.includes(b.ids) && this.builders.has(b.runId))
      if (!to.length) continue
      to.forEach((b) => told.add(b.runId))
      this.tell(to, m.text)
      this.note(projectId, { kind: 'guided', from: '', to: to.map((b) => b.ids), text: m.text })
    }
    // Two agents in one file must both know, whatever the orchestrator thought worth saying.
    for (const n of news) for (const r of n.byRule) if (n.must.includes(r.to) && !told.has(r.to)) this.deliver(r)
  }

  private byRule(projectId: string, news: readonly News[]): void {
    for (const n of news) {
      n.byRule.forEach((r) => this.deliver(r))
      this.note(projectId, n.note)
    }
  }

  private deliver(r: { to: string; text: string }): void {
    const b = this.builders.get(r.to)
    if (b) this.tell([b], r.text)
  }

  private others(projectId: string, except = ''): Builder[] {
    return [...this.builders.values()].filter((b) => b.projectId === projectId && b.runId !== except)
  }

  private tell(to: readonly Builder[], text: string): void {
    for (const b of to) {
      if (b.sessionId && (this.deps.hears?.(b.sessionId) ?? true)) this.deps.tell(b.sessionId, text)
      else b.waiting.push(text)
    }
  }

  private note(projectId: string, n: Omit<CrewNote, 'at'>): void {
    if (n.to.length) this.deps.note?.(projectId, { at: this.deps.now?.() ?? Date.now(), ...n })
  }
}

/** How notes read when they reach an agent in the middle of its work. */
export const crewText = (notes: readonly string[]): string => `${FROM}\n${notes.map((n) => `- ${n}`).join('\n')}`
