import { saveOverrides, savedOverrides } from '../configStore'
import { app, ipcMain } from 'electron'
import { uninstallHooks } from '../live/hooks'
import { privacy, savePrivacy } from '../privacy'
import type { PrivacySettings } from '../../shared/privacy'
import { log, logPath } from '../log'
import { mutePreviews } from '../preview/preview'
import type { AppContext } from '../appContext'

/** The app itself: updates, privacy switches, saved config changes, sound, restart, and the renderer's crash reports. */
export function registerApp(ctx: AppContext): void {
  const { ensureHooksInstalled, privacyFile } = ctx
  // Updates: this version, the newest release, and getting it.
  ipcMain.handle('updates:get', () => ctx.updates?.get() ?? null)
  ipcMain.handle('updates:check', () => ctx.updates?.check() ?? null)
  ipcMain.handle('updates:download', () => ctx.updates?.download() ?? null)
  ipcMain.handle('updates:install', () => ctx.updates?.install())
  ipcMain.handle('updates:auto', (_evt, on: boolean) => ctx.updates?.setAuto(Boolean(on)) ?? null)

  // Settings, Privacy: what Agent Ship sends beyond the chosen AI company, each one a switch (PRIVACY.md).
  ipcMain.handle('privacy:get', () => privacy())
  ipcMain.handle('privacy:set', (_evt, patch: unknown): { settings: PrivacySettings; error?: string } => {
    const before = privacy().liveHook
    const settings = savePrivacy(privacyFile(), patch)
    if (settings.liveHook === before || process.env.AGENT_SHIP_SKIP_HOOKS) return { settings }
    if (settings.liveHook) {
      ensureHooksInstalled()
      return { settings }
    }
    const r = uninstallHooks()
    return r.ok ? { settings } : { settings, error: 'Your Claude Code settings file could not be read, so the hook was left in it. Remove the agent-ship entries from ~/.claude/settings.json by hand.' }
  })
  // Settings, Advanced: changes to config/, saved now and applied on the next start.
  ipcMain.handle('config:saved', () => savedOverrides())
  ipcMain.handle('config:save', (_evt, raw: unknown) => saveOverrides(raw))
  // Agent Ship makes no sound of its own: this mutes your app, open in App.
  ipcMain.handle('app:mute', (_evt, muted: unknown) => {
    ctx.mainWindow?.webContents.setAudioMuted(muted === true)
    mutePreviews(muted === true)
  })
  // Restart to apply them: runs in progress are suspended first (before-quit) and can be resumed.
  ipcMain.handle('app:relaunch', () => {
    app.relaunch()
    app.quit()
  })

  // The renderer's error boundary reports here so a crash leaves a trace.
  ipcMain.handle('log:error', (_evt, message: string) => {
    log.error('renderer', String(message).slice(0, 8_000))
    return logPath()
  })
}
