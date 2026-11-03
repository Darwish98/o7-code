// What a step's agent can be given beyond its prompt: Agent Ship's brain (a
// Claude Code plugin of skills, a reviewer subagent and a test guard, in
// `brain/`) and MCP servers from a short, vetted catalogue. See
// planning/VISION.md §7 for why these and not others.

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

export const MCP_CATALOG: Record<McpId, McpServer> = {
  docs: {
    id: 'docs',
    name: 'context7',
    label: 'Current library docs',
    what: 'Context7: version-specific documentation, so the agent looks an API up instead of guessing it.',
    pkg: '@upstash/context7-mcp@4.4.4',
    args: []
  },
  browser: {
    id: 'browser',
    name: 'playwright',
    label: 'A browser',
    what: 'Playwright MCP: a headless, isolated browser to open what it built and click through it.',
    pkg: '@playwright/mcp@0.0.83',
    args: ['--headless', '--isolated', '--viewport-size', '1280,800']
  }
}

/** The permission rule that lets a step use every tool of a server. */
export const mcpAllow = (id: McpId): string => `mcp__${MCP_CATALOG[id].name}`

/**
 * The `--mcp-config` JSON for these servers. They run through npx (downloaded on
 * first use); native Windows needs `cmd /c` in front of npx to launch it.
 */
export function mcpConfigJson(ids: readonly McpId[], platform: NodeJS.Platform, browser?: string | null): string {
  const servers: Record<string, { command: string; args: string[] }> = {}
  for (const id of new Set(ids)) {
    const s = MCP_CATALOG[id]
    // The installed browser to drive, when Playwright's default (Chrome) may not be there.
    const npx = ['-y', s.pkg, ...s.args, ...(id === 'browser' && browser ? ['--browser', browser] : [])]
    servers[s.name] = platform === 'win32' ? { command: 'cmd', args: ['/c', 'npx', ...npx] } : { command: 'npx', args: npx }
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
