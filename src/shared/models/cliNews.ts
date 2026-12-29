// Whether a company's agent on this computer is behind, and which models that keeps back. Agent Ship asks Claude
// Code for a tier ("opus"), and Claude Code runs the newest one it knows: an old Claude Code runs an old Opus,
// and says nothing. This is what lets Settings, Models say it. Pure: versions and what was seen in, words out.
import { CLAUDE } from '../../../config/models'
import { newer } from '../release'
import type { ProviderId } from './providers'
import type { ModelTier } from './router'

export interface CliNews {
  id: ProviderId
  /** The version installed here. */
  version: string
  /** The newest one published, when it could be asked. */
  latest?: string
  /** A newer version is out. */
  behind: boolean
  /** Models that only a newer version runs: "Opus 5.6". Empty when none is held back. */
  brings: string[]
  /** What each tier runs now, strongest first: "Opus 5.5". Only what was seen, or what this version is known to run. */
  runs: string[]
}

/** The model each tier answered with, and the Claude Code it was seen on. */
export type SeenModels = Partial<Record<ModelTier, { id: string; version: string }>>

/** "claude-opus-5-6" (or with a date after it) is the Opus tier, "Opus 5.6". Null for a model outside the tiers. */
export function claudeModel(id: string): { tier: ModelTier; name: string } | null {
  const m = /^claude-(haiku|sonnet|opus)-(\d+)(?:-(\d{1,2}))?(?:-|\[|$)/.exec(id)
  if (!m) return null
  const tier = m[1] as ModelTier
  return { tier, name: `${CLAUDE.names[tier]} ${m[2]}${m[3] ? `.${m[3]}` : ''}` }
}

/** "2.1.310 (Claude Code)" and "codex-cli 0.172.0" both hold a version. */
export const versionIn = (said: string): string => /\d+\.\d+\.\d+(?:-[\w.]+)?/.exec(said)?.[0] ?? ''

export function cliNews(id: ProviderId, version: string, latest: string | undefined, seen: SeenModels = {}): CliNews {
  const brings: string[] = []
  const runs: string[] = []
  if (id === 'anthropic') {
    const old = CLAUDE.tiers.some((t) => newer(CLAUDE.newest[t].since || '0', version))
    for (const tier of [...CLAUDE.tiers].reverse()) {
      const { name, since } = CLAUDE.newest[tier]
      // With no known first version, an old Claude Code may or may not run it: said only once it was seen.
      const held = since ? newer(since, version) : old
      if (held && since) brings.push(name)
      // What it answered with before an update says nothing about what it runs after one.
      const s = seen[tier]
      const now = s && s.version === version ? claudeModel(s.id)?.name : held ? undefined : name
      if (now) runs.push(now)
    }
  }
  return { id, version, ...(latest ? { latest } : {}), behind: brings.length > 0 || Boolean(latest && newer(latest, version)), brings, runs }
}
