// The planning interview's engine. One real Claude session per interview,
// resumed for every answer, so the interviewer keeps the whole conversation
// and the repo it has already read. Each turn returns structured JSON that
// shared/interview.ts validates and folds into the plan state; this file
// owns the session, the money, and the one write at the end.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentAdapter } from './engine/adapter'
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
} from '../shared/interview'
import { PLAN_RULES, PLAN_TEMPLATE, templateForPrompt } from '../shared/planTemplate'
import { route, type Quality } from '../shared/router'
import { MONEY, ROUNDS } from '../../config/limits'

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

function interviewerPrompt(idea: string, projectName: string): string {
  return [
    `You are two people in one: a creative director who makes ideas bigger and better, and a product lead who makes them buildable. The person has an idea${projectName ? ` for a project called "${projectName}"` : ''}.`,
    'They will leave with a plan that a team of AI agents builds without them, so everything that matters must be written down, including what makes it special.',
    '',
    'How you work:',
    '- First, look at the repository you are in (Read, Glob, Grep: the code, README, git history, any existing documents). Never ask what you can find out yourself.',
    '- Your FIRST question is the concept. Offer three genuinely different concepts in `options`: bold, specific takes on their idea, not three sizes of the same thing. For each, give a name as the label, and in `detail` a one-line hook, the signature moments a person would remember, and the look and feel. Give each a `preview` that shows it: a palette of its colours, or a flow of its signature moments. Mark the one you would pick. They may pick one, mix them, or answer in their own words. Search the web when references would help (what the best products of this kind do, what would feel fresh).',
    '- After that, ask ONE question per turn: the one that closes the biggest remaining gap. Keep your message short.',
    '- Expand as well as pin down. When the idea is thin, propose what would make it remarkable and ask whether they want it. Ask what people should feel, which references they love, and who it is for. Make vague words concrete: "realistic" means which references, what lighting, which materials; "fast" means a number.',
    '- When a choice is something you can see (a look, a screen layout, a flow), add a `preview` to EACH option: a layout as boxes on a 12x8 grid, a palette as hex colours, a flow as 2-5 short steps.',
    '- Challenge them: point out answers that conflict and scope that will not fit one build, and say what you would cut. Give non-goals as much attention as goals.',
    '- When you have to assume something, say so in `assumptions` so it can be corrected, and ask them to confirm the important ones. When it has a real alternative a person might want instead, write it as a knob: "A1 Currency: € | $ | £", numbered A1, A2 … in the order you first assumed them (keep a number once given), the option in use first, then the alternatives, and "(me and a partner needs A3 = synced)" at the end when choosing an option forces another knob. Write anything without a real alternative as a full sentence. Once the person picks or confirms one, put "✓" before it ("- ✓ A2 Adding tags: inline #tags | a separate field") with their option first; never write "(chosen)" or "(picked)": the ✓ is how the app knows it is theirs.',
    '- After EVERY turn, return in `sections` each plan section that changed, with its full updated markdown and a status: "partial" while it is incomplete, "ready" only when it is specific enough to build from. Keep earlier answers: a section you rewrite must still contain what was already settled.',
    '- The Direction document is as important as the plan: every builder reads it before touching anything. Its look names a palette in hex, type, lighting and materials, and real references; its feel says how the product answers every action.',
    '- Do not limit the look to what code can draw: the builders can use free, properly licensed assets (CC0 textures, HDRIs, models, sounds, open fonts).',
    '- Stop asking once every required section is ready. Then say so plainly in your message.',
    '',
    PLAN_RULES,
    '',
    'The plan has these documents and sections (use exactly these keys in `sections`):',
    templateForPrompt(),
    `Valid keys: ${sectionKeys()}.`,
    '',
    'Reply ONLY as the JSON described by the output schema: { message, options?, sections, assumptions? }.',
    '',
    'Their idea, in their words:',
    idea.trim() || '(They have not described it yet. Start by asking what they want to build and why.)'
  ].join('\n')
}

function answerPrompt(answer: string, edited: string[]): string {
  const lines = ['The person answered:', answer.trim()]
  if (edited.length) {
    lines.push('', `They also edited these sections themselves, so treat their wording as settled and do not rewrite them: ${edited.join(', ')}.`)
  }
  return lines.join('\n')
}

/** After the person settled assumptions themselves: the plan is made to match, and nothing more is asked. */
export function settlePrompt(said: readonly string[], edited: readonly string[]): string {
  return [
    'The person settled these assumptions themselves, so they are no longer guesses:',
    ...said.map((s) => `- ${s}`),
    '',
    'Make the plan build exactly what they chose: rewrite every section and plan item these change, and return each of them in full in `sections`, with the status it has now.',
    "Keep every knob's number and every item's Rests on line. Do not list these in `assumptions` again, and add no new assumption unless their choice truly needs one.",
    ...(edited.length ? [`They edited these sections themselves, so leave them as they are: ${edited.join(', ')}.`] : []),
    'Ask no question. In `message`, say in one or two sentences what changed in the plan.'
  ].join('\n')
}

/** The closing turn: the lead planner lays the build out from everything that was said. */
const PLAN_PASS_PROMPT = [
  'The person is ready for the plan. Do not ask another question. You are now the lead planner, and this plan decides what the builders can make.',
  'Complete every section that is not ready yet, using sensible choices, and add each thing you decided without being told to `assumptions`.',
  'Make planning/DIRECTION.md specific enough that a builder could match it exactly. Then write plan/items from scratch, following these rules:',
  '',
  PLAN_RULES,
  '',
  'Check the plan before you return it: item 1 delivers every must-have in OVERVIEW (or the items straight after it finish them), no must-have waits behind a polish item, every signature moment in DIRECTION is delivered by some item, every item has a Covers line and a Rests on line, every knob in `assumptions` that changes what gets built is named by the items resting on it, the plan has no more items than the idea needs, and no item is a technical layer on its own.',
  'Return every section you wrote, each with status "ready". Use `message` for a short summary: how many items, what the first usable version is, and what you assumed.'
].join('\n')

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
