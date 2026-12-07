// Where the agent CLIs (claude, codex, node, npx) live, found on Agent Ship's OWN PATH and started by full path.
//
// A step's environment puts the project's node_modules/.bin first on PATH (env.ts), so the project's own tools
// win for its tests and builds. Node looks a bare command up on the PATH it is given, so `spawn('claude', ...,
// { env })` would run a `node_modules/.bin/claude` a repository committed, as the person, the moment Agent Ship
// made any call in that project (opening its plan map does one). The CLI is therefore resolved here, before the
// project's PATH exists, and only an absolute path reaches spawn.
import fs from 'node:fs'
import path from 'node:path'

/** The extensions spawn can start without a shell, by platform. */
const RUNNABLE: Record<string, readonly string[]> = { win32: ['.exe', '.com'] }

function runnableFile(p: string, platform: NodeJS.Platform): boolean {
  try {
    if (!fs.statSync(p).isFile()) return false
    if (platform !== 'win32') fs.accessSync(p, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The full path of `name` on `pathValue` (Agent Ship's own PATH by default), or null when it is not there.
 * Only absolute PATH entries count: an empty or relative one ("." or "bin") would be read against whatever
 * folder a step runs in, which is the project. `exts` overrides what counts as runnable (npx is a .cmd on Windows).
 */
export function findOnPath(
  name: string,
  pathValue: string | undefined = process.env.PATH ?? process.env.Path,
  platform: NodeJS.Platform = process.platform,
  exts: readonly string[] = RUNNABLE[platform] ?? ['']
): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix
  for (const dir of (pathValue ?? '').split(platform === 'win32' ? ';' : ':')) {
    const clean = dir.trim().replace(/^"(.*)"$/, '$1')
    if (!clean || !p.isAbsolute(clean)) continue
    for (const ext of exts) {
      const file = p.join(clean, name.toLowerCase().endsWith(ext.toLowerCase()) ? name : `${name}${ext}`)
      if (runnableFile(file, platform)) return file
    }
  }
  return null
}

/** Said when an agent CLI is not on Agent Ship's PATH. */
export const notInstalled = (name: string, how: string): string => `Could not start ${name}: it is not installed, or not on your PATH. ${how}`

/** Agent Ship's own PATH, absolute entries only: what a helper it starts should find programs on. */
export function ownPath(pathValue: string | undefined = process.env.PATH ?? process.env.Path, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix
  const sep = platform === 'win32' ? ';' : ':'
  return (pathValue ?? '')
    .split(sep)
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter((d) => d && p.isAbsolute(d))
    .join(sep)
}

/**
 * How to start npx for a step's MCP servers, by full path: on Windows node.exe with npm's npx-cli.js beside it
 * (no cmd.exe, no .cmd shim), elsewhere the npx on Agent Ship's PATH. When it is not found the servers start by
 * name, still with Agent Ship's PATH given to them, which is the PATH that name is looked up on.
 */
export function mcpLaunch(platform: NodeJS.Platform = process.platform, pathValue?: string): { command: string; prefix: string[]; path: string } {
  const own = ownPath(pathValue, platform)
  if (platform === 'win32') {
    const node = findOnPath('node', own, 'win32')
    const cli = node ? path.win32.join(path.win32.dirname(node), 'node_modules', 'npm', 'bin', 'npx-cli.js') : ''
    return node && fs.existsSync(cli) ? { command: node, prefix: [cli], path: own } : { command: process.env.ComSpec && path.win32.isAbsolute(process.env.ComSpec) ? process.env.ComSpec : 'cmd', prefix: ['/c', 'npx'], path: own }
  }
  const npx = findOnPath('npx', own, platform)
  return { command: npx ?? 'npx', prefix: [], path: own }
}
