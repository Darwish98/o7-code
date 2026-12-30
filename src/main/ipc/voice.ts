import { downloadVoice, readVoiceFile, removeVoice, voiceDir, voiceState, type VoiceState } from '../voice'
import { ipcMain } from 'electron'
import type { AppContext } from '../appContext'

/** Talking instead of typing: the speech model, downloaded only when asked for. */
export function registerVoice(ctx: AppContext): void {
  const { userDataDir, send } = ctx
  let voiceDownload: AbortController | null = null
  // locale: the language this computer is set to, which picks the model.
  const language = (v: unknown): string => (typeof v === 'string' ? v : 'en')
  ipcMain.handle('voice:status', (_evt, locale: unknown): VoiceState => {
    if (voiceDownload) return { state: 'downloading', done: 0 }
    return voiceState(voiceDir(userDataDir()), language(locale))
  })
  ipcMain.handle('voice:download', async (_evt, locale: unknown) => {
    if (voiceDownload) return { ok: false, error: 'Already downloading.' }
    voiceDownload = new AbortController()
    const r = await downloadVoice(voiceDir(userDataDir()), language(locale), (done) => send('voice-progress', done), voiceDownload.signal)
    voiceDownload = null
    return r
  })
  ipcMain.handle('voice:cancel', () => voiceDownload?.abort())
  ipcMain.handle('voice:file', (_evt, name: unknown) => (typeof name === 'string' ? readVoiceFile(voiceDir(userDataDir()), name) : null))
  ipcMain.handle('voice:remove', () => removeVoice(voiceDir(userDataDir())))
}
