// What is left of the Codex plan, asked of Codex itself: its local app-server answers `account/rateLimits/read`
// from the account's own record. Nothing is sent to a model and no usage is spent. Used when Codex's logs carry
// no limit report (they often do not: a free plan, or no Codex step in the last two weeks).
import { spawn } from 'node:child_process'
import { codexUsageFromServer, type CodexUsage } from '../../shared/models/usageLimit'
import { codexCommand } from '../engine/codex'

/** Asks once, and gives up after `timeoutMs`. Null when Codex is missing, signed out, or does not answer. */
export function readCodexLimits(pathValue: string | undefined, timeoutMs = 10_000): Promise<CodexUsage | null> {
  const [bin, ...prefix] = codexCommand(pathValue)
  if (!bin) return Promise.resolve(null)
  return new Promise((resolve) => {
    let done = false
    let out = ''
    const env = { ...process.env, ...(pathValue ? { PATH: pathValue, Path: pathValue } : {}) }
    const child = spawn(bin, [...prefix, 'app-server'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const finish = (u: CodexUsage | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        child.kill()
      } catch {
        // Already gone.
      }
      resolve(u)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    const send = (o: object): void => {
      try {
        child.stdin.write(`${JSON.stringify(o)}\n`)
      } catch {
        finish(null)
      }
    }
    child.on('error', () => finish(null))
    child.on('exit', () => finish(null))
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8')
      let nl: number
      while ((nl = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, nl).trim()
        out = out.slice(nl + 1)
        if (!line) continue
        try {
          const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown }
          if (msg.id === 1) {
            send({ jsonrpc: '2.0', method: 'initialized' })
            send({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read' })
          } else if (msg.id === 2) finish(msg.error ? null : codexUsageFromServer(msg.result, Date.now()))
        } catch {
          // Not a message: ignored.
        }
      }
    })
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-ship', version: '1' } } })
  })
}
