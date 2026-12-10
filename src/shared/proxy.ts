// The proxy: in Hands-off, a builder's open decisions are answered from the person's own picks before anyone asks
// the person. It reads the plan documents only, answers only what a pick decides, and quotes that pick. Anything a
// pick does not decide stays open for the person. Pure: the prompt, the answer's shape, and reading it back.
import type { Guess } from './guesses'

export interface ProxyAnswer {
  /** Its place in the task's guesses. */
  index: number
  /** What the pick says it should be: what was built, an alternative, or the pick's own words. */
  choice: string
  /** Where the pick is, and its words: "OVERVIEW, Decisions you made: Done items: sink to the bottom". */
  cite: string
}

export const PROXY_SCHEMA = {
  type: 'object',
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          decided: { type: 'boolean' },
          choice: { type: 'string' },
          cite: { type: 'string' }
        },
        required: ['index', 'decided', 'choice', 'cite']
      }
    }
  },
  required: ['answers']
} as const

export function proxyPrompt(guesses: readonly Guess[], planningDir: string): string {
  return [
    `A builder had to make these decisions while building, because the plan did not say. You answer for the person, but only from what the person already picked, which is written in ${planningDir}/: OVERVIEW.md (its "Decisions you made", its Must-haves, and its Assumptions marked ✓), DIRECTION.md, and DESIGN.md.`,
    '',
    'For each decision:',
    '- If something the person picked decides it, set "decided" to true, "choice" to what it should be (one of the options when one fits, otherwise a few words from the pick), and "cite" to the file, the section and the pick\'s own words, quoted.',
    '- If nothing the person picked decides it, set "decided" to false and leave "choice" and "cite" empty. Never decide by taste, by what is usual, or by what you would prefer: an undecided answer goes to the person, and that is fine.',
    '- An assumption without ✓ was guessed, not picked: it decides nothing.',
    '',
    'Read the files; change nothing.',
    '',
    // Only the open ones, numbered as the builder listed them.
    ...guesses.flatMap((g, i) => (g.answer ? [] : [`${i}. ${g.decision}: built "${g.chosen}"; alternatives: ${g.others.map((o) => `"${o}"`).join(', ')}`]))
  ].join('\n')
}

const text = (v: unknown, n: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '')

/** The answers worth acting on: decided, for a guess that is still open, with a choice and the pick it came from. */
export function parseProxyAnswers(raw: unknown, guesses: readonly Guess[]): ProxyAnswer[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { answers?: unknown }).answers) ? (raw as { answers: unknown[] }).answers : []
  const out: ProxyAnswer[] = []
  for (const a of list) {
    if (!a || typeof a !== 'object') continue
    const r = a as Record<string, unknown>
    const index = Number(r.index)
    const choice = text(r.choice, 80)
    const cite = text(r.cite, 240)
    if (r.decided !== true || !Number.isInteger(index) || !guesses[index] || guesses[index].answer || !choice || cite.length < 8) continue
    if (out.some((x) => x.index === index)) continue
    // An option said a little differently is that option.
    const option = [guesses[index].chosen, ...guesses[index].others].find((o) => o.toLowerCase() === choice.toLowerCase())
    out.push({ index, choice: option ?? choice, cite })
  }
  return out
}
