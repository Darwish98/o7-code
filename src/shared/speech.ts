/** One word as the speech model gives it. */
export interface HeardWord {
  text: string
  /** Written against the word before it, without a space (Chinese, Khmer…). */
  join?: boolean
}

/** What the speech model reports as it listens. */
export type HeardEvent = { type: 'commit' | 'replace'; words: HeardWord[] } | { type: 'partial'; open: HeardWord[]; tail: HeardWord[] } | { type: 'eou' }

const write = (words: HeardWord[]): string => words.reduce((text, w) => (text && !w.join ? `${text} ${w.text}` : text + w.text), '')
/** The model ends a thought it takes for unfinished with "...": the person did not say that. */
const undotted = (text: string): string => text.replace(/\s*(\.{3}|…)$/, '')

/** The words that are final now, and those that may still change (null: no news of them). */
export function heard(events: HeardEvent[]): { settled: string; draft: string | null } {
  const settled: HeardWord[] = []
  let draft: string | null = null
  for (const e of events) {
    if (e.type === 'commit') settled.push(...e.words)
    else if (e.type === 'partial') draft = undotted(write([...e.open, ...e.tail]))
  }
  return { settled: undotted(write(settled)), draft }
}

/** Scripts written without spaces between words. */
const TIGHT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}。、！？]/u

/** What goes between typed text and the words that follow it: a space, unless their script has none. */
export function gap(before: string, after: string): string {
  if (!before.trim() || !after || /\s$/.test(before)) return ''
  return TIGHT.test([...before].at(-1)!) && TIGHT.test([...after][0]) ? '' : ' '
}
