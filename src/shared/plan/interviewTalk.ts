// How the interview reads on screen. The interviewer writes in paragraphs; a person needs the question first, the
// options as things to compare, and what they already decided as a short list. Pure: text in, parts out.
import { pickedOption, type InterviewMessage } from './interview'

/** Emphasis is for documents: on the stage the layout does that job. */
const plain = (s: string): string => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1')

export interface Asked {
  /** The question itself, to be set large. Empty when the message asks nothing. */
  ask: string
  /** What leads up to it, in paragraphs. */
  lead: string[]
  /** Pages it read, kept apart so they do not crowd the question. */
  sources: { title: string; url: string }[]
}

const LONGEST_ASK = 200

/** A message as its question and what leads up to it. */
export function askedIn(message: string): Asked {
  const sources: Asked['sources'] = []
  const paragraphs = message
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => {
      if (!/^\**(sources?|references?)\**\s*:/i.test(p)) return Boolean(p)
      for (const m of p.matchAll(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)) sources.push({ title: m[1], url: m[2] })
      return !sources.length
    })
    .map(plain)
  // The last sentence that asks something, wherever it stands: a hint may follow it.
  for (let i = paragraphs.length - 1; i >= 0; i--) {
    const p = paragraphs[i]
    const end = p.lastIndexOf('?')
    if (end < 0) continue
    const before = p.slice(0, end)
    const starts = [...before.matchAll(/(?:[.!?:]["”’)]?\s+|\n)(?=["“‘(]?[A-Z0-9])/g)]
    const from = starts.length ? starts.at(-1)!.index + starts.at(-1)![0].length : 0
    const ask = p.slice(from, end + 1).trim()
    if (ask.length > LONGEST_ASK) break
    const rest = [p.slice(0, from).trim(), p.slice(end + 1).trim()].filter(Boolean)
    return { ask, lead: [...paragraphs.slice(0, i), ...rest, ...paragraphs.slice(i + 1)], sources }
  }
  return { ask: '', lead: paragraphs, sources }
}

export interface DetailPart {
  /** "Look and feel", when the interviewer named it. */
  name: string
  text: string
}

/** An option's detail in the parts the interviewer named ("Look and feel: …"), the first without a name. */
export function detailParts(detail: string): DetailPart[] {
  const text = plain(detail.trim())
  const marks = [...text.matchAll(/(?<=^|[.!?]["”’)]?\s+|\n)([A-Z][a-z]+(?: [a-z]+){0,3}):\s+/g)]
  if (!marks.length) return text ? [{ name: '', text }] : []
  const parts: DetailPart[] = []
  const first = text.slice(0, marks[0].index).trim()
  if (first) parts.push({ name: '', text: first })
  marks.forEach((m, i) => {
    const body = text.slice(m.index + m[0].length, marks[i + 1]?.index).trim()
    if (body) parts.push({ name: m[1], text: `${body[0].toUpperCase()}${body.slice(1)}` })
  })
  return parts
}

export interface Decided {
  /** What was asked. Empty for what the person said first, or changed by themselves. */
  asked: string
  /** What they chose or said, short. */
  answer: string
  /** All of it, to read on demand. */
  full: string
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** What the person said so far, one line each: the question, and the option they picked or their own words. */
export function decidedIn(messages: readonly InterviewMessage[]): Decided[] {
  return messages.flatMap((m, i) => {
    if (m.role !== 'user') return []
    const before = messages[i - 1]
    const question = before?.role === 'agent' ? before : undefined
    const picked = question && pickedOption(question.options, m.text)
    return [{ asked: question ? askedIn(question.text).ask : '', answer: picked?.label ?? clip(m.text.split('\n')[0], 120), full: m.text }]
  })
}
