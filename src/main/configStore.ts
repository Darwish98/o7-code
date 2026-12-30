// A person's changes to config/ (Settings, Advanced), kept in config-overrides.json in o7 Code's data folder and
// applied when o7 Code starts. Imported first by src/main/index.ts, so the changes are in place before any other
// module reads config/: several keep a value from it when they load.
import { app, ipcMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { applyOverrides, checkOverrides, type Overrides } from '../shared/configEdit'
import { APP_NAME, oldDataDir } from './dataDir'

// The data folder is named after the app, so the name is set before the folder is first asked for.
app.setName(APP_NAME)
const old = app.commandLine.hasSwitch('user-data-dir') ? null : oldDataDir(app.getPath('appData'))
if (old) app.setPath('userData', old)

const file = (): string => path.join(app.getPath('userData'), 'config-overrides.json')

function read(): unknown {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8'))
  } catch {
    return {}
  }
}

/** What this start applied: the window applies the same, so both sides agree until the next start. */
export const RUNNING: Readonly<Overrides> = (() => {
  const { applied, rejected } = applyOverrides(read())
  if (rejected.length) console.warn(`[config] left out ${rejected.length} saved change(s):`, rejected.map((r) => `${r.path} (${r.why})`).join(', '))
  return applied
})()

// The window asks for them synchronously, from its preload, before its own code loads.
ipcMain.on('config:running', (e) => {
  e.returnValue = RUNNING
})

/** Saves a person's changes (only those that fit). They take effect on the next start. */
export function saveOverrides(raw: unknown): { saved: Overrides; rejected: { path: string; why: string }[] } {
  const { ok, rejected } = checkOverrides(raw)
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.writeFileSync(file(), JSON.stringify(ok, null, 2))
  return { saved: ok, rejected }
}

/** What is saved now: what the next start will apply. */
export function savedOverrides(): Overrides {
  return checkOverrides(read()).ok
}
