// The installed version of each company's agent, the newest one published, and the Claude model each tier was last
// seen to run. The newest version is asked of the public npm registry (a plain read of a public package's page:
// nothing about the person or their projects goes with it), and only while version checks are on.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { claudeModel, type SeenModels } from '../../shared/models/cliNews'
import type { ProviderId } from '../../shared/models/providers'

const PACKAGES: Partial<Record<ProviderId, string>> = { anthropic: '@anthropic-ai/claude-code', openai: '@openai/codex' }
const FRESH_MS = 6 * 3600_000
/** After a failure, not asked again for a while: an offline computer should not try on every look. */
const RETRY_MS = 10 * 60_000

/** Claude Code's own update channel: someone on "stable" is not behind until stable moves. */
function claudeChannel(home = os.homedir()): 'stable' | 'latest' {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')) as { autoUpdatesChannel?: unknown }
    return s.autoUpdatesChannel === 'stable' ? 'stable' : 'latest'
  } catch {
    return 'latest'
  }
}

const asked = new Map<ProviderId, { at: number; version?: string }>()

export async function latestVersion(id: ProviderId, fetcher: typeof fetch = fetch, now = Date.now()): Promise<string | undefined> {
  const pkg = PACKAGES[id]
  if (!pkg) return undefined
  const kept = asked.get(id)
  if (kept && now - kept.at < (kept.version ? FRESH_MS : RETRY_MS)) return kept.version
  let version: string | undefined
  try {
    const res = await fetcher(`https://registry.npmjs.org/-/package/${pkg}/dist-tags`, { signal: AbortSignal.timeout(6_000) })
    if (res.ok) {
      const tags = (await res.json()) as Record<string, unknown>
      const v = (id === 'anthropic' && tags[claudeChannel()]) || tags.latest
      if (typeof v === 'string' && /^\d+\.\d+\.\d+/.test(v)) version = v
    }
  } catch {
    /* offline: say nothing rather than something wrong */
  }
  asked.set(id, { at: now, version })
  return version
}

/** The Claude model each tier answered with, kept in a file, so Settings can say what runs without a call. */
export class SeenModelsFile {
  private seen: SeenModels | null = null
  constructor(private readonly file: () => string) {}

  get(): SeenModels {
    if (this.seen) return this.seen
    try {
      const raw = JSON.parse(fs.readFileSync(this.file(), 'utf8')) as unknown
      this.seen = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as SeenModels) : {}
    } catch {
      this.seen = {}
    }
    return this.seen
  }

  note(id: string, version: string): void {
    const m = claudeModel(id)
    if (!m || !version) return
    const was = this.get()[m.tier]
    if (was?.id === id && was.version === version) return
    this.seen = { ...this.get(), [m.tier]: { id, version } }
    try {
      fs.writeFileSync(this.file(), JSON.stringify(this.seen))
    } catch {
      /* kept for this run */
    }
  }
}
