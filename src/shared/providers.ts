// The AI companies Agent Ship can work with, and which one does what. Each works through that company's own
// agent CLI, signed in with the person's own account: Agent Ship never holds a sign-in of its own, and never
// takes a subscription's token out of its CLI (the companies' terms forbid it, and accounts are closed for it).
import type { Role } from './router'

export type ProviderId = 'anthropic' | 'openai' | 'google' | 'openrouter' | 'local'

export interface ProviderInfo {
  id: ProviderId
  /** The company, as people say it. */
  name: string
  /** Its agent, which Agent Ship drives. */
  product: string
  /** The program on the PATH. */
  cli: string
  /** How to install it, shown when it is missing. */
  install: string
  /** How to sign in, run in a terminal for the person (it opens the company's own sign-in page). */
  signIn: string
  /** False while Agent Ship cannot drive it yet: listed, so people see what is coming. */
  ready: boolean
}

export const PROVIDERS: readonly ProviderInfo[] = [
  { id: 'anthropic', name: 'Anthropic', product: 'Claude Code', cli: 'claude', install: 'npm install -g @anthropic-ai/claude-code', signIn: 'claude', ready: true },
  { id: 'openai', name: 'OpenAI', product: 'Codex', cli: 'codex', install: 'npm install -g @openai/codex', signIn: 'codex login', ready: true },
  { id: 'google', name: 'Google', product: 'Gemini CLI', cli: 'gemini', install: 'npm install -g @google/gemini-cli', signIn: 'gemini', ready: false },
  { id: 'openrouter', name: 'Any model (OpenRouter)', product: 'OpenCode', cli: 'opencode', install: 'npm install -g opencode-ai', signIn: 'opencode auth login', ready: false },
  { id: 'local', name: 'On this computer (Ollama)', product: 'OpenCode', cli: 'opencode', install: 'npm install -g opencode-ai', signIn: 'ollama serve', ready: false }
]

export const providerInfo = (id: ProviderId): ProviderInfo => PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]

/** The jobs a person can give to a company, each a group of the router's roles. */
export type Job = 'build' | 'review' | 'plan' | 'quick'
export const JOBS: readonly { id: Job; label: string; roles: readonly Role[] }[] = [
  { id: 'build', label: 'Builds and repairs', roles: ['build', 'merge'] },
  { id: 'review', label: 'Reviews and tries the app', roles: ['review', 'qa'] },
  { id: 'plan', label: 'Plans and interviews', roles: ['planner', 'interview', 'director'] },
  { id: 'quick', label: 'Small calls', roles: ['classify'] }
]

export interface ModelSettings {
  /** Who does a job nobody chose a company for. */
  primary: ProviderId
  /** A company per job, where the person chose one. */
  jobs: Partial<Record<Job, ProviderId>>
  /** A model to ask for by name, per company (else the CLI's own default, at the effort the step needs). */
  models: Partial<Record<ProviderId, string>>
}

export const DEFAULT_MODEL_SETTINGS: ModelSettings = { primary: 'anthropic', jobs: {}, models: {} }

const usable = (id: unknown): id is ProviderId => PROVIDERS.some((p) => p.id === id && p.ready)

/** Settings read from a file, with anything unknown or not yet usable dropped. */
export function parseModelSettings(raw: unknown): ModelSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const jobs: ModelSettings['jobs'] = {}
  const rj = (r.jobs && typeof r.jobs === 'object' ? r.jobs : {}) as Record<string, unknown>
  for (const j of JOBS) if (usable(rj[j.id])) jobs[j.id] = rj[j.id] as ProviderId
  const models: ModelSettings['models'] = {}
  const rm = (r.models && typeof r.models === 'object' ? r.models : {}) as Record<string, unknown>
  for (const p of PROVIDERS) {
    const m = rm[p.id]
    if (typeof m === 'string' && /^[\w.:/-]{1,80}$/.test(m.trim())) models[p.id] = m.trim()
  }
  return { primary: usable(r.primary) ? r.primary : 'anthropic', jobs, models }
}

/** The company that does this role. */
export function providerFor(s: ModelSettings, role?: Role): ProviderId {
  const job = role ? JOBS.find((j) => j.roles.includes(role))?.id : undefined
  return (job && s.jobs[job]) || s.primary
}
