// Orbit: an agent's session drawn as a star chart instead of a chat log.
//   - the core: the agent itself;
//   - the plan ring: its own todo list, one arc per task;
//   - the field: the codebase it touched, a wedge per top-level folder, a star per file
//     (deeper files further out), brighter the more it edited them;
//   - the trail: the order its attention moved through those files, ending in a comet head;
//   - the clock: every step it took, one tick each around the rim, red where it failed.
// Pure geometry from a MindView, so the picture is tested, not just looked at.
import type { MindStep, MindTodo } from './mind'

export const ORBIT_SIZE = 600
const C = ORBIT_SIZE / 2
const CORE_R = 34
export const PLAN_R = 54
const FIELD_MIN = 92
const FIELD_MAX = 232
export const CLOCK_R = 268

export type StepTone = 'thought' | 'say' | 'prompt' | 'read' | 'edit' | 'run' | 'search' | 'other' | 'failed'

export interface Star {
  path: string
  label: string
  group: string
  x: number
  y: number
  reads: number
  edits: number
  added: number
  removed: number
  failed: boolean
  /** The step index it was last touched at. */
  lastAt: number
  /** Every step that touched it, in order: what the inspector lists. */
  touches: number[]
  /** Its folder path inside the project ('' at the root). */
  dir: string
}

export interface Wedge {
  group: string
  start: number
  end: number
  /** Where its name is written. */
  lx: number
  ly: number
}

export interface Tick {
  index: number
  tone: StepTone
  /** The rim angle, for placing a tooltip. */
  angle: number
  x1: number
  y1: number
  x2: number
  y2: number
  title: string
}

export interface PlanArc {
  d: string
  status: MindTodo['status']
  title: string
}

export interface OrbitScene {
  stars: Star[]
  wedges: Wedge[]
  /** File positions in the order attention reached them (the last ones), for the trail. */
  trail: { x: number; y: number }[]
  /** Where attention is now: the last file it touched. */
  head: { x: number; y: number; path: string } | null
  ticks: Tick[]
  plan: PlanArc[]
  /** What the latest step was, for the core's mood. */
  now: StepTone | null
  center: number
  coreR: number
}

const FILE_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'NotebookRead'])
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])
const RUN_TOOLS = new Set(['Bash', 'PowerShell', 'Shell'])
const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'WebSearch', 'WebFetch'])

export function toneOf(s: MindStep): StepTone {
  if (s.kind === 'thought') return 'thought'
  if (s.kind === 'say') return 'say'
  if (s.kind === 'prompt' || s.kind === 'note') return 'prompt'
  if (s.ok === false) return 'failed'
  const t = s.tool ?? ''
  if (EDIT_TOOLS.has(t)) return 'edit'
  if (FILE_TOOLS.has(t)) return 'read'
  if (RUN_TOOLS.has(t)) return 'run'
  if (SEARCH_TOOLS.has(t)) return 'search'
  return 'other'
}

const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+/g, '/')

/** The longest folder every path shares, so the chart shows the project, not the disk. */
export function commonDir(paths: readonly string[]): string {
  if (!paths.length) return ''
  const split = paths.map((p) => norm(p).split('/').slice(0, -1))
  const first = split[0]
  let n = 0
  while (n < first.length && split.every((s) => s[n] === first[n])) n++
  return first.slice(0, n).join('/')
}

/** A stable 0..1 from a string: the same file always sits in the same place. */
function hash01(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return ((h >>> 0) % 10_000) / 10_000
}

const polar = (r: number, a: number): { x: number; y: number } => ({ x: C + r * Math.cos(a), y: C + r * Math.sin(a) })
const TOP = -Math.PI / 2

function arc(r: number, a0: number, a1: number): string {
  const p0 = polar(r, a0)
  const p1 = polar(r, a1)
  const large = a1 - a0 > Math.PI ? 1 : 0
  return `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`
}

/** The scene after the first `upto` steps (all of them by default), for live view and replay. */
export function orbitScene(steps: readonly MindStep[], todos: readonly MindTodo[], upto = steps.length): OrbitScene {
  const seen = steps.slice(0, Math.max(0, Math.min(upto, steps.length)))

  // --- the field: one star per file touched -------------------------------------
  const filePaths = seen.filter((s) => s.kind === 'tool' && FILE_TOOLS.has(s.tool ?? '') && s.target).map((s) => norm(s.target!))
  const root = commonDir([...new Set(filePaths)])
  const rel = (p: string): string => (root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p)
  const byPath = new Map<string, Star>()
  const order: string[] = []
  seen.forEach((s, i) => {
    if (s.kind !== 'tool' || !FILE_TOOLS.has(s.tool ?? '') || !s.target) return
    const path = norm(s.target)
    const r = rel(path)
    const parts = r.split('/')
    const star = byPath.get(path) ?? { path, label: parts[parts.length - 1], group: parts.length > 1 ? parts[0] : '.', dir: parts.slice(0, -1).join('/'), x: 0, y: 0, reads: 0, edits: 0, added: 0, removed: 0, failed: false, lastAt: i, touches: [] }
    star.touches.push(i)
    if (EDIT_TOOLS.has(s.tool ?? '')) {
      star.edits++
      star.added += s.diff?.added ?? 0
      star.removed += s.diff?.removed ?? 0
    } else star.reads++
    if (s.ok === false) star.failed = true
    else if (s.ok) star.failed = false
    star.lastAt = i
    byPath.set(path, star)
    order.push(path)
  })

  const groups = new Map<string, Star[]>()
  for (const st of byPath.values()) groups.set(st.group, [...(groups.get(st.group) ?? []), st])
  const names = [...groups.keys()].sort((a, b) => (a === '.' ? -1 : b === '.' ? 1 : a.localeCompare(b)))
  const total = byPath.size || 1
  const gap = names.length > 1 ? 0.06 : 0
  const usable = Math.PI * 2 - gap * names.length
  const wedges: Wedge[] = []
  let a = TOP + gap / 2
  for (const g of names) {
    const members = groups.get(g)!.sort((x, y) => x.path.localeCompare(y.path))
    // Every folder gets room to breathe, bigger ones more.
    const span = Math.max(usable * (members.length / total), names.length > 1 ? 0.35 : usable)
    const scaled = Math.min(span, usable)
    members.forEach((st, k) => {
      const depth = Math.max(0, rel(st.path).split('/').length - 1)
      const jitter = hash01(st.path)
      const ang = a + scaled * ((k + 0.5) / members.length) + (jitter - 0.5) * (scaled / members.length) * 0.5
      const r = Math.min(FIELD_MAX, FIELD_MIN + 34 * Math.min(depth, 3) + jitter * 40)
      const p = polar(r, ang)
      st.x = p.x
      st.y = p.y
    })
    const mid = polar(FIELD_MAX + 12, a + scaled / 2)
    wedges.push({ group: g, start: a, end: a + scaled, lx: mid.x, ly: mid.y })
    a += scaled + gap
  }

  // --- the trail: where attention went, most recent last ------------------------
  const recent = order.slice(-14)
  const trail = recent.map((p) => ({ x: byPath.get(p)!.x, y: byPath.get(p)!.y }))
  const last = recent[recent.length - 1]
  const head = last ? { x: byPath.get(last)!.x, y: byPath.get(last)!.y, path: last } : null

  // --- the clock: every step, clockwise from the top -----------------------------
  const n = Math.max(seen.length, 24)
  const ticks: Tick[] = seen.map((s, i) => {
    const ang = TOP + (Math.PI * 2 * i) / n
    const tone = toneOf(s)
    const len = tone === 'edit' || tone === 'failed' ? 14 : tone === 'thought' || tone === 'say' ? 6 : 9
    const p1 = polar(CLOCK_R - len, ang)
    const p2 = polar(CLOCK_R, ang)
    return { index: i, tone, angle: ang, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, title: s.kind === 'tool' ? s.text : `${s.kind}: ${s.text.slice(0, 80) || '(not recorded)'}` }
  })

  // --- the plan ring --------------------------------------------------------------
  const plan: PlanArc[] = todos.map((t, i) => {
    const slice = (Math.PI * 2) / todos.length
    const pad = todos.length > 1 ? Math.min(0.08, slice * 0.15) : 0
    const s0 = TOP + slice * i + pad
    const s1 = TOP + slice * (i + 1) - pad
    return { d: arc(PLAN_R, s0, todos.length === 1 ? s0 + Math.PI * 2 - 0.001 : s1), status: t.status, title: t.content }
  })

  const lastStep = seen[seen.length - 1]
  return { stars: [...byPath.values()], wedges, trail, head, ticks, plan, now: lastStep ? toneOf(lastStep) : null, center: C, coreR: CORE_R }
}

/** A smooth path through the trail points, bowing gently towards the core, like a comet's orbit. */
export function trailPath(points: readonly { x: number; y: number }[]): string {
  if (points.length < 2) return ''
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const mx = (a.x + b.x) / 2
    const my = (a.y + b.y) / 2
    const cx = mx + (C - mx) * 0.35
    const cy = my + (C - my) * 0.35
    d += ` Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`
  }
  return d
}

/** The groups a person can highlight, and which step tones each covers. */
export type Highlight = 'read' | 'edit' | 'run' | 'failed' | 'thought'
export const HIGHLIGHT_TONES: Record<Highlight, StepTone[]> = {
  read: ['read', 'search'],
  edit: ['edit'],
  run: ['run'],
  failed: ['failed'],
  thought: ['thought', 'say', 'prompt']
}

/** Whether a star belongs to a highlighted group. */
export function starIn(star: Star, h: Highlight): boolean {
  if (h === 'edit') return star.edits > 0
  if (h === 'read') return star.reads > 0 && star.edits === 0
  if (h === 'failed') return star.failed
  return false
}

/** The square region (in chart units) that frames some stars with room around them: what "zoom to" flies to. */
export function frame(points: readonly { x: number; y: number }[], pad = 60, min = 160): { x: number; y: number; w: number } {
  if (!points.length) return { x: 0, y: 0, w: ORBIT_SIZE }
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2
  const w = Math.min(ORBIT_SIZE * 1.2, Math.max(min, Math.max(...xs) - Math.min(...xs) + pad * 2, Math.max(...ys) - Math.min(...ys) + pad * 2))
  return { x: cx - w / 2, y: cy - w / 2, w }
}
