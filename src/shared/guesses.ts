// Guesses: decisions a builder had to make that the person's plan did not cover.
//
// A builder ends its last message with at most three lines, in product words:
//
//   GUESS: Shared lists are: read-only | editable
//
// the first option being what it built, the rest real alternatives. They never stop the build. The person settles
// each one: Keep (what was built stays) or another choice (a small fix task for that goal). Either way the answer
// is written to OVERVIEW.md's Assumptions as a settled "✓" decision, so later builders follow it. Pure.
import { goalOf, type GoalSlot } from './goals'
import type { PlanTask } from './planGraph'
import type { TaskRun } from './planRun'

export interface Guess {
  /** What had to be decided, in product words: "Shared lists are". */
  decision: string
  /** What the builder built. */
  chosen: string
  /** Real alternatives it did not build. */
  others: string[]
  /** How the person settled it. Open until then. */
  answer?: 'kept' | 'changed'
  /** What the person chose, when they changed it. */
  choice?: string
  /** The assumption it became in OVERVIEW.md (A4 …). */
  knob?: string
  /** Who settled it: the person (absent), or an agent reading the person's own picks. */
  by?: 'picks'
  /** The pick it was answered from, quoted: "OVERVIEW Decisions: Done items: sink to the bottom". */
  cite?: string
}

/** The most guesses one builder reports: more means the plan, not the builder, needs work. */
export const MAX_GUESSES = 3

const GUESS_LINE = /^[ \t]*[-*]?[ \t]*\**GUESS\**:[ \t]*(.+)$/gim
const clean = (s: string, n: number): string =>
  s
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n)

/** The guesses at the end of a builder's message. A line that does not name a choice and an alternative is left out. */
export function guessesIn(text: string | undefined): Guess[] {
  const out: Guess[] = []
  for (const m of (text ?? '').matchAll(GUESS_LINE)) {
    const body = m[1]
    const bar = body.indexOf('|')
    const colon = body.lastIndexOf(':', bar < 0 ? body.length : bar)
    if (bar < 0 || colon < 0) continue
    const decision = clean(body.slice(0, colon), 100).replace(/[.:]+$/, '')
    const options = body
      .slice(colon + 1)
      .split('|')
      .map((o) => clean(o, 80).replace(/\.$/, ''))
      .filter(Boolean)
    const unique = options.filter((o, i) => options.findIndex((x) => x.toLowerCase() === o.toLowerCase()) === i)
    if (!decision || unique.length < 2) continue
    if (out.some((g) => g.decision.toLowerCase() === decision.toLowerCase())) continue
    out.push({ decision, chosen: unique[0], others: unique.slice(1, 5) })
    if (out.length === MAX_GUESSES) break
  }
  return out
}

/** The message without its guess lines: what later tasks are told is the handoff, not the guesses. */
export function withoutGuesses(text: string): string {
  return text
    .replace(GUESS_LINE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** New guesses from a builder that ran again keep what the person already answered. */
export function mergeGuesses(old: readonly Guess[] | undefined, fresh: readonly Guess[]): Guess[] {
  // A builder that ran again to fix something, and said nothing new, still made the guesses it made before.
  if (!fresh.length) return [...(old ?? [])]
  const answered = (old ?? []).filter((g) => g.answer)
  const rest = fresh.filter((g) => !answered.some((a) => a.decision.toLowerCase() === g.decision.toLowerCase()))
  return [...answered, ...rest].slice(0, Math.max(MAX_GUESSES, answered.length))
}

/** Words that would break the Assumptions line: its `:` and `|`, and a bracket read as a rule. */
const safe = (s: string): string =>
  clean(s, 100)
    .replace(/[|]/g, '/')
    .replace(/\bneeds\b/gi, 'requires')

/**
 * OVERVIEW.md with a guess settled: a new assumption at the end of the Assumptions section, marked "✓" as the
 * person's, with their choice first. Returns its id.
 */
export function settleGuess(overview: string, guess: Pick<Guess, 'decision' | 'chosen' | 'others'>, choice: string): { text: string; id: string } {
  const eol = overview.includes('\r\n') ? '\r\n' : '\n'
  const lines = overview.split(/\r?\n/)
  const head = lines.findIndex((l) => /^#{1,6}\s+assumptions\b/i.test(l))
  let end = head < 0 ? -1 : lines.findIndex((l, i) => i > head && /^#{1,6}\s/.test(l))
  if (end < 0) end = lines.length
  const used = head < 0 ? [] : lines.slice(head + 1, end).flatMap((l) => [...l.matchAll(/\bA(\d+)\b/g)].map((m) => Number(m[1])))
  const id = `A${Math.max(0, ...used) + 1}`
  const picked = safe(choice)
  const options = [picked, ...[guess.chosen, ...guess.others].map(safe).filter((o) => o && o.toLowerCase() !== picked.toLowerCase())]
  const line = `- ✓ ${id} ${safe(guess.decision).replace(/:/g, ' -')}: ${options.join(' | ')}`
  if (head < 0) {
    const tail = lines.at(-1)?.trim() ? [''] : []
    return { text: [...lines, ...tail, '## Assumptions', '', line, ''].join(eol), id }
  }
  // After the section's last line with words, before the blank lines that end it.
  let at = end
  while (at > head + 1 && !lines[at - 1].trim()) at--
  lines.splice(at, 0, ...(at === head + 1 ? ['', line] : [line]))
  return { text: lines.join(eol), id }
}

export interface OpenGuess {
  /** The task run that reported it. */
  key: string
  taskId: string
  title: string
  /** Its place in that task's guesses. */
  index: number
  guess: Guess
  /** The goal row it shows on. */
  slot: GoalSlot
}

/** Guesses still waiting for the person, each with the goal its task serves. */
export function openGuesses(runTasks: readonly TaskRun[], planTasks: readonly PlanTask[]): OpenGuess[] {
  return runTasks.flatMap((t) => {
    const plan = planTasks.find((p) => p.key === t.key) ?? planTasks.find((p) => p.id === t.id)
    const slot: GoalSlot = plan ? goalOf(plan) : 'other'
    return (t.guesses ?? []).flatMap((guess, index) => (guess.answer ? [] : [{ key: t.key, taskId: t.id, title: t.title, index, guess, slot }]))
  })
}

/** How many guesses builders made, and how the person settled them: the numbers that say whether the plan covers enough. */
/** `tasks` counts the tasks that landed, so guesses per task can be read off. */
export function guessStats(runTasks: readonly TaskRun[]): { tasks: number; guessed: number; guesses: number; kept: number; changed: number; open: number; fromPicks: number } {
  const all = runTasks.flatMap((t) => t.guesses ?? [])
  return {
    tasks: runTasks.filter((t) => t.status === 'landed').length,
    guessed: runTasks.filter((t) => (t.guesses ?? []).length > 0).length,
    guesses: all.length,
    kept: all.filter((g) => g.answer === 'kept').length,
    changed: all.filter((g) => g.answer === 'changed').length,
    open: all.filter((g) => !g.answer).length,
    fromPicks: all.filter((g) => g.by === 'picks').length
  }
}
