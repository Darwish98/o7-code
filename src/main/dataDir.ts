// Where the app keeps its data. The folder is named after the app, and the app was called Agent Ship until
// 30 December 2026: a person who used it then goes on with that folder. It is never moved or renamed, because
// every git worktree inside it, and each one's repository, records its full path.
import fs from 'node:fs'
import path from 'node:path'

export const APP_NAME = 'o7 Code'
const OLD_NAME = 'Agent Ship'

/** The old data folder, when it holds this person's data and the new one does not; null for the app's own folder. */
export function oldDataDir(appData: string, exists: (p: string) => boolean = fs.existsSync): string | null {
  // What only the app itself writes: Electron makes the bare folder, with its caches, for anyone who asks for it.
  const used = (dir: string): boolean => ['shipyard.json', 'runs', 'plans', 'privacy.json'].some((f) => exists(path.join(dir, f)))
  const old = path.join(appData, OLD_NAME)
  return used(old) && !used(path.join(appData, APP_NAME)) ? old : null
}
