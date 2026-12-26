/**
 * The plan as a building, read from the bottom up. Each floor holds the tasks that can be built at the same time,
 * and rests on the floors under it: a task's floor is one above the highest task it needs. A goal is reached on
 * the floor where the last task that builds it is, so its flag stands there.
 *
 * Inside a floor, a task stands above what it rests on (the mean place of its needs one floor down), so a
 * building reads in columns and the eye follows one thing up. No lines are drawn: pointing at a task lights what
 * it rests on and what builds on it, and pointing at a goal lights its tasks.
 *
 * Pure layout: which task on which floor, in which order, and which goal is reached where.
 */

export interface StackTask {
  id: string
  needs?: string[] | null
  covers?: string[]
}

export interface StackGoal {
  id: string
  name: string
}

export interface Floor {
  /** From 1, at the bottom. */
  n: number
  /** Task ids, left to right. */
  ids: string[]
  /** Goals reached once this floor is built: no task above it builds them. */
  goals: string[]
}

export interface Stack {
  /** Bottom first. */
  floors: Floor[]
  /** Goals no task builds yet. */
  unbuilt: string[]
  /** The tasks each task rests on directly (ids in the plan only). */
  under: Map<string, string[]>
  /** The tasks resting directly on each task. */
  over: Map<string, string[]>
  /** The tasks that build each goal. */
  builds: Map<string, string[]>
  /** Each goal's place in the palette, in the order the goals were given. */
  color: Map<string, number>
}

/** Every task resting on `id`, near or far: what a change to it may reach. */
export function above(stack: Stack, id: string): Set<string> {
  const out = new Set<string>()
  const walk = (x: string): void => {
    for (const y of stack.over.get(x) ?? [])
      if (!out.has(y)) {
        out.add(y)
        walk(y)
      }
  }
  walk(id)
  return out
}

/** Every task `id` rests on, near or far. */
export function below(stack: Stack, id: string): Set<string> {
  const out = new Set<string>()
  const walk = (x: string): void => {
    for (const y of stack.under.get(x) ?? [])
      if (!out.has(y)) {
        out.add(y)
        walk(y)
      }
  }
  walk(id)
  return out
}

/**
 * Lay the plan out as floors. `layer` is each task's depth from the plan's graph (0 = needs nothing), as
 * analyzeGraph works it out; a task missing from it goes on the ground floor.
 */
export function stackLayout(tasks: readonly StackTask[], layer: Record<string, number>, goals: readonly StackGoal[]): Stack {
  const known = new Set(tasks.map((t) => t.id))
  const under = new Map<string, string[]>()
  const over = new Map<string, string[]>()
  for (const t of tasks) {
    under.set(t.id, (t.needs ?? []).filter((n) => known.has(n) && n !== t.id))
    over.set(t.id, [])
  }
  for (const [id, needs] of under) for (const n of needs) over.get(n)!.push(id)

  const floorOf = (id: string): number => Math.max(0, layer[id] ?? 0)
  const top = tasks.reduce((m, t) => Math.max(m, floorOf(t.id)), -1)
  const rows: string[][] = Array.from({ length: top + 1 }, () => [])
  for (const t of tasks) rows[floorOf(t.id)].push(t.id)
  // Empty floors (a gap in the layers) would be a floor with nothing on it: drop them.
  const kept = rows.filter((r) => r.length)

  // Each task stands above what it rests on: order by the mean place of its needs in the floors below.
  const place = new Map<string, number>()
  const order = (a: number, b: number): number => a - b
  kept.forEach((row, i) => {
    if (i > 0) {
      const at = (id: string): number => {
        const spots = (under.get(id) ?? []).map((n) => place.get(n)).filter((p): p is number => p !== undefined)
        return spots.length ? spots.reduce((s, p) => s + p, 0) / spots.length : Number.POSITIVE_INFINITY
      }
      const ids = tasks.map((t) => t.id)
      row.sort((a, b) => order(at(a), at(b)) || ids.indexOf(a) - ids.indexOf(b))
    }
    // Places are fractions of the floor's width, so a narrow floor and a wide one line up by their middles.
    row.forEach((id, j) => place.set(id, (j + 0.5) / row.length))
  })

  const builds = new Map<string, string[]>()
  const color = new Map<string, number>()
  goals.forEach((g, i) => {
    color.set(g.id, i)
    builds.set(
      g.id,
      tasks.filter((t) => t.covers?.includes(g.id)).map((t) => t.id)
    )
  })
  const floorIndex = new Map<string, number>()
  kept.forEach((row, i) => row.forEach((id) => floorIndex.set(id, i)))
  const floors: Floor[] = kept.map((ids, i) => ({ n: i + 1, ids, goals: [] }))
  const unbuilt: string[] = []
  for (const g of goals) {
    const ids = builds.get(g.id) ?? []
    if (!ids.length) {
      unbuilt.push(g.id)
      continue
    }
    floors[Math.max(...ids.map((id) => floorIndex.get(id) ?? 0))].goals.push(g.id)
  }
  return { floors, unbuilt, under, over, builds, color }
}
