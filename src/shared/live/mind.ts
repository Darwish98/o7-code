// The Live tab's reading of a Claude Code transcript: what the agent said,
// planned, did and touched, in order. Pure (transcript lines in, a view out) so
// the rules can be tested without a session.
//
// Honest by construction: Claude Code often stores a thinking block without
// its text, so a thought with no text is shown as "thought, not recorded",
// never filled in.

export type MindStepKind = 'prompt' | 'thought' | 'say' | 'tool' | 'note'

export interface MindStep {
  /** Stable across re-reads: the transcript line's uuid plus the block's index. */
  id: string
  at: number
  kind: MindStepKind
  /** prompt / say / thought / note: the words. tool: a one-line summary of what it did. */
  text: string
  /** tool: the tool's name (Read, Edit, Bash...). */
  tool?: string
  /** tool: what it acted on (a file, a command, a pattern). */
  target?: string
  /** tool: undefined while the result has not arrived. */
  ok?: boolean
  /** tool: the first line of a failed result, so an error reads at a glance. */
  error?: string
  /** tool, for edits: lines added and removed. */
  diff?: { added: number; removed: number }
}

export interface MindTodo {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface MindFile {
  path: string
  reads: number
  edits: number
}

export interface MindView {
  sessionId: string
  found: boolean
  /** Which state of the transcript this was read from: the same rev is the same view. */
  rev?: string
  steps: MindStep[]
  /** The agent's own latest todo list, if it keeps one. */
  todos: MindTodo[]
  files: MindFile[]
  model: string
  contextTokens: number
  /** When the newest line was written. */
  updatedAt: number
  /** Whose session it is, when not Claude Code's: a Codex step can be watched and stopped, not steered. */
  agent?: 'codex'
}

/** How many steps the view keeps; older ones are summarised by `files` and `todos`. */
export const MIND_MAX_STEPS = 160

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const READ_TOOLS = new Set(['Read', 'NotebookRead'])

type Json = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** What a tool call acted on, in a few words. Never the content it wrote. */
export function toolTarget(tool: string, input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const i = input as Json
  const pick =
    str(i.file_path) ||
    str(i.notebook_path) ||
    str(i.command) ||
    str(i.pattern) ||
    str(i.url) ||
    str(i.query) ||
    str(i.description) ||
    str(i.subagent_type) ||
    str(i.prompt)
  if (tool === 'TodoWrite') return 'updated its plan'
  return pick.replace(/\s+/g, ' ').trim().slice(0, 240)
}

function firstLine(content: unknown): string {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => str((c as Json)?.text)).join('\n') : ''
  return (text.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 200)
}

function countDiff(result: unknown): { added: number; removed: number } | undefined {
  const patch = (result as Json | undefined)?.structuredPatch
  if (!Array.isArray(patch)) return undefined
  let added = 0
  let removed = 0
  for (const hunk of patch) {
    const lines = (hunk as Json)?.lines
    if (!Array.isArray(lines)) continue
    for (const l of lines) {
      if (typeof l !== 'string') continue
      if (l.startsWith('+')) added++
      else if (l.startsWith('-')) removed++
    }
  }
  return { added, removed }
}

const TODO_STATUS = new Set(['pending', 'in_progress', 'completed'])

/** Reads the transcript lines of one session (oldest first) into the Live view. */
export function parseMind(lines: readonly string[], sessionId: string): MindView {
  const steps: MindStep[] = []
  const byToolUse = new Map<string, MindStep>()
  const files = new Map<string, MindFile>()
  let todos: MindTodo[] = []
  let model = ''
  let contextTokens = 0
  let updatedAt = 0

  const touch = (path: string, kind: 'reads' | 'edits'): void => {
    if (!path) return
    const f = files.get(path) ?? { path, reads: 0, edits: 0 }
    f[kind]++
    files.set(path, f)
  }

  for (let n = 0; n < lines.length; n++) {
    let o: Json
    try {
      o = JSON.parse(lines[n]) as Json
    } catch {
      continue
    }
    if (o.isSidechain === true) continue
    const at = Date.parse(str(o.timestamp)) || 0
    if (at > updatedAt) updatedAt = at
    const uuid = str(o.uuid) || `line-${n}`
    const message = o.message as Json | undefined
    const content = message?.content

    if (o.type === 'assistant' && message) {
      if (str(message.model)) model = str(message.model)
      const u = message.usage as Json | undefined
      if (u) {
        const num = (k: string): number => (typeof u[k] === 'number' ? (u[k] as number) : 0)
        contextTokens = num('input_tokens') + num('cache_creation_input_tokens') + num('cache_read_input_tokens') + num('output_tokens')
      }
      if (!Array.isArray(content)) continue
      content.forEach((raw, b) => {
        const block = raw as Json
        const id = `${uuid}:${b}`
        if (block.type === 'thinking') {
          steps.push({ id, at, kind: 'thought', text: str(block.thinking).trim() })
        } else if (block.type === 'text' && str(block.text).trim()) {
          steps.push({ id, at, kind: 'say', text: str(block.text).trim() })
        } else if (block.type === 'tool_use') {
          const tool = str(block.name)
          const target = toolTarget(tool, block.input)
          const step: MindStep = { id, at, kind: 'tool', text: `${tool} ${target}`.trim(), tool, target }
          steps.push(step)
          if (str(block.id)) byToolUse.set(str(block.id), step)
          const input = block.input as Json | undefined
          if (tool === 'TodoWrite' && Array.isArray(input?.todos)) {
            todos = (input.todos as Json[])
              .filter((t) => str(t?.content))
              .map((t) => ({ content: str(t.content), status: (TODO_STATUS.has(str(t.status)) ? str(t.status) : 'pending') as MindTodo['status'] }))
          }
          const path = str(input?.file_path) || str(input?.notebook_path)
          if (READ_TOOLS.has(tool)) touch(path, 'reads')
          if (EDIT_TOOLS.has(tool)) touch(path, 'edits')
        }
      })
      continue
    }

    if (o.type === 'user' && message) {
      if (typeof content === 'string') {
        // Claude Code also writes its own machinery as "user" lines (command output, caveats).
        if (content.trim() && !content.startsWith('<')) steps.push({ id: `${uuid}:0`, at, kind: 'prompt', text: content.trim() })
        continue
      }
      if (!Array.isArray(content)) continue
      content.forEach((raw, b) => {
        const block = raw as Json
        if (block.type === 'tool_result') {
          const step = byToolUse.get(str(block.tool_use_id))
          if (!step) return
          step.ok = block.is_error !== true
          if (!step.ok) step.error = firstLine(block.content)
          if (step.tool && EDIT_TOOLS.has(step.tool)) step.diff = countDiff(o.toolUseResult)
        } else if (block.type === 'text' && str(block.text).trim() && !str(block.text).startsWith('<')) {
          steps.push({ id: `${uuid}:${b}`, at, kind: 'prompt', text: str(block.text).trim() })
        }
      })
    }
  }

  return {
    sessionId,
    found: lines.length > 0,
    steps: steps.slice(-MIND_MAX_STEPS),
    todos,
    files: [...files.values()].sort((a, b) => b.edits - a.edits || b.reads - a.reads),
    model,
    contextTokens,
    updatedAt
  }
}

// --- control ------------------------------------------------------------------

/** What a person can do to a live session from Agent Ship. */
export type ControlAction =
  | { kind: 'note'; text: string }
  | { kind: 'pause' }
  | { kind: 'resume'; note?: string }
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'stop'; reason?: string }

/** A tool call a paused session is holding, waiting for a person. */
export interface PendingCall {
  tool: string
  target: string
  since: number
}

export interface SessionControlState {
  sessionId: string
  paused: boolean
  /** Notes written but not yet delivered (they go with the agent's next step). */
  queued: string[]
  /** Set until the agent's next step, which ends its turn. */
  stopping: boolean
  pending: PendingCall[]
}

/** How long a pause can hold an agent. Claude Code kills a command hook after 600s. */
export const PAUSE_HOLD_MS = 9 * 60 * 1000

/** How a note reaches the agent: framed so it knows who is talking. */
export const noteText = (notes: readonly string[]): string =>
  `Message from the person supervising you in Agent Ship (read it and take it into account, then carry on):\n${notes.map((n) => `- ${n}`).join('\n')}`
