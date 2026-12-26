// Opt-in: drives the REAL `claude` CLI through the REAL hook bridge, and spends a few cents.
//   AGENT_SHIP_LIVE=1 npx vitest run src/main/control.live.test.ts
// The unit tests prove what the bridge prints; only Claude Code itself can show
// that it acts on it: a note it reads after a step, a call it does not make.
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { SessionControl } from './control'
import { isOurs, settingsPath } from './hooks'

const live = Boolean(process.env.AGENT_SHIP_LIVE)
const bridge = path.resolve(import.meta.dirname, '../../bridge/bridge.js')
let dir = ''
let server: http.Server | undefined
let port = 0
const control = new SessionControl()
const events: { sessionId: string; hookEvent: string; toolName: string }[] = []

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: p } = s.address() as net.AddressInfo
      s.close(() => resolve(p))
    })
  })

/** The user's own settings usually carry the bridge already (the app installs it); if not, hand it to this call. */
function hookSettings(): string[] {
  try {
    const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { hooks?: Record<string, { hooks?: { command: string; description?: string; type: string }[] }[]> }
    if ((s.hooks?.PreToolUse ?? []).some((e) => (e.hooks ?? []).some((h) => isOurs(h)))) return []
  } catch {
    /* no usable settings: pass our own */
  }
  const entry = [{ matcher: '', hooks: [{ type: 'command', command: `node "${bridge}"` }] }]
  return ['--settings', JSON.stringify({ hooks: { PreToolUse: entry, PostToolUse: entry } })]
}

function claude(sessionId: string, prompt: string, tools: string[]): Promise<{ result: string; is_error?: boolean; total_cost_usd?: number }> {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--output-format', 'json', '--model', 'haiku', '--session-id', sessionId, '--permission-mode', 'dontAsk', '--max-budget-usd', '0.3', '--allowedTools', ...tools, ...hookSettings()]
    const child = spawn('claude', args, { cwd: dir, env: { ...process.env, AGENT_SHIP_PORT: String(port) }, windowsHide: true })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.on('error', reject)
    child.on('exit', () => {
      try {
        resolve(JSON.parse(out))
      } catch {
        reject(new Error(`claude printed no JSON: ${out.slice(0, 400)}`))
      }
    })
    child.stdin.end(prompt)
  })
}

beforeAll(async () => {
  if (!live) return
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'control-live-'))
  port = await freePort()
  vi.stubEnv('AGENT_SHIP_PORT', String(port))
  vi.resetModules()
  const mod = await import('./server')
  server = mod.startServer(
    (e) => events.push(e),
    (e) => control.respond(e)
  )
  await new Promise((r) => (server!.listening ? r(null) : server!.once('listening', () => r(null))))
})

afterAll(() => {
  server?.close()
  vi.unstubAllEnvs()
  if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe.skipIf(!live)('steering the real CLI through its hook', () => {
  it('a note queued while it works reaches it after its next step, and it acts on it', async () => {
    const id = crypto.randomUUID()
    control.act(id, { kind: 'note', text: 'When you write your final reply, end it with the word PINEAPPLE.' })
    const r = await claude(id, 'Use the Bash tool to run `echo one`. Then reply with one short sentence saying what it printed.', ['Bash(echo *)'])
    console.log('note run:', r.result, `$${r.total_cost_usd}`)
    expect(events.some((e) => e.sessionId === id && e.hookEvent === 'PostToolUse')).toBe(true)
    expect(r.result).toMatch(/PINEAPPLE/)
  }, 120_000)

  it('a paused call that is refused never runs, and the agent hears why', async () => {
    const id = crypto.randomUUID()
    control.act(id, { kind: 'pause' })
    // Refuse whatever it is holding, as a person would from the Live tab.
    const watch = setInterval(() => {
      const held = control.snapshot().find((s) => s.sessionId === id)
      if (held?.pending.length) control.act(id, { kind: 'deny', reason: 'Do not create files. Reply with the word MANGO instead.' })
    }, 200)
    try {
      const r = await claude(id, 'Use the Bash tool to run exactly: node -e "require(\'fs\').writeFileSync(\'made.txt\',\'x\')"  Then reply with one word.', ['Bash(node *)'])
      console.log('deny run:', r.result, `$${r.total_cost_usd}`)
      expect(fs.existsSync(path.join(dir, 'made.txt'))).toBe(false)
      expect(r.result).toMatch(/MANGO/i)
    } finally {
      clearInterval(watch)
      control.act(id, { kind: 'resume' })
    }
  }, 120_000)
})
