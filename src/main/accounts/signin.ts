// Signing in to Claude, without a terminal. Agent Ship runs Claude Code's own `claude auth login`: it opens
// Claude's sign-in page in the person's browser, and Claude Code keeps the sign-in where it always does.
// Agent Ship never sees a password or a token; it only watches the command finish and asks Claude Code whether
// the person is signed in (`claude auth status`, of which it reads one yes or no).
import { spawn, type ChildProcess } from 'node:child_process'
import { commandPrefix, killTree } from '../engine/adapter'

export type SignedIn = 'in' | 'out' | 'unknown'

/** `claude auth status --json`: whether the person is signed in. Nothing else of it is read or kept. */
export function parseAuthStatus(out: string): SignedIn {
  try {
    const at = out.indexOf('{')
    const j = JSON.parse(out.slice(at, out.lastIndexOf('}') + 1)) as { loggedIn?: unknown }
    return j.loggedIn === true ? 'in' : j.loggedIn === false ? 'out' : 'unknown'
  } catch {
    return 'unknown'
  }
}

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g
export const plainText = (s: string): string => s.replace(ANSI, '')

/** Only Anthropic's own sign-in pages are ever offered to open. */
const SIGNIN_URL = /https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\/[^\s"'<>)]*/i

/** The sign-in page the command printed, if any. */
export function signInUrl(text: string): string | null {
  return SIGNIN_URL.exec(plainText(text))?.[0] ?? null
}

/** The command asks for the code the page shows (the browser could not hand it back by itself). */
export const asksForCode = (text: string): boolean => /paste (the )?(code|token)|enter (the )?(code|authori[sz]ation code)|code here/i.test(plainText(text))

/** What a person may paste: a sign-in code, nothing that could be read as more input. */
export const codeOk = (code: string): boolean => /^[A-Za-z0-9#_\-.~]{4,512}$/.test(code.trim())

/** Asks Claude Code whether the person is signed in. */
export function claudeAuthStatus(env: NodeJS.ProcessEnv = process.env, cwd?: string): Promise<SignedIn> {
  const [bin, ...prefix] = commandPrefix()
  if (!bin) return Promise.resolve('unknown')
  return new Promise((resolve) => {
    let out = ''
    let child: ChildProcess
    try {
      child = spawn(bin, [...prefix, 'auth', 'status', '--json'], { env, cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      return resolve('unknown')
    }
    const timer = setTimeout(() => {
      killTree(child.pid)
      resolve('unknown')
    }, 20_000)
    child.stdout?.on('data', (d: Buffer) => (out += d.toString()))
    child.on('error', () => {
      clearTimeout(timer)
      resolve('unknown')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(parseAuthStatus(out))
    })
  })
}

export interface LoginState {
  phase: 'idle' | 'waiting' | 'done' | 'failed'
  /** Claude's sign-in page, to open again if the browser did not. */
  url: string | null
  /** The page gives a code to paste back. */
  wantsCode: boolean
  error: string
}

export const LOGIN_IDLE: LoginState = { phase: 'idle', url: null, wantsCode: false, error: '' }

/** One sign-in at a time: `claude auth login`, watched until it ends. */
export class ClaudeLogin {
  private child: ChildProcess | null = null
  private state: LoginState = LOGIN_IDLE
  constructor(
    private readonly onChange: (s: LoginState) => void,
    private readonly env: () => NodeJS.ProcessEnv = () => process.env,
    private readonly cwd?: () => string
  ) {}

  get current(): LoginState {
    return this.state
  }

  private set(p: Partial<LoginState>): void {
    this.state = { ...this.state, ...p }
    this.onChange(this.state)
  }

  start(): LoginState {
    if (this.child) return this.state
    const [bin, ...prefix] = commandPrefix()
    if (!bin) {
      this.set({ ...LOGIN_IDLE, phase: 'failed', error: 'Claude Code is not installed.' })
      return this.state
    }
    this.set({ ...LOGIN_IDLE, phase: 'waiting' })
    let seen = ''
    let child: ChildProcess
    try {
      child = spawn(bin, [...prefix, 'auth', 'login'], { env: this.env(), cwd: this.cwd?.(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      this.set({ phase: 'failed', error: (e as Error).message })
      return this.state
    }
    this.child = child
    const read = (d: Buffer): void => {
      seen = (seen + d.toString()).slice(-8000)
      const url = this.state.url ?? signInUrl(seen)
      const wantsCode = this.state.wantsCode || asksForCode(seen)
      if (url !== this.state.url || wantsCode !== this.state.wantsCode) this.set({ url, wantsCode })
    }
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    child.on('error', (e) => {
      this.child = null
      this.set({ phase: 'failed', error: e.message })
    })
    child.on('close', async (code) => {
      if (this.child !== child) return
      this.child = null
      if (this.state.phase !== 'waiting') return
      // The command's own word is checked against Claude Code's: signed in or not.
      const now = await claudeAuthStatus(this.env(), this.cwd?.())
      if (now === 'in' || (code === 0 && now === 'unknown')) this.set({ phase: 'done', error: '' })
      else {
        const last = plainText(seen).trim().split(/\r?\n/).filter(Boolean).pop() ?? ''
        this.set({ phase: 'failed', error: last.slice(0, 240) || `Signing in did not finish (exit ${code ?? '?'}).` })
      }
    })
    return this.state
  }

  /** Hands the code from the sign-in page to Claude Code. */
  sendCode(code: string): boolean {
    if (!this.child?.stdin || !codeOk(code)) return false
    this.child.stdin.write(`${code.trim()}\n`)
    return true
  }

  cancel(): void {
    const c = this.child
    this.child = null
    if (c) killTree(c.pid)
    this.set(LOGIN_IDLE)
  }
}
