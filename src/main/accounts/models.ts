// Settings, Models: which companies' agents are installed and signed in, and opening each one's own sign-in.
// Agent Ship never sees a password or a token: signing in happens in the company's CLI, in a terminal the
// person types into, and the CLI keeps the sign-in where it always does.
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PROVIDERS, providerInfo, parseModelSettings, type ModelSettings, type ProviderId } from '../../shared/models/providers'
import { cliNews, versionIn, type CliNews, type SeenModels } from '../../shared/models/cliNews'
import { commandPrefix } from '../engine/adapter'
import { codexCommand } from '../engine/codex'

export type ProviderState = 'ready' | 'signed-out' | 'missing' | 'unknown' | 'coming'
export interface ProviderStatus {
  id: ProviderId
  state: ProviderState
}

/** The PATH to look programs up in: today's, on Windows, so one installed while Agent Ship is open is found. */
export type FreshPath = () => Promise<string | undefined>

const envWith = (p: string | undefined): NodeJS.ProcessEnv => {
  if (!p) return process.env
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k]
  env.Path = p
  env.PATH = p
  return env
}

const runs = (cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; out: string }> =>
  new Promise((resolve) => {
    execFile(cmd, args, { env, windowsHide: true, timeout: 10_000, encoding: 'utf8' }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0, out: `${stdout ?? ''}${stderr ?? ''}` })
    )
  })

/** True when the program is on the PATH. */
async function installed(cli: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  return (await runs(process.platform === 'win32' ? 'where' : 'which', [cli], env)).code === 0
}

/**
 * Where each company stands. Claude Code says so itself (`claude auth status`, passed in as `claude`); with an
 * older Claude Code that cannot, it counts as signed in when Agent Ship has seen it answer lately
 * (`claudeAnswered`) or its sign-in is on disk. Codex has `codex login status`.
 */
export async function providerStatuses(o: { freshPath?: FreshPath; claudeAnswered: boolean; claude?: 'in' | 'out' | 'unknown' }): Promise<ProviderStatus[]> {
  const env = envWith(await o.freshPath?.())
  return Promise.all(
    PROVIDERS.map(async (p): Promise<ProviderStatus> => {
      if (!p.ready) return { id: p.id, state: 'coming' }
      // A test's stand-in for the CLI counts as installed, the same as the adapter uses it.
      const standIn = p.id === 'openai' && Boolean(process.env.AGENT_SHIP_CODEX_CMD)
      if (!standIn && !(await installed(p.cli, env))) return { id: p.id, state: 'missing' }
      if (p.id === 'anthropic') {
        if (o.claude === 'in') return { id: p.id, state: 'ready' }
        if (o.claude === 'out') return { id: p.id, state: 'signed-out' }
        const onDisk = fs.existsSync(path.join(os.homedir(), '.claude', '.credentials.json')) || Boolean(process.env.ANTHROPIC_API_KEY)
        return { id: p.id, state: o.claudeAnswered || onDisk ? 'ready' : 'unknown' }
      }
      if (p.id === 'openai') {
        const [bin, ...prefix] = codexCommand(env.PATH)
        return { id: p.id, state: (await runs(bin, [...prefix, 'login', 'status'], env)).code === 0 ? 'ready' : 'signed-out' }
      }
      return { id: p.id, state: 'unknown' }
    })
  )
}

/**
 * How each installed agent stands against the newest published one, and which models that keeps back. `latest`
 * asks for the newest version; left out while version checks are off, when only what is already known is said.
 */
export async function providerNews(o: { freshPath?: FreshPath; seen: SeenModels; latest?: (id: ProviderId) => Promise<string | undefined> }): Promise<CliNews[]> {
  const env = envWith(await o.freshPath?.())
  const all = await Promise.all(
    PROVIDERS.filter((p) => p.ready).map(async (p): Promise<CliNews | null> => {
      // A test's stand-in for the CLI has no version to compare.
      if (process.env[p.id === 'openai' ? 'AGENT_SHIP_CODEX_CMD' : 'AGENT_SHIP_CLAUDE_CMD']) return null
      const [bin, ...prefix] = p.id === 'openai' ? codexCommand(env.PATH) : commandPrefix()
      if (!bin) return null
      const r = await runs(bin, [...prefix, '--version'], env)
      const version = r.code === 0 ? versionIn(r.out) : ''
      return version ? cliNews(p.id, version, await o.latest?.(p.id), o.seen) : null
    })
  )
  return all.filter((n): n is CliNews => n !== null)
}

/**
 * Opens a terminal running one of the catalog's commands (a sign-in, an install or an update), for the person to finish.
 * Only commands from the catalog: nothing typed by anyone reaches the shell.
 */
export async function openInTerminal(id: ProviderId, what: 'signIn' | 'install' | 'update', freshPath?: FreshPath): Promise<{ ok: true } | { ok: false; error: string }> {
  const info = providerInfo(id)
  if (!info.ready) return { ok: false, error: `${info.product} is not supported yet.` }
  const command = info[what]
  const env = envWith(await freshPath?.())
  const title = `${{ signIn: 'Sign in to', install: 'Install', update: 'Update' }[what]} ${info.name}`
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/d', '/s', '/c', `start "${title}" cmd /k ${command}`], { env, detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref()
    } else if (process.platform === 'darwin') {
      spawn('osascript', ['-e', `tell application "Terminal" to do script "${command}"`, '-e', 'tell application "Terminal" to activate'], { env, detached: true, stdio: 'ignore' }).unref()
    } else {
      const shell = `${command}; exec $SHELL`
      const terminals: [string, string[]][] = [
        ['x-terminal-emulator', ['-e', 'sh', '-c', shell]],
        ['gnome-terminal', ['--', 'sh', '-c', shell]],
        ['konsole', ['-e', 'sh', '-c', shell]],
        ['xterm', ['-e', 'sh', '-c', shell]]
      ]
      const found = await (async () => {
        for (const t of terminals) if (await installed(t[0], env)) return t
        return null
      })()
      if (!found) return { ok: false, error: `No terminal found. Run this yourself: ${command}` }
      spawn(found[0], found[1], { env, detached: true, stdio: 'ignore' }).unref()
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: `Could not open a terminal (${(err as Error).message}). Run this yourself: ${command}` }
  }
}

export interface ModelChoice {
  id: string
  name: string
  description: string
  /** Reasoning efforts it takes, lowest first. */
  efforts: string[]
}

/**
 * The models Codex offers this account, as Codex itself keeps them ($CODEX_HOME/models_cache.json): the listed
 * ones, in Codex's own order (its default first). Empty when Codex has not fetched them yet.
 */
export function codexModels(home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')): ModelChoice[] {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8')) as { models?: Record<string, any>[] }
    return (raw.models ?? [])
      .filter((m) => m && typeof m.slug === 'string' && m.visibility === 'list')
      .sort((a, b) => (Number(a.priority) || 99) - (Number(b.priority) || 99))
      .map((m) => ({
        id: String(m.slug),
        name: String(m.display_name || m.slug),
        description: String(m.description ?? ''),
        efforts: Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels.map((l: { effort?: unknown }) => String(l?.effort ?? '')).filter(Boolean) : []
      }))
  } catch {
    return []
  }
}

/** The person's model settings, kept in a file of their own. */
export function loadModelSettings(file: string): ModelSettings {
  try {
    return parseModelSettings(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch {
    return parseModelSettings({})
  }
}

export function saveModelSettings(file: string, raw: unknown): ModelSettings {
  const s = parseModelSettings(raw)
  fs.writeFileSync(file, JSON.stringify(s, null, 2))
  return s
}
