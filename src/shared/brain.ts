// What a step's agent can be given beyond its prompt: Agent Ship's brain (a
// Claude Code plugin of skills, a reviewer subagent and a test guard, in
// `brain/`) and MCP servers from a short, vetted catalogue. See
// planning/VISION.md §7 for why these and not others.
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
export function mcpConfigJson(ids: readonly McpId[], platform: NodeJS.Platform, browser?: string | null, launch?: McpLaunch): string {
  const servers: Record<string, { command: string; args: string[]; env?: Record<string, string> }> = {}
  for (const id of new Set(ids)) {
    const s = MCP_CATALOG[id]
    // The installed browser to drive, when Playwright's default (Chrome) may not be there.
    const npx = ['-y', s.pkg, ...s.args, ...(id === 'browser' && browser ? ['--browser', browser] : [])]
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

/** What the brain gives an agent, as the run confirmation and the Plan view say it. */
export const BRAIN_SKILLS: { name: string; what: string }[] = [
  { name: 'spec-first', what: 'Writes the failing test from the task’s “Done when” before the code.' },
  { name: 'verify-before-done', what: 'Ticks a task only with evidence: the tests and the task’s own check, run and passing.' },
  { name: 'debug-systematically', what: 'Reproduce, isolate, fix the cause, add a regression test. No guessing.' },
  { name: 'ask-when-stuck', what: 'Ends with a QUESTION for you instead of inventing an answer.' },
  { name: 'learn-from-mistakes', what: 'Turns each mistake it fixed into a one-line rule in planning/LESSONS.md.' },
  { name: 'current-docs', what: 'Looks library APIs up (Context7, npm view) before using them.' },
  { name: 'check-in-browser', what: 'For UI work: opens the page in a real browser and clicks through it.' },
  { name: 'design-taste', what: 'Gives what people see a direction and a finish, then judges it by looking.' },
  { name: 'make-it-feel-good', what: 'Feedback, motion and a first minute that teaches: responsive, not just correct.' },
  { name: 'free-assets', what: 'Free, properly licensed textures, models, sounds and fonts, each source recorded.' }
]
