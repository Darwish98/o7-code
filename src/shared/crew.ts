// The crew: every agent Agent Ship runs, one file each in agents/ at the top of the repository.
//
// A file is a short header (who the agent is, its model job, what it may touch, when it runs) and then
// its instructions, in parts: `<!-- part: name -->` starts one. The files are compiled into the app
// (Vite reads them as text), so nothing is read from disk at run time.
//
// Placeholders: `{{name}}` is replaced with what the caller passes. One it does not pass stays as it is,
// for the run engine to fill in later (`{{plan}}`, `{{test}}`, `{{branch}}` ...). A line holding nothing
// but `{{name?}}` is left out when that value is empty.
import builder from '../../agents/builder.md?raw'
import checker from '../../agents/checker.md?raw'
import filmmaker from '../../agents/filmmaker.md?raw'
import interviewer from '../../agents/interviewer.md?raw'
import judge from '../../agents/judge.md?raw'
import launcher from '../../agents/launcher.md?raw'
import merger from '../../agents/merger.md?raw'
import orchestrator from '../../agents/orchestrator.md?raw'
import planner from '../../agents/planner.md?raw'
import poster from '../../agents/poster.md?raw'
import reviewer from '../../agents/reviewer.md?raw'
import sorter from '../../agents/sorter.md?raw'
import standIn from '../../agents/stand-in.md?raw'
import tester from '../../agents/tester.md?raw'

export interface CrewMember {
  /** The file's name without `.md`. */
  name: string
  /** What the app calls it. */
  title: string
  /** The model jobs it runs as (src/shared/models/router.ts), in the order it takes them. */
  jobs: string[]
  /** Whether it may change files. */
  access: 'read' | 'edit'
  /** One sentence: when it runs and what it is for. */
  runs: string
  parts: Readonly<Record<string, string>>
}

const MARK = /^<!-- part: ([a-z][a-z0-9-]*) -->$/gm

/** Reads one agent file. Throws on anything malformed, so a broken file fails the tests, not a run. */
export function parseAgent(file: string, source: string): CrewMember {
  const text = source.replace(/\r\n/g, '\n')
  const head = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!head) throw new Error(`agents/${file}.md: it must start with a --- header`)
  const meta: Record<string, string> = {}
  for (const line of head[1].split('\n')) {
    const kv = /^(\w+):\s*(.*)$/.exec(line)
    if (kv) meta[kv[1]] = kv[2].trim()
  }
  for (const key of ['name', 'title', 'job', 'access', 'runs']) {
    if (!meta[key]) throw new Error(`agents/${file}.md: the header has no ${key}`)
  }
  if (meta.name !== file) throw new Error(`agents/${file}.md: its name is "${meta.name}", not "${file}"`)
  if (meta.access !== 'read' && meta.access !== 'edit') throw new Error(`agents/${file}.md: access is read or edit`)
  const body = text.slice(head[0].length)
  const marks = [...body.matchAll(MARK)]
  if (!marks.length) throw new Error(`agents/${file}.md: it has no <!-- part: name --> line`)
  const parts: Record<string, string> = {}
  marks.forEach((m, i) => {
    if (m[1] in parts) throw new Error(`agents/${file}.md: two parts are called "${m[1]}"`)
    const end = i + 1 < marks.length ? marks[i + 1].index : body.length
    parts[m[1]] = body.slice(m.index + m[0].length, end).replace(/^\n+/, '').replace(/\n+$/, '')
  })
  return {
    name: meta.name,
    title: meta.title,
    jobs: meta.job.split(',').map((j) => j.trim()).filter(Boolean),
    access: meta.access,
    runs: meta.runs,
    parts
  }
}

const SOURCES = { builder, checker, filmmaker, interviewer, judge, launcher, merger, orchestrator, planner, poster, reviewer, sorter, 'stand-in': standIn, tester } as const

export type AgentName = keyof typeof SOURCES

export const CREW: Readonly<Record<AgentName, CrewMember>> = Object.fromEntries(
  Object.entries(SOURCES).map(([name, source]) => [name, parseAgent(name, source)])
) as Record<AgentName, CrewMember>

/** Fills a template's `{{name}}` placeholders, once: what is put in is never read for placeholders again. */
export function fillIn(template: string, values: Readonly<Record<string, string>> = {}): string {
  return template
    .split('\n')
    .filter((line) => {
      const only = /^\{\{(\w+)\?\}\}$/.exec(line)
      return !(only && only[1] in values && values[only[1]] === '')
    })
    .join('\n')
    .replace(/\{\{(\w+)(\??)\}\}/g, (whole, key: string) => (key in values ? values[key] : whole))
}

/** An agent's instructions: one part of its file, with the given values filled in. */
export function brief(agent: AgentName, part = 'main', values?: Readonly<Record<string, string>>): string {
  const text = CREW[agent].parts[part]
  if (text === undefined) throw new Error(`agents/${agent}.md has no part "${part}"`)
  return fillIn(text, values)
}
