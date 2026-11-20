// Agents start dev servers to try their work and do not always stop them. A server left running
// keeps its port and its scratch directory, and over a night of tasks they pile up (found by the
// benchmark, 12 Nov 2026: four after one plan). So when a scratch worktree goes, whatever is still
// running from inside it is stopped first.
//
// Only ever a scratch worktree Agent Ship made: never the project folder, where a person may be
// running a server of their own.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const TIMEOUT_MS = 15_000

/** Processes whose command line names this directory, other than this one. Windows. */
const WINDOWS_SCRIPT =
  "$d = $env:AGENT_SHIP_STRAY_DIR.ToLower(); Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.ProcessId -ne [int]$env:AGENT_SHIP_STRAY_SELF -and $_.CommandLine -and $_.CommandLine.ToLower().Contains($d) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $_.ProcessId }"

const run = (cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> =>
  new Promise((resolve) => {
    execFile(cmd, args, { env, timeout: TIMEOUT_MS, windowsHide: true, encoding: 'utf8' }, (_err, stdout) => resolve(String(stdout ?? '')))
  })

/** True for a directory it is safe to match on: absolute, deep enough to be nobody's home or drive, and not `keep` or above it. */
export function isScratchDir(dir: string, keep?: string): boolean {
  if (!dir || !path.isAbsolute(dir)) return false
  const full = path.resolve(dir)
  if (full.split(path.sep).filter(Boolean).length < 3) return false
  if (!keep) return true
  const kept = path.resolve(keep)
  const rel = path.relative(full, kept)
  // `keep` is the directory itself or inside it: stopping by this path would reach the project.
  return rel !== '' && (rel.startsWith('..') || path.isAbsolute(rel))
}

/**
 * Stops every process still running from inside a scratch directory and says how many. Never
 * throws: a server that could not be stopped is no reason to fail the task that left it.
 */
export async function stopStrays(dir: string, keep?: string): Promise<number> {
  // A directory that is already gone has nothing running from inside it.
  if (!isScratchDir(dir, keep) || !fs.existsSync(dir)) return 0
  const full = path.resolve(dir)
  try {
    if (process.platform === 'win32') {
      const out = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], {
        ...process.env,
        AGENT_SHIP_STRAY_DIR: full,
        AGENT_SHIP_STRAY_SELF: String(process.pid)
      })
      return out.split(/\r?\n/).filter((l) => /^\d+$/.test(l.trim())).length
    }
    const out = await run('ps', ['-axo', 'pid=,command='], process.env)
    let stopped = 0
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line)
      if (!m || !m[2].includes(full)) continue
      const pid = Number(m[1])
      if (pid === process.pid || pid === process.ppid) continue
      try {
        process.kill(pid, 'SIGTERM')
        stopped++
      } catch {
        // Already gone.
      }
    }
    return stopped
  } catch {
    return 0
  }
}
