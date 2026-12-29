// Taking turns: landings into one repository, and test runs on one computer. First come, first served.

export class Turns {
  private readonly busy = new Map<string, number>()
  private readonly line = new Map<string, (() => void)[]>()

  /** `size`: how many may hold a turn on the same thing at once. */
  constructor(private readonly size = 1) {}

  /** Waits for a turn on `key`, and gives back what ends it (safe to call twice). Null when `signal` stopped the wait. */
  async take(key: string, signal: AbortSignal): Promise<(() => void) | null> {
    if (signal.aborted) return null
    if ((this.busy.get(key) ?? 0) >= this.size) {
      const mine = await new Promise<boolean>((resolve) => {
        const waiting = this.line.get(key) ?? []
        const go = (): void => (signal.removeEventListener('abort', leave), resolve(true))
        const leave = (): void => {
          const at = waiting.indexOf(go)
          if (at >= 0) waiting.splice(at, 1)
          resolve(false)
        }
        signal.addEventListener('abort', leave, { once: true })
        waiting.push(go)
        this.line.set(key, waiting)
      })
      // Handed over by whoever held it: `busy` already counts this one.
      if (!mine) return null
    } else this.busy.set(key, (this.busy.get(key) ?? 0) + 1)
    let held = true
    return () => {
      if (!held) return
      held = false
      const next = this.line.get(key)?.shift()
      if (next) return next()
      const left = (this.busy.get(key) ?? 1) - 1
      if (left > 0) this.busy.set(key, left)
      else {
        this.busy.delete(key)
        this.line.delete(key)
      }
    }
  }
}
