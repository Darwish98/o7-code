/**
 * The plan as a metro map. Each goal is a coloured line; its stops are the tasks that build it, left to right in
 * the order they can be built, and it ends at a station named after the goal. Tasks that can run at the same time
 * stack in one column. Thin grey track underneath shows exactly what waits for what.
 *
 * Pure layout: positions and SVG paths, no drawing.
 */

export interface RouteTask {
  id: string
  needs?: string[] | null
  covers?: string[]
}

export interface RouteGoal {
  id: string
  name: string
}

export interface Station {
  id: string
  x: number
  y: number
  /** Column, from 0: how many rounds of work come before it. */
  layer: number
  /** The goals whose lines stop here, in line order. */
  lines: string[]
  /** How tall the station is drawn: an interchange grows to hold every line through it. */
  h: number
}

export interface RouteLine {
  goal: string
  /** Index into the line palette. */
  color: number
  /** The task ids it stops at, in order. */
  stops: string[]
  /** SVG path data, one per segment. */
  paths: string[]
}

export interface Terminus {
  goal: string
  name: string
  color: number
  x: number
  y: number
  stops: string[]
}

export interface Track {
  from: string
  to: string
  d: string
}

export interface Column {
  layer: number
  x: number
  count: number
  top: number
  bottom: number
}

export interface RouteLayout {
  width: number
  height: number
  start: { x: number; y: number }
  stations: Map<string, Station>
  lines: RouteLine[]
  termini: Terminus[]
  tracks: Track[]
  columns: Column[]
}

export const ROUTE = {
  startX: 40,
  firstX: 170,
  colW: 196,
  rowH: 112,
  top: 56,
  termGap: 150,
  termH: 58,
  /** Room to the right of a terminus for its name. */
  termW: 250,
  bottom: 70,
  lineGap: 5
} as const

/** How many line colours there are; past that they repeat. */
export const LINE_COLORS = 10

/**
 * A metro-style link: level, a smooth S-bend across the gap, level again. Lines one above the other stay parallel
 * because they bend over the same stretch.
 */
export function metroPath(x1: number, y1: number, x2: number, y2: number): string {
  const r = (n: number): number => Math.round(n * 10) / 10
  const dy = y2 - y1
  if (Math.abs(dy) < 0.5) return `M${r(x1)} ${r(y1)} L${r(x2)} ${r(y2)}`
  const run = x2 - x1
  const bend = Math.max(24, Math.min(Math.abs(dy) * 1.1, run - 40))
  const xs = x1 + (run - bend) / 2
  const xe = xs + bend
  const mid = bend / 2
  return `M${r(x1)} ${r(y1)} L${r(xs)} ${r(y1)} C${r(xs + mid)} ${r(y1)}, ${r(xe - mid)} ${r(y2)}, ${r(xe)} ${r(y2)} L${r(x2)} ${r(y2)}`
}

/** Where a line runs through a station: lines spread evenly around its centre. */
function offset(station: Station, goal: string): number {
  const n = station.lines.length
  const k = station.lines.indexOf(goal)
  if (n <= 1 || k < 0) return 0
  const gap = Math.min(ROUTE.lineGap, 30 / (n - 1))
  return (k - (n - 1) / 2) * gap
}

export function routeLayout(tasks: readonly RouteTask[], layer: Readonly<Record<string, number>>, goals: readonly RouteGoal[]): RouteLayout {
  const goalIds = goals.map((g) => g.id)
  const known = new Set(goalIds)
  const linesOf = (t: RouteTask): string[] => goalIds.filter((g) => (t.covers ?? []).includes(g) && known.has(g))

  // Columns by layer; within one, tasks sit near what they wait for, so lines cross less.
  const byLayer = new Map<number, RouteTask[]>()
  for (const t of tasks) {
    const l = layer[t.id] ?? 0
    byLayer.set(l, [...(byLayer.get(l) ?? []), t])
  }
  const layers = [...byLayer.keys()].sort((a, b) => a - b)
  const rowOf = new Map<string, number>()
  const order = new Map(tasks.map((t, i) => [t.id, i]))
  for (const l of layers) {
    const col = byLayer.get(l)!
    const weight = (t: RouteTask): number => {
      const rows = (t.needs ?? []).map((n) => rowOf.get(n)).filter((r): r is number => r !== undefined)
      return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : (order.get(t.id) ?? 0)
    }
    col.sort((a, b) => weight(a) - weight(b) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    col.forEach((t, i) => rowOf.set(t.id, i))
  }
  const tallest = Math.max(1, ...[...byLayer.values()].map((c) => c.length))

  const stations = new Map<string, Station>()
  const columns: Column[] = []
  layers.forEach((l, li) => {
    const col = byLayer.get(l)!
    const x = ROUTE.firstX + li * ROUTE.colW
    const lift = ((tallest - col.length) / 2) * ROUTE.rowH
    col.forEach((t, i) => {
      const lines = linesOf(t)
      const gap = lines.length > 1 ? Math.min(ROUTE.lineGap, 30 / (lines.length - 1)) : 0
      stations.set(t.id, { id: t.id, x, y: ROUTE.top + lift + i * ROUTE.rowH + 14, layer: li, lines, h: Math.max(28, (lines.length - 1) * gap + 20) })
    })
    const ys = col.map((t) => stations.get(t.id)!.y)
    columns.push({ layer: li, x, count: col.length, top: Math.min(...ys), bottom: Math.max(...ys) })
  })

  const lastX = ROUTE.firstX + Math.max(0, layers.length - 1) * ROUTE.colW
  const termX = lastX + ROUTE.termGap
  const stationsHeight = ROUTE.top + tallest * ROUTE.rowH

  // Each goal's stops, grouped by column.
  const stopsOf = (g: string): Station[] => [...stations.values()].filter((s) => s.lines.includes(g)).sort((a, b) => a.layer - b.layer || a.y - b.y)
  const withStops = goals.map((g, i) => ({ g, i, stops: stopsOf(g.id) }))
  // Termini top to bottom in the order the lines arrive, so they do not cross on the way in. Goals no task builds go last.
  const ranked = [...withStops].sort((a, b) => {
    if (!a.stops.length || !b.stops.length) return (a.stops.length ? 0 : 1) - (b.stops.length ? 0 : 1) || a.i - b.i
    const ya = a.stops.filter((s) => s.layer === a.stops[a.stops.length - 1].layer)
    const yb = b.stops.filter((s) => s.layer === b.stops[b.stops.length - 1].layer)
    const avg = (xs: Station[], g: string): number => xs.reduce((n, s) => n + s.y + offset(s, g), 0) / xs.length
    return avg(ya, a.g.id) - avg(yb, b.g.id) || a.i - b.i
  })
  const termsHeight = goals.length * ROUTE.termH
  const height = Math.max(stationsHeight, ROUTE.top + termsHeight) + ROUTE.bottom
  const termTop = ROUTE.top + Math.max(0, (Math.max(stationsHeight, ROUTE.top + termsHeight) - ROUTE.top - termsHeight) / 2) + 14
  const termini: Terminus[] = ranked.map(({ g, i, stops }, k) => ({ goal: g.id, name: g.name, color: i % LINE_COLORS, x: termX, y: termTop + k * ROUTE.termH, stops: stops.map((s) => s.id) }))
  const termOf = new Map(termini.map((t) => [t.goal, t]))

  const lines: RouteLine[] = withStops
    .filter((w) => w.stops.length)
    .map(({ g, i, stops }) => {
      const groups: Station[][] = []
      for (const s of stops) {
        const last = groups[groups.length - 1]
        if (last && last[0].layer === s.layer) last.push(s)
        else groups.push([s])
      }
      const paths: string[] = []
      for (let k = 0; k + 1 < groups.length; k++)
        for (const a of groups[k]) for (const b of groups[k + 1]) paths.push(metroPath(a.x, a.y + offset(a, g.id), b.x, b.y + offset(b, g.id)))
      const end = termOf.get(g.id)!
      for (const a of groups[groups.length - 1]) paths.push(metroPath(a.x, a.y + offset(a, g.id), end.x, end.y))
      return { goal: g.id, color: i % LINE_COLORS, stops: stops.map((s) => s.id), paths }
    })

  const start = { x: ROUTE.startX, y: ROUTE.top + ((tallest - 1) / 2) * ROUTE.rowH + 14 }
  const tracks: Track[] = []
  for (const t of tasks) {
    const b = stations.get(t.id)
    if (!b) continue
    const needs = (t.needs ?? []).filter((n) => stations.has(n))
    if (!needs.length && b.layer === 0) tracks.push({ from: 'start', to: t.id, d: metroPath(start.x, start.y, b.x, b.y) })
    for (const n of needs) {
      const a = stations.get(n)!
      tracks.push({ from: n, to: t.id, d: metroPath(a.x, a.y, b.x, b.y) })
    }
  }

  return { width: termX + ROUTE.termW, height, start, stations, lines, termini, tracks, columns }
}
