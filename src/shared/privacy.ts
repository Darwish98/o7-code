// What Agent Ship sends, or lets agents send, beyond the AI company a person chose: each one a person can turn
// off in Settings, Privacy. PRIVACY.md says the same in full.

export interface PrivacySettings {
  /** Ask GitHub whether a newer Agent Ship is out, and npm whether a newer Claude Code or Codex is. They see the IP address. */
  updateChecks: boolean
  /** Give build steps Context7 (Upstash), for current library docs. The agents' doc lookups go to it. */
  docsLookups: boolean
  /** A hook in ~/.claude/settings.json tells Agent Ship what Claude Code sessions do, for Live. Stays on this computer. */
  liveHook: boolean
}

export const DEFAULT_PRIVACY: PrivacySettings = { updateChecks: true, docsLookups: true, liveHook: true }

/** A saved file, read leniently: a missing or odd value keeps its default. */
export function parsePrivacy(raw: unknown): PrivacySettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const pick = (k: keyof PrivacySettings): boolean => (typeof o[k] === 'boolean' ? (o[k] as boolean) : DEFAULT_PRIVACY[k])
  return { updateChecks: pick('updateChecks'), docsLookups: pick('docsLookups'), liveHook: pick('liveHook') }
}

/** The MCP servers a step may start, with Context7 left out when docs lookups are off. */
export function allowedMcp<T extends string>(ids: readonly T[], p: Pick<PrivacySettings, 'docsLookups'>): T[] {
  return p.docsLookups ? [...ids] : ids.filter((id) => id !== 'docs')
}

/** Where Agent Ship's privacy notice is published. */
export const PRIVACY_URL = 'https://github.com/Darwish98/Agent-ship/blob/main/PRIVACY.md'
