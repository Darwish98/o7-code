// The Live tab's reading of a Codex session log (~/.codex/sessions/.../rollout-*.jsonl), into the same view a
// Claude Code transcript gives: what it was asked, what it said and thought, each command and change, and the
// files it touched. Pure (log lines in, a view out). Like the Claude reading, honest: a thought Codex kept
// without its words is shown as a thought with no text, never filled in.
import { MIND_MAX_STEPS, type MindFile, type MindStep, type MindView } from './mind'

type Json = Record<string, any>

/** The line Agent Ship starts every Codex step with (see CodexAdapter): not something the person asked. */
const FOLDER_LEAD = /^You are working in the folder [^\n]*\n*/

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((c: Json) => (typeof c?.text === 'string' ? c.text : ''))
        .join('')
        .trim()
    : ''

/** Lines added and removed in a unified diff, or the lines of a new file. */
function diffOf(change: Json): { added: number; removed: number } {
  if (typeof change.unified_diff === 'string') {
    let added = 0
    let removed = 0
    for (const l of change.unified_diff.split('\n')) {
      if (l.startsWith('+') && !l.startsWith('+++')) added++
      else if (l.startsWith('-') && !l.startsWith('---')) removed++
    }
    return { added, removed }
  }
  if (typeof change.content === 'string') return { added: change.content.split('\n').filter(Boolean).length, removed: 0 }
  return { added: 0, removed: 0 }
}

/** A path as the person knows it: inside the step's folder, relative to it. */
function shortPath(p: string, cwd: string): string {
  const norm = (s: string): string => s.replace(/\\/g, '/').replace(/^file:\/\/\/?/, '')
  const a = norm(p)
  const root = norm(cwd).replace(/\/+$/, '')
  return root && a.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? a.slice(root.length + 1) : a
}

/** Why a command failed: a line that reads as an error, else its exit code (its first output line may be ordinary output). */
function failureLine(out: string, code: unknown): string {
  const lines = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const said = lines.find((l) => /^(fatal|error)\b/i.test(l)) ?? lines.find((l) => /error|denied|not found|cannot|could not|failed|exception|no such/i.test(l))
  return (said ?? `exit ${code ?? '?'}`).slice(0, 200)
}

/** Files a shell command reads (Get-Content x, cat x, type x), for the files list: Codex has no separate read tool. */
export function readsIn(command: string): string[] {
  const out: string[] = []
  const re = /(?:^|[;&|]\s*)(?:Get-Content|gc|cat|type|head|tail|less|more)\s+(?:-(?:LiteralPath|Path|Raw|Encoding\s+\S+)\s+)*['"]?([^\s;'"|&]+)/gi
  for (const m of command.matchAll(re)) if (m[1] && !m[1].startsWith('-')) out.push(m[1])
  return out
}

/** The command as typed: the shell's own words, not the shell's path and flags. */
function commandOf(item: Json): string {
  const parsed = Array.isArray(item.parsed_cmd) ? item.parsed_cmd.map((c: Json) => c?.cmd).filter((c: unknown) => typeof c === 'string') : []
  if (parsed.length) return parsed.join(' && ')
  const cmd = Array.isArray(item.command) ? item.command : [item.command]
  return String(cmd[cmd.length - 1] ?? '')
}

export function parseCodexMind(lines: readonly string[], sessionId: string): MindView {
  const steps: MindStep[] = []
  const files = new Map<string, MindFile>()
  let model = ''
  let cwd = ''
  let contextTokens = 0
  let updatedAt = 0
  let found = false
  const touch = (p: string, kind: 'reads' | 'edits'): void => {
    const f = files.get(p) ?? { path: p, reads: 0, edits: 0 }
    f[kind]++
    files.set(p, f)
  }

  for (const raw of lines) {
    if (!raw.trim()) continue
    let e: Json
    try {
      e = JSON.parse(raw) as Json
    } catch {
      continue
    }
    found = true
    const at = Date.parse(String(e.timestamp ?? '')) || updatedAt
    if (at > updatedAt) updatedAt = at
    const p = (e.payload ?? {}) as Json
    if (p.type === 'thread_settings_applied') {
      model = String(p.thread_settings?.model ?? model)
      cwd = String(p.thread_settings?.cwd ?? cwd)
      continue
    }
    if (p.type === 'token_count') {
      const last = p.info?.last_token_usage
      if (last && Number(last.total_tokens)) contextTokens = Number(last.total_tokens)
      continue
    }
    if (p.type !== 'item_completed' || !p.item) continue
    const item = p.item as Json
    const id = String(item.id ?? `${at}-${steps.length}`)
    switch (item.type) {
      case 'UserMessage': {
        const text = textOf(item.content).replace(FOLDER_LEAD, '').trim()
        if (text) steps.push({ id, at, kind: 'prompt', text })
        break
      }
      case 'AgentMessage': {
        const text = textOf(item.content)
        if (text) steps.push({ id, at, kind: 'say', text })
        break
      }
      case 'Reasoning': {
        const words = [...(Array.isArray(item.summary_text) ? item.summary_text : []), ...(Array.isArray(item.raw_content) ? item.raw_content : [])].filter((t) => typeof t === 'string').join('\n').trim()
        steps.push({ id, at, kind: 'thought', text: words })
        break
      }
      case 'CommandExecution': {
        const target = commandOf(item).replace(/\s+/g, ' ').trim().slice(0, 240)
        const ok = item.status === 'completed' && (item.exit_code === undefined || item.exit_code === 0)
        const out = typeof item.aggregated_output === 'string' ? item.aggregated_output : ''
        steps.push({ id, at, kind: 'tool', tool: 'Shell', target, text: target, ok, ...(ok ? {} : { error: failureLine(out, item.exit_code) }) })
        for (const c of Array.isArray(item.parsed_cmd) ? item.parsed_cmd : []) if (c?.type === 'read' && typeof c.path === 'string') touch(shortPath(c.path, cwd), 'reads')
        for (const f of readsIn(target)) touch(shortPath(f, cwd), 'reads')
        break
      }
      case 'FileChange': {
        const ok = item.status === 'completed'
        for (const [file, change] of Object.entries((item.changes ?? {}) as Record<string, Json>)) {
          const path = shortPath(file, cwd)
          steps.push({ id: `${id}:${path}`, at, kind: 'tool', tool: change.type === 'add' ? 'Write' : 'Edit', target: path, text: path, ok, diff: diffOf(change), ...(ok ? {} : { error: String(item.stderr ?? '').split(/\r?\n/)[0] || 'The change was not made.' }) })
          touch(path, 'edits')
        }
        break
      }
    }
  }
  return {
    sessionId,
    found,
    steps: steps.slice(-MIND_MAX_STEPS),
    todos: [],
    files: [...files.values()].sort((a, b) => b.edits - a.edits || b.reads - a.reads),
    model,
    contextTokens,
    updatedAt,
    agent: 'codex'
  }
}
