/**
 * Live words from a speech model that hears the same stretch of talk again every few hundred ms. Each guess can
 * differ from the last, mostly at its end. A word is kept once two guesses in a row agree on it (and on every
 * word before it), so the start of what is shown stops changing while only the newest words still move.
 */
export interface Steady {
  /** Words two guesses in a row agreed on: they no longer change. */
  locked: string[]
  /** The last guess, to compare the next one with. */
  last: string[]
  /** What was shown last, kept when a guess loses the thread. */
  shown: string[]
}

export const STEADY_START: Steady = { locked: [], last: [], shown: [] }

const norm = (w: string): string => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')
const words = (text: string): string[] => text.split(/\s+/).filter(Boolean)
const same = (a: string, b: string): boolean => norm(a) === norm(b)

/** Takes a new guess; returns the new state and the words to show. */
export function steady(s: Steady, guess: string): { state: Steady; shown: string[] } {
  const next = words(guess)
  let agree = 0
  while (agree < next.length && agree < s.last.length && same(next[agree], s.last[agree])) agree++
  const starts = s.locked.every((w, i) => next[i] !== undefined && same(w, next[i]))
  // Locked words grow as guesses agree. They are swapped for others only when two guesses in a row agree on a
  // different start, at least as long: one stray guess never moves them, a wrong early word does not stick.
  const locked = starts ? (agree > s.locked.length ? next.slice(0, agree) : s.locked) : agree >= Math.max(2, s.locked.length) ? next.slice(0, agree) : s.locked
  // Where the guess goes on past what is shown: right after the locked words when it starts the same way, else
  // after the last locked (or last shown) word wherever the guess has it. A guess that lost the thread changes
  // nothing this time.
  const after = (base: string[]): string[] | null => {
    if (!base.length) return null
    for (let i = next.length - 1; i >= 0; i--) if (same(next[i], base[base.length - 1])) return [...base, ...next.slice(i + 1)]
    return null
  }
  const fits = locked.every((w, i) => next[i] !== undefined && same(w, next[i]))
  const shown = fits ? [...locked, ...next.slice(locked.length)] : (after(locked) ?? after(s.shown) ?? s.shown)
  return { state: { locked, last: next, shown }, shown }
}
