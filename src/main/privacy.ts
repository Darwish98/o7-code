// The person's privacy choices (src/shared/privacy.ts), kept in privacy.json in Agent Ship's data folder.
// Read once at start and held here, so the engine asks without touching the disk or Electron.
import fs from 'node:fs'
import { DEFAULT_PRIVACY, parsePrivacy, type PrivacySettings } from '../shared/privacy'

let current: PrivacySettings = { ...DEFAULT_PRIVACY }

/** The choices in force now. */
export const privacy = (): PrivacySettings => current

/** Reads the saved choices; a missing or unreadable file means the defaults. */
export function loadPrivacy(file: string): PrivacySettings {
  try {
    current = parsePrivacy(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch {
    current = { ...DEFAULT_PRIVACY }
  }
  return current
}

/** Saves a change (only the known switches, only true or false) and puts it in force. */
export function savePrivacy(file: string, patch: unknown): PrivacySettings {
  const p = patch && typeof patch === 'object' && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {}
  const next = parsePrivacy({ ...current, ...Object.fromEntries(Object.entries(p).filter(([k, v]) => k in DEFAULT_PRIVACY && typeof v === 'boolean')) })
  try {
    fs.writeFileSync(file, JSON.stringify(next, null, 2))
  } catch {
    // Kept for this run.
  }
  current = next
  return current
}
