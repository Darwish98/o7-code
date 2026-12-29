import { ipcMain, shell } from 'electron'
import { weeklyUsage } from '../live/transcripts'
import { currentPath } from '../preview/preview'
import { latestVersion } from '../accounts/cliVersions'
import { codexModels, openInTerminal, providerNews, providerStatuses } from '../accounts/models'
import type { ProviderId } from '../../shared/models/providers'
import { privacy } from '../privacy'
import type { AppContext } from '../appContext'

/** Settings, Models: who does each job, signing in, and what is left of each company's plan. */
export function registerAccounts(ctx: AppContext): void {
  const { claudeLogin, models, checkClaudeSignIn, probeUsage, refreshCodexLive, codexUsageNow } = ctx
  // Who does each job, and whether each company's agent is installed and signed in.
  ipcMain.handle('models:get', () => models())
  // The models a company offers this account, where its CLI keeps a list (Codex does).
  ipcMain.handle('models:list', (_evt, id: ProviderId) => (id === 'openai' ? codexModels() : []))
  ipcMain.handle('models:set', (_evt, raw: unknown) => ctx.setModels(raw))
  ipcMain.handle('models:status', async () => providerStatuses({ freshPath: currentPath, claudeAnswered: Boolean(ctx.planUsage && Date.now() - ctx.planUsage.at < 24 * 3600_000), claude: await checkClaudeSignIn() }))
  // Whether each company's agent is behind, and which models that keeps back. With version checks off, nobody is asked.
  ipcMain.handle('models:news', () => providerNews({ freshPath: currentPath, seen: ctx.seenModels(), latest: privacy().updateChecks ? latestVersion : undefined }))
  // Signing in to Claude from inside the app (signin.ts): Claude's own page opens in the browser.
  ipcMain.handle('signin:state', () => ({ needed: ctx.claudeSignedOut, login: claudeLogin.current }))
  ipcMain.handle('signin:check', () => checkClaudeSignIn())
  ipcMain.handle('signin:start', () => claudeLogin.start())
  ipcMain.handle('signin:code', (_evt, code: unknown) => typeof code === 'string' && claudeLogin.sendCode(code))
  ipcMain.handle('signin:cancel', () => claudeLogin.cancel())
  // Only the page the sign-in command itself printed, and only Anthropic's (signInUrl checks the address).
  ipcMain.handle('signin:open', () => {
    const url = claudeLogin.current.url
    if (url) void shell.openExternal(url)
  })
  // Only on the person's click: opens a terminal on that company's own sign-in, install or update.
  ipcMain.handle('models:open', (_evt, a: { id: ProviderId; what: 'signIn' | 'install' | 'update' }) => openInTerminal(a.id, a.what === 'install' || a.what === 'update' ? a.what : 'signIn', currentPath))
  ipcMain.handle('usage:wait', () => ctx.usageGate?.current() ?? null)
  // What is left of the Codex plan, read from Codex's own logs.
  ipcMain.handle('usage:codex', () => {
    refreshCodexLive()
    return codexUsageNow()
  })
  // The plan's live usage: what the last call reported, read again with a tiny call when it is old.
  ipcMain.handle('usage:plan', () => {
    void probeUsage().catch(() => undefined)
    return ctx.planUsage
  })
  ipcMain.handle('usage:weekly', () => weeklyUsage())
}
