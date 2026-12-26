// Claude's usage limit, read from what the CLI says when it stops: "You've hit your session limit
// · resets 12:20pm (Europe/Stockholm)". Agent Ship waits until then and carries on by itself.

/** The account is out of Claude until `until` (epoch ms). `message` is what the CLI said. */
export interface UsageWait {
  until: number
  message: string
  /** When the wait began, so a progress ring can show how much of it is left. */
  since: number
}

/** Waited after the reset time, so the first call afterwards is not refused at the boundary. */
export const RESET_MARGIN_MS = 60_000
/** When a limit message names no time it can be read from, look again after this long. */
export const UNKNOWN_RESET_MS = 20 * 60_000

const LIMIT = /hit your (?:[\w-]+ )*limit|usage limit reached|out of (?:extra )?usage/i
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Minutes the zone is ahead of UTC at that instant. */
function offsetMinutes(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(at))
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value)
  return (Date.UTC(n('year'), n('month') - 1, n('day'), n('hour') % 24, n('minute'), n('second')) - Math.floor(at / 1000) * 1000) / 60_000
}

/** That wall-clock time in that zone, as an instant. */
function zoned(y: number, m: number, d: number, h: number, min: number, timeZone: string | undefined): number {
  if (!timeZone) return new Date(y, m, d, h, min).getTime()
  const guess = Date.UTC(y, m, d, h, min)
  // Twice, so a guess on the far side of a clock change settles on the right offset.
  const first = guess - offsetMinutes(guess, timeZone) * 60_000
  return guess - offsetMinutes(first, timeZone) * 60_000
}

/** Today's date in that zone. */
function today(now: number, timeZone: string | undefined): { y: number; m: number; d: number } {
  if (!timeZone) {
    const t = new Date(now)
    return { y: t.getFullYear(), m: t.getMonth(), d: t.getDate() }
  }
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date(now))
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value)
  return { y: n('year'), m: n('month') - 1, d: n('day') }
}

const validZone = (z: string | undefined): string | undefined => {
  if (!z) return undefined
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z })
    return z
  } catch {
    return undefined
  }
}

/**
 * When a limit message says the limit resets, as an instant; null when the text is not a usage
 * limit at all. A limit whose time cannot be read still waits, for UNKNOWN_RESET_MS, then tries.
 */
export function usageLimitReset(text: string, now = Date.now()): number | null {
  if (!text || !LIMIT.test(text)) return null
  // An older form: "Claude AI usage limit reached|1730000000" (seconds).
  const epoch = /limit reached\|(\d{10,13})/i.exec(text)
  if (epoch) {
    const n = Number(epoch[1])
    return (n < 1e12 ? n * 1000 : n) + RESET_MARGIN_MS
  }
  const at = /resets\s+(?:at\s+)?(?:(?:on\s+)?([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?:\s*\(([^)]+)\))?/i.exec(text)
  if (!at) return now + UNKNOWN_RESET_MS
  const zone = validZone(at[6]?.trim())
  let hour = Number(at[3]) % 12
  if (at[5].toLowerCase() === 'p') hour += 12
  const minute = Number(at[4] ?? 0)
  const base = today(now, zone)
  const month = at[1] ? MONTHS.indexOf(at[1].toLowerCase()) : -1
  if (month >= 0) {
    let year = base.y
    // "Jan 2" read in late December is next year.
    if (month < base.m - 6) year++
    return zoned(year, month, Number(at[2]), hour, minute, zone) + RESET_MARGIN_MS
  }
  // A time alone is the next time the clock shows it: today, or tomorrow once it has passed.
  let t = zoned(base.y, base.m, base.d, hour, minute, zone)
  if (t <= now) t = zoned(base.y, base.m, base.d + 1, hour, minute, zone)
  return t + RESET_MARGIN_MS
}

/** One of the subscription's usage windows, as the CLI reports it. */
export interface UsageWindow {
  /** How much of it is used, 0 to 1. */
  used: number
  /** When it starts over (epoch ms). */
  resetsAt: number
  /** "allowed", or "rejected" once it is used up. */
  status: string
}

/** The person's live Claude plan usage: the 5-hour session window and the weekly one. */
export interface PlanUsage {
  fiveHour?: UsageWindow
  sevenDay?: UsageWindow
  /** When this was read (epoch ms). */
  at: number
}

const asWindow = (w: unknown): UsageWindow | undefined => {
  const x = w as { utilization?: unknown; resetsAt?: unknown; status?: unknown } | null
  if (!x || typeof x.utilization !== 'number' || typeof x.resetsAt !== 'number') return undefined
  return { used: Math.min(1, Math.max(0, x.utilization)), resetsAt: x.resetsAt * 1000, status: typeof x.status === 'string' ? x.status : 'allowed' }
}

/** Reads a `rate_limit_event` line of the CLI's stream. Null when it carries no window. */
export function usageFromEvent(event: unknown, now = Date.now()): PlanUsage | null {
  const info = (event as { rate_limit_info?: { unifiedWindows?: Record<string, unknown> } } | null)?.rate_limit_info
  const windows = info?.unifiedWindows
  if (!windows) return null
  const fiveHour = asWindow(windows.five_hour)
  const sevenDay = asWindow(windows.seven_day)
  return fiveHour || sevenDay ? { fiveHour, sevenDay, at: now } : null
}

/** A window whose reset has passed has started over: nothing of it is used yet. */
export function freshWindow(w: UsageWindow | undefined, now = Date.now()): UsageWindow | undefined {
  return w && w.resetsAt <= now ? { ...w, used: 0, status: 'allowed' } : w
}

/** When a used-up window resets, if one is used up (with the safety margin). */
export function blockedUntil(u: PlanUsage | undefined): number | null {
  const out = [u?.fiveHour, u?.sevenDay].filter((w): w is UsageWindow => Boolean(w && w.status === 'rejected')).map((w) => w.resetsAt)
  return out.length ? Math.max(...out) + RESET_MARGIN_MS : null
}

/** One of Codex's limit windows, named by its length: "5h", "Week", "Month". */
export interface CodexWindow extends UsageWindow {
  label: string
  /** The window's length, in minutes. */
  minutes: number
}

/** What is left of the Codex plan, as Codex itself writes it into its session logs. */
export interface CodexUsage {
  windows: CodexWindow[]
  /** "free", "plus", "pro": the ChatGPT plan, when Codex says. */
  plan?: string
  /** When Codex wrote it (epoch ms). */
  at: number
  /** While Agent Ship waits for a used-up window to reset (epoch ms). */
  waitingUntil?: number
}

/** A window's short name, from its length. */
export function windowLabel(minutes: number): string {
  if (minutes >= 40_000 && minutes <= 46_000) return 'Month'
  if (minutes >= 10_000 && minutes <= 10_200) return 'Week'
  if (minutes === 1440) return 'Day'
  if (minutes % 1440 === 0) return `${minutes / 1440}d`
  if (minutes % 60 === 0) return `${minutes / 60}h`
  return `${minutes}m`
}

/**
 * Codex's own report (`rate_limits` on its token_count entries): a primary window and, on paid plans, a
 * secondary one, each with how much is used, its length and when it resets. Null when it names no window.
 */
export function codexUsageFrom(rateLimits: unknown, at: number): CodexUsage | null {
  const r = rateLimits as { primary?: unknown; secondary?: unknown; plan_type?: unknown; rate_limit_reached_type?: unknown } | null
  if (!r || typeof r !== 'object') return null
  const reached = typeof r.rate_limit_reached_type === 'string' && r.rate_limit_reached_type !== ''
  const windows: CodexWindow[] = []
  for (const w of [r.primary, r.secondary]) {
    const x = w as { used_percent?: unknown; window_minutes?: unknown; resets_at?: unknown } | null
    if (!x || typeof x.used_percent !== 'number' || typeof x.resets_at !== 'number') continue
    const used = Math.min(1, Math.max(0, x.used_percent / 100))
    const minutes = typeof x.window_minutes === 'number' ? x.window_minutes : 0
    windows.push({ used, resetsAt: x.resets_at * 1000, status: used >= 1 || (reached && used >= 0.99) ? 'rejected' : 'allowed', label: windowLabel(minutes), minutes })
  }
  // Shortest window first, the way Claude's 5h comes before its week.
  windows.sort((a, b) => a.minutes - b.minutes)
  return windows.length ? { windows, at, ...(typeof r.plan_type === 'string' ? { plan: r.plan_type } : {}) } : null
}

/**
 * The same, from Codex's app-server (`account/rateLimits/read`), which names the fields in camelCase and
 * puts them under `rateLimits`.
 */
export function codexUsageFromServer(result: unknown, at: number): CodexUsage | null {
  const r = (result as { rateLimits?: unknown } | null)?.rateLimits as
    | { primary?: unknown; secondary?: unknown; planType?: unknown; rateLimitReachedType?: unknown }
    | null
    | undefined
  if (!r || typeof r !== 'object') return null
  const win = (w: unknown): unknown => {
    const x = w as { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown } | null
    return x && typeof x === 'object' ? { used_percent: x.usedPercent, window_minutes: x.windowDurationMins, resets_at: x.resetsAt } : null
  }
  return codexUsageFrom({ primary: win(r.primary), secondary: win(r.secondary), plan_type: r.planType, rate_limit_reached_type: r.rateLimitReachedType ?? undefined }, at)
}

/** When Codex can work again, if a window is used up (with the safety margin). */
export function codexBlockedUntil(u: CodexUsage | null | undefined, now = Date.now()): number | null {
  const out = (u?.windows ?? []).filter((w) => w.status === 'rejected' && w.resetsAt > now).map((w) => w.resetsAt)
  return out.length ? Math.max(...out) + RESET_MARGIN_MS : null
}
