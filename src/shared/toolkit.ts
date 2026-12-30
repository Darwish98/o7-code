// What a step's agent can be given beyond its prompt: the toolkit (a Claude
// Code plugin of skills, a second-look helper agent and a test guard, in
// `agents/toolkit`; "brain" in code and saved flows) and MCP servers from a
// short, vetted catalogue.
import { MCP_SERVERS } from '../../config/providers'

export type McpId = 'docs' | 'browser'

export interface McpServer {
  id: McpId
  /** The server's name in Claude Code, which its tools are prefixed with (`mcp__<name>__...`). */
  name: string
  label: string
  what: string
  /** The npm package, pinned: a server's tool descriptions become trusted prompt text. */
  pkg: string
  args: string[]
}

/** The catalogue, with each package's pinned version: config/providers.ts. */
export const MCP_CATALOG: Readonly<Record<McpId, McpServer>> = MCP_SERVERS

/** The permission rule that lets a step use every tool of a server. */
export const mcpAllow = (id: McpId): string => `mcp__${MCP_CATALOG[id].name}`

/**
 * How Agent Ship starts npx for a step's servers: a full path (and the arguments before npx's own), and Agent
 * Ship's own PATH for the server. A step runs with the project's node_modules/.bin first on PATH, so a bare
 * `npx` (or the `node` an npx package's shim asks for) could be a program the repository committed.
 */
export interface McpLaunch {
  command: string
  prefix: string[]
  path: string
}

/**
 * The `--mcp-config` JSON for these servers. They run through npx (downloaded on first use): started as `launch`
 * says when Agent Ship found it (src/main/engine/which.ts), else by name (native Windows needs `cmd /c` for that).
 */
export function mcpConfigJson(ids: readonly McpId[], platform: NodeJS.Platform, browser?: string | null, launch?: McpLaunch, drive?: string): string {
  const servers: Record<string, { command: string; args: string[]; env?: Record<string, string> }> = {}
  for (const id of new Set(ids)) {
    const s = MCP_CATALOG[id]
    // A desktop app that is running is driven itself (`drive`), with no browser of its own. Else the installed
    // browser, when Playwright's default (Chrome) may not be there.
    const args = id !== 'browser' ? s.args : drive ? ['--cdp-endpoint', drive] : [...s.args, ...(browser ? ['--browser', browser] : [])]
    const npx = ['-y', s.pkg, ...args]
    servers[s.name] = launch
      ? { command: launch.command, args: [...launch.prefix, ...npx], env: { PATH: launch.path } }
      : platform === 'win32'
        ? { command: 'cmd', args: ['/c', 'npx', ...npx] }
        : { command: 'npx', args: npx }
  }
  return JSON.stringify({ mcpServers: servers })
}

/** The tools a step needs to use what it was given: skills, subagents and its servers. */
export function brainTools(brain: boolean, mcp: readonly McpId[]): string[] {
  return [...(brain ? ['Skill', 'Agent', 'Task'] : []), ...new Set(mcp.map(mcpAllow))]
}

