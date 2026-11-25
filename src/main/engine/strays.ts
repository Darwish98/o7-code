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

/**
 * Everything a finished process started that is still running: an agent's browser-automation server and
 * its Chrome, a dev server it ran to try its work. On Windows these outlive the agent, and over a day of
 * runs they pile up and load the machine. Windows keeps a process's parent id after the parent exits, so
 * the leftovers are found exactly: children of `pid` (and theirs), made after `since`. A process that took
 * the same id later is told apart by when it was made.
 */
const DESCENDANTS_SCRIPT = [
  '$root = [int]$env:AGENT_SHIP_ROOT',
  '$since = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:AGENT_SHIP_SINCE).UtcDateTime',
  '$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CreationDate',
  // The id was taken again by a process made well after ours: its children are not ours.
  '$again = $all | Where-Object { $_.ProcessId -eq $root -and $_.CreationDate.ToUniversalTime() -gt $since.AddSeconds(5) }',
  'if ($again) { exit }',
  '$kids = @{}',
  'foreach ($p in $all) { if (-not $kids.ContainsKey([int]$p.ParentProcessId)) { $kids[[int]$p.ParentProcessId] = New-Object System.Collections.ArrayList }; [void]$kids[[int]$p.ParentProcessId].Add($p) }',
  '$queue = New-Object System.Collections.Queue',
  '$queue.Enqueue($root)',
  'while ($queue.Count -gt 0) { $id = $queue.Dequeue(); if (-not $kids.ContainsKey($id)) { continue }; foreach ($c in $kids[$id]) { if ($c.ProcessId -ne $PID -and $c.CreationDate.ToUniversalTime() -ge $since.AddSeconds(-1)) { $queue.Enqueue([int]$c.ProcessId); Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue; $c.ProcessId } } }',
  // The process itself too, when asked, and only if it is the one started then (not a later one with its id).
  "if ($env:AGENT_SHIP_WITH_ROOT -eq '1') { $r = $all | Where-Object { $_.ProcessId -eq $root -and $_.CreationDate.ToUniversalTime() -ge $since.AddSeconds(-2) -and $_.CreationDate.ToUniversalTime() -le $since.AddSeconds(5) }; if ($r) { Stop-Process -Id $root -Force -ErrorAction SilentlyContinue; $root } }"
].join('; ')

/**
 * Stops what `pid` started after `since`, all the way down. With `withRoot`, `pid` itself too, but only when
 * it is still the process started at `since`: an id the system has given to something else is left alone.
 */
export async function stopDescendants(pid: number | undefined, since: number, withRoot = false): Promise<number> {
  if (!pid) return 0
  try {
    if (process.platform === 'win32') {
      const out = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', DESCENDANTS_SCRIPT], { ...process.env, AGENT_SHIP_ROOT: String(pid), AGENT_SHIP_SINCE: String(Math.floor(since)), AGENT_SHIP_WITH_ROOT: withRoot ? '1' : '0' })
      return out.split(/\r?\n/).filter((l) => /^\d+$/.test(l.trim())).length
    }
    // Elsewhere the agent was started in a process group of its own: what is left of the group goes.
    try {
      process.kill(-pid, 'SIGTERM')
      return 1
    } catch {
      return 0
    }
  } catch {
    return 0
  }
}
