// The AI companies Agent Ship can work with, and the MCP servers a step can be given. Each company works through
// its own agent CLI, signed in with the person's own account (see src/shared/models/providers.ts for the rules).
import type { McpId, McpServer } from '../src/shared/toolkit'
import type { ProviderInfo } from '../src/shared/models/providers'

/** Every company, in the order Settings, Models shows them. `ready: false` lists one as coming. */
export const PROVIDERS: readonly ProviderInfo[] = [
  { id: 'anthropic', name: 'Anthropic', product: 'Claude Code', cli: 'claude', install: 'npm install -g @anthropic-ai/claude-code', update: 'claude update', signIn: 'claude', ready: true },
  { id: 'openai', name: 'OpenAI', product: 'Codex', cli: 'codex', install: 'npm install -g @openai/codex', update: 'codex update', signIn: 'codex login', ready: true },
  // On hold: reports of Google closing accounts used through harnesses (planning/STRATEGY.md §3).
  { id: 'google', name: 'Google', product: 'Gemini CLI', cli: 'gemini', install: 'npm install -g @google/gemini-cli', update: 'npm install -g @google/gemini-cli', signIn: 'gemini', ready: false },
  { id: 'openrouter', name: 'Any model (OpenRouter)', product: 'OpenCode', cli: 'opencode', install: 'npm install -g opencode-ai', update: 'npm install -g opencode-ai', signIn: 'opencode auth login', ready: false },
  { id: 'local', name: 'On this computer (Ollama)', product: 'OpenCode', cli: 'opencode', install: 'npm install -g opencode-ai', update: 'npm install -g opencode-ai', signIn: 'ollama serve', ready: false }
]

/**
 * The MCP servers a step can be given: a short, vetted catalogue. Each npm package is
 * pinned to a version, because a server's tool descriptions become trusted prompt text: update one on purpose,
 * after reading what changed.
 */
export const MCP_SERVERS: Readonly<Record<McpId, McpServer>> = {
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
