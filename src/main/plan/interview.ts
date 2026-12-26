// The planning interview's engine. One real Claude session per interview,
// resumed for every answer, so the interviewer keeps the whole conversation
// and the repo it has already read. Each turn returns structured JSON that
// shared/plan/interview.ts validates and folds into the plan state; this file
// owns the session, the money, and the one write at the end.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentAdapter } from '../engine/adapter'
import {
  applyTurn,
  compilePackage,
  editSection,
  emptySections,
  parseTurn,
  pickedOption,
  readinessOf,
  reviseAssumptions,
  TURN_SCHEMA,
  type AssumptionChange,
  type InterviewState,
  type PackageFile
} from '../../shared/plan/interview'
import { PLAN_RULES, PLAN_TEMPLATE, templateForPrompt } from '../../shared/plan/planTemplate'
import { brief } from '../../shared/crew'
import { route, type Quality } from '../../shared/models/router'
import { MONEY, ROUNDS } from '../../../config/limits'

/** The whole interview, the planner's pass included. A plan is the cheapest place to buy quality. */
export const INTERVIEW_CAP_USD = MONEY.interviewCapUsd
export const INTERVIEW_MAX_TURNS = ROUNDS.interviewTurns
/** A turn is never started with less than this left, as the run engine does. */
const MIN_TURN_USD = 0.02
const MAX_ANSWER_CHARS = 8_000

/** Who speaks in a turn: the creative director opens, the interviewer asks, the lead planner closes. */
type TurnRole = 'director' | 'interview' | 'planner'
/** A turn's own limits, by how much it has to think and write. */
const TURN_LIMITS: Record<TurnRole, { usd: number; ms: number }> = {
  director: { usd: 1.5, ms: 420_000 },
  interview: { usd: 0.6, ms: 300_000 },
  planner: { usd: 3, ms: 900_000 }
}

const KNOWN_KEYS: ReadonlySet<string> = new Set(PLAN_TEMPLATE.flatMap((d) => d.sections.map((s) => `${d.id}/${s.id}`)))
const sectionKeys = (): string => [...KNOWN_KEYS].join(', ')

export function interviewerPrompt(idea: string, projectName: string): string {
  return brief('interviewer', 'start', {
    project: projectName ? ` ${brief('interviewer', 'project', { name: projectName })}` : '',
    rules: PLAN_RULES,
    template: templateForPrompt(),
    keys: sectionKeys(),
    idea: idea.trim() || brief('interviewer', 'no-idea')
  })
}

export function answerPrompt(answer: string, edited: string[]): string {
  const said = brief('interviewer', 'answer', { answer: answer.trim() })
  return edited.length ? `${said}\n\n${brief('interviewer', 'answer-edited', { sections: edited.join(', ') })}` : said
}

/** After the person settled assumptions themselves: the plan is made to match, and nothing more is asked. */
export function settlePrompt(said: readonly string[], edited: readonly string[]): string {
  return brief('interviewer', 'settle', {
    said: said.map((s) => `- ${s}`).join('\n'),
    edited: edited.length ? brief('interviewer', 'settle-edited', { sections: edited.join(', ') }) : ''
  })
}

/** The closing turn: the lead planner lays the build out from everything that was said. */
export const PLAN_PASS_PROMPT = brief('planner', 'close-interview', { rules: PLAN_RULES })

interface Live {
  state: InterviewState
  projectPath: string
  projectName: string
  sessionId: string
  /** A turn has succeeded, so the session exists and can be resumed. */
  started: boolean
  abort: AbortController | null
  quality: Quality
}

export interface StartInterview {
  projectId: string
  projectPath: string
  projectName: string
  idea: string
  /** What to spend for. Absent: balanced. */
  quality?: Quality
}

export type WriteResult = { ok: true; files: string[] } | { ok: false; error: string; existing?: string[] }

export class InterviewManager {
  private readonly live = new Map<string, Live>()
  constructor(
    private readonly adapter: AgentAdapter,
    private readonly opts: { capUsd?: number; turnCapUsd?: number; maxTurns?: number; /** What the agent is doing right now, one short line at a time. */ onActivity?: (id: string, line: string) => void } = {}
  ) {}

  get(id: string): InterviewState | null {
    return this.live.get(id)?.state ?? null
  }

  async start(a: StartInterview): Promise<InterviewState> {
    const id = crypto.randomUUID()
    const cap = this.opts.capUsd ?? INTERVIEW_CAP_USD
    const sections = emptySections()
    const state: InterviewState = {
      id,
      projectId: a.projectId,
      status: 'working',
      messages: [],
      sections,
      assumptions: [],
      choices: [],
      spentUsd: 0,
      capUsd: cap,
      turns: 0,
      maxTurns: this.opts.maxTurns ?? INTERVIEW_MAX_TURNS,
      ...readinessOf(sections)
    }
    const live: Live = { state, projectPath: a.projectPath, projectName: a.projectName, sessionId: crypto.randomUUID(), started: false, abort: null, quality: a.quality ?? 'balanced' }
    this.live.set(id, live)
    // With an idea to work from, the first turn is the concept: the creative director's.
    return this.turn(live, interviewerPrompt(a.idea, a.projectName), a.idea.trim() ? { role: 'user', text: a.idea.trim() } : null, false, a.idea.trim() ? 'director' : 'interview')
  }

  async answer(id: string, text: string): Promise<InterviewState> {
    const live = this.live.get(id)
    if (!live) return this.missing()
    const answer = String(text ?? '').trim().slice(0, MAX_ANSWER_CHARS)
    if (!answer) return this.fail(live, 'Type an answer first.')
    if (live.state.status === 'working') return this.fail(live, 'The interviewer is still thinking.')
    if (live.state.status === 'stopped' || live.state.status === 'finished') return this.fail(live, 'This interview has ended.')
    if (live.state.turns >= live.state.maxTurns) return this.fail(live, 'That is the most questions this interview asks. Finish it to fill in the rest.')
    const edited = live.state.sections.filter((s) => s.edited).map((s) => s.key)
    const last = live.state.messages.at(-1)
    const asked = last?.role === 'agent' ? last : undefined
    const picked = pickedOption(asked?.options, answer)
    const choice = asked && picked ? `${asked.text.split('\n')[0].slice(0, 160)} **${picked.label}**` : null
    // Resending after a failed turn is the same choice, not a second one.
    if (choice && !live.state.choices.includes(choice)) live.state = { ...live.state, choices: [...live.state.choices, choice] }
    return this.turn(live, answerPrompt(answer, edited), { role: 'user', text: answer })
  }

  /**
   * "Enough", or "Review the plan": the lead planner fills every gap, marks what it assumed,
   * and lays the build out by the plan rules. Once per interview: after it, what is reviewed is that plan.
   */
  async finish(id: string): Promise<InterviewState> {
    const live = this.live.get(id)
    if (!live) return this.missing()
    if (live.state.status === 'working') return this.fail(live, 'The interviewer is still thinking.')
    if (live.state.status === 'finished' || live.state.planned) return live.state
    if (!live.started) return this.stop(live, 'Nothing has been discussed yet.')
    const next = await this.turn(live, PLAN_PASS_PROMPT, null, true, 'planner')
    if (!next.error) live.state = { ...live.state, planned: true }
    return live.state
  }

  /**
   * The person settles assumptions: keeps them as they are, picks another of a knob's options, or says
   * what they want instead. Keeping costs nothing. A change has the interviewer make the plan match, in
   * one turn; if that turn fails, nothing is changed, so the same changes can be sent again.
   */
  async settleAssumptions(id: string, changes: readonly AssumptionChange[]): Promise<InterviewState> {
    const live = this.live.get(id)
    if (!live) return this.missing()
    if (live.state.status === 'working') return this.fail(live, 'The interviewer is still thinking.')
    if (live.state.status === 'stopped' || live.state.status === 'finished') return this.fail(live, 'This interview has ended.')
    const prior = live.state
    const r = reviseAssumptions(prior, changes)
    live.state = { ...prior, assumptions: r.assumptions, settled: r.settled, choices: r.choices, error: undefined }
    if (!r.said.length || !live.started) return live.state
    const edited = live.state.sections.filter((s) => s.edited).map((s) => s.key)
    const note = r.said.length === 1 ? r.said[0] : `Changed ${r.said.length} assumptions:\n${r.said.map((s) => `- ${s}`).join('\n')}`
    const next = await this.turn(live, settlePrompt(r.said, edited), { role: 'user', text: note })
    // A turn that did not land leaves the assumptions as they were, so the change can be sent again.
    if (next.error && next.messages.length <= prior.messages.length + 1) {
      live.state = { ...next, assumptions: prior.assumptions, settled: prior.settled, choices: prior.choices, messages: prior.messages }
    }
    return live.state
  }

  edit(id: string, key: string, text: string): InterviewState | null {
    const live = this.live.get(id)
    if (!live || live.state.status === 'finished') return live?.state ?? null
    const sections = editSection(live.state.sections, key, text)
    if (!sections) return live.state
    live.state = this.settle({ ...live.state, sections })
    return live.state
  }

  cancel(id: string): InterviewState | null {
    const live = this.live.get(id)
    if (!live) return null
    live.abort?.abort()
    if (live.state.status === 'working' || live.state.status === 'asking') live.state = { ...live.state, status: 'stopped', error: 'Cancelled.' }
    return live.state
  }

  /** What would be written, without writing it: the preview the person approves. */
  preview(id: string): { files: PackageFile[]; warnings: string[] } | null {
    const live = this.live.get(id)
    if (!live) return null
    return compilePackage(live.state.sections, live.state.assumptions, live.projectName, live.state.choices, live.state.settled)
  }

  /** Writes the package into the project. Refuses to overwrite a file already there unless told to. */
  write(id: string, overwrite = false): WriteResult {
    const live = this.live.get(id)
    if (!live) return { ok: false, error: 'That interview is gone.' }
    if (live.state.status === 'working') return { ok: false, error: 'The interviewer is still thinking.' }
    const { files } = compilePackage(live.state.sections, live.state.assumptions, live.projectName, live.state.choices, live.state.settled)
    const existing = files.filter((f) => fs.existsSync(path.join(live.projectPath, f.path))).map((f) => f.path)
    if (existing.length && !overwrite) return { ok: false, error: `${existing.join(', ')} already exist${existing.length === 1 ? 's' : ''}.`, existing }
    try {
      for (const f of files) {
        const full = path.join(live.projectPath, f.path)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, f.content)
      }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    live.state = { ...live.state, status: 'finished', error: undefined }
    return { ok: true, files: files.map((f) => f.path) }
  }

  // --- internals -----------------------------------------------------------------

  private async turn(live: Live, prompt: string, userMessage: { role: 'user'; text: string } | null, closing = false, role: TurnRole = 'interview'): Promise<InterviewState> {
    const s = live.state
    const cap = s.capUsd - s.spentUsd
    if (cap < MIN_TURN_USD) return this.stop(live, 'The interview has used its spending limit.')
    const before = s
    live.state = { ...s, status: 'working', error: undefined, messages: userMessage ? [...s.messages, userMessage] : s.messages }
    live.abort = new AbortController()
    // The same session throughout, so it keeps the whole conversation; the model can change from turn to turn.
    const pick = route({ role, quality: live.quality })
    const limits = TURN_LIMITS[role]
    const res = await this.adapter.run({
      role,
      prompt,
      cwd: live.projectPath,
      sessionId: live.sessionId,
      resume: live.started,
      model: pick.model,
      effort: pick.effort,
      fallbackModels: pick.fallback,
      access: 'read',
      // Concepts and plans are better for knowing what the best of their kind do.
      tools: role === 'interview' ? [] : ['WebSearch'],
      maxUsd: Math.min(this.opts.turnCapUsd ?? limits.usd, cap),
      jsonSchema: TURN_SCHEMA,
      env: {},
      timeoutMs: limits.ms,
      signal: live.abort.signal,
      onActivity: (line) => this.opts.onActivity?.(s.id, line)
    })
    live.abort = null
    const spent = before.spentUsd + (res.costUsd || 0)

    if (res.cancelled) return (live.state = { ...before, spentUsd: spent, status: 'stopped', error: 'Cancelled.' })
    // A turn that did not produce a usable answer leaves the interview where it was,
    // so the person can send the same answer again.
    const retry = (error: string): InterviewState => (live.state = this.settle({ ...before, spentUsd: spent, error }, 'asking'))
    if (res.budgetExhausted) return this.stop(live, 'The interview ran out of its spending limit.', { ...before, spentUsd: spent })
    if (!res.ok) return retry(res.timedOut ? 'The interviewer took too long. Try again.' : res.error || 'The interviewer failed. Try again.')
    live.started = true

    const parsed = parseTurn(res.structured, KNOWN_KEYS)
    if (!parsed.ok) return retry(parsed.error)

    const merged = applyTurn(before.sections, before.assumptions, parsed.turn, before.settled)
    const turns = before.turns + 1
    const next: InterviewState = this.settle(
      {
        ...before,
        error: undefined,
        spentUsd: spent,
        turns,
        sections: merged.sections,
        assumptions: merged.assumptions,
        messages: [
          ...live.state.messages,
          { role: 'agent', text: parsed.turn.message, ...(parsed.turn.options.length ? { options: parsed.turn.options } : {}) }
        ]
      },
      'asking'
    )
    // The closing turn ends the interview whatever the agent managed to fill:
    // gaps are reported when the package is previewed, never silently invented.
    live.state = closing ? { ...next, status: next.buildable ? 'ready' : 'stopped' } : next
    return live.state
  }

  /** Recomputes readiness and the status that follows from it. */
  private settle(s: InterviewState, fallback: 'asking' = 'asking'): InterviewState {
    const r = readinessOf(s.sections)
    const status = s.status === 'stopped' || s.status === 'finished' ? s.status : r.buildable ? 'ready' : fallback
    return { ...s, ...r, status }
  }

  private stop(live: Live, error: string, base: InterviewState = live.state): InterviewState {
    return (live.state = { ...base, ...readinessOf(base.sections), status: 'stopped', error })
  }

  private fail(live: Live, error: string): InterviewState {
    return { ...live.state, error }
  }

  private missing(): InterviewState {
    return {
      id: '',
      projectId: '',
      status: 'stopped',
      messages: [],
      sections: [],
      assumptions: [],
      choices: [],
      spentUsd: 0,
      capUsd: 0,
      turns: 0,
      maxTurns: 0,
      readiness: 0,
      buildable: false,
      error: 'That interview is gone.'
    }
  }
}
