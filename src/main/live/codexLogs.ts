// Where Codex keeps a session's log: $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl (by default
// under ~/.codex). Read for the Live tab, the newest days first, and only ever the end of a long one.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseCodexMind } from '../../shared/live/codexMind'
import { parseMind, type MindView } from '../../shared/live/mind'
import { codexUsageFrom, type CodexUsage } from '../../shared/models/usageLimit'

const sessionsDir = (): string => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions')
const found = new Map<string, string>()

const newestFirst = (dir: string): string[] => {
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => /^\d+$/.test(n))
      .sort((a, b) => Number(b) - Number(a))
  } catch {
    return []
  }
}

/** The log of this Codex thread, or null. Looks through the last fortnight of days, newest first. */
export function findRollout(thread: string, root = sessionsDir()): string | null {
  const known = found.get(thread)
  if (known && fs.existsSync(known)) return known
  if (!/^[\w-]{8,80}$/.test(thread)) return null
  let days = 0
  for (const y of newestFirst(root))
    for (const m of newestFirst(path.join(root, y)))
      for (const d of newestFirst(path.join(root, y, m))) {
        if (++days > 14) return null
        const dir = path.join(root, y, m, d)
        const name = (() => {
          try {
            return fs.readdirSync(dir).find((n) => n.endsWith(`-${thread}.jsonl`))
          } catch {
            return undefined
          }
        })()
        if (name) {
          found.set(thread, path.join(dir, name))
          return path.join(dir, name)
        }
      }
  return null
}

/**
 * What is left of the Codex plan: the newest limit report Codex wrote into any session log (its live stream does
 * not carry one). The newest logs are read from the end, and each is read again only once it has changed.
 */
const usageSeen = new Map<string, { mtime: number; usage: CodexUsage | null }>()
export function latestCodexUsage(root = sessionsDir()): CodexUsage | null {
  const files: { file: string; mtime: number }[] = []
  let days = 0
  for (const y of newestFirst(root))
    for (const m of newestFirst(path.join(root, y)))
      for (const d of newestFirst(path.join(root, y, m))) {
        if (++days > 14 || files.length >= 12) break
        const dir = path.join(root, y, m, d)
        for (const name of (() => {
          try {
            return fs.readdirSync(dir).filter((n) => n.startsWith('rollout-') && n.endsWith('.jsonl'))
          } catch {
            return []
          }
        })()) {
          try {
            files.push({ file: path.join(dir, name), mtime: fs.statSync(path.join(dir, name)).mtimeMs })
          } catch {
            // Gone since it was listed.
          }
        }
      }
  let best: CodexUsage | null = null
  for (const { file, mtime } of files.sort((a, b) => b.mtime - a.mtime).slice(0, 6)) {
    const known = usageSeen.get(file)
    let usage = known && known.mtime === mtime ? known.usage : null
    if (!known || known.mtime !== mtime) {
      usage = lastUsageIn(file)
      usageSeen.set(file, { mtime, usage })
      if (usageSeen.size > 200) usageSeen.delete(usageSeen.keys().next().value as string)
    }
    if (usage && (!best || usage.at > best.at)) best = usage
  }
  return best
}

/** The last limit report in one log, read from its last 512 KB. */
function lastUsageIn(file: string): CodexUsage | null {
  try {
    const size = fs.statSync(file).size
    const from = Math.max(0, size - 512 * 1024)
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(size - from)
    fs.readSync(fd, buf, 0, buf.length, from)
    fs.closeSync(fd)
    const lines = buf.toString('utf8').split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"rate_limits":{')) continue
      try {
        const e = JSON.parse(lines[i]) as { timestamp?: string; payload?: { rate_limits?: unknown } }
        const u = codexUsageFrom(e.payload?.rate_limits, Date.parse(String(e.timestamp ?? '')) || Date.now())
        if (u) return u
      } catch {
        // A line cut at the start of what was read.
      }
    }
  } catch {
    // Unreadable now; looked at again next time.
  }
  return null
}

/** Live's view of a Codex step, read from the end of its log (at most 2 MB of it). */
export function readCodexMind(sessionId: string, thread: string, root?: string, maxBytes = 2 * 1024 * 1024): MindView {
  const file = findRollout(thread, root)
  if (!file) return { ...parseMind([], sessionId), agent: 'codex' }
  try {
    const size = fs.statSync(file).size
    const from = Math.max(0, size - maxBytes)
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(size - from)
    fs.readSync(fd, buf, 0, buf.length, from)
    fs.closeSync(fd)
    const lines = buf.toString('utf8').split('\n')
    // Started partway into a line: that first piece is not a whole entry.
    return parseCodexMind(from > 0 ? lines.slice(1) : lines, sessionId)
  } catch {
    return { ...parseMind([], sessionId), agent: 'codex' }
  }
}
