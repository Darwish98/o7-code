/**
 * The plan's order, worked out from what needs what and whose turn it is. Each step holds the tasks that can be built
 * at the same time: a task's step is one after the latest it needs or takes turns with. Inside a step, a task stands level with what it rests on (the
 * mean place of its needs in the step before), so the eye follows one thing along.
 *
 * Pure: which task in which step, in which order, and what builds each goal. flow.ts draws it.
 */

export interface StackTask {
  id: string
  needs?: string[] | null
  /** The tasks before it that change the same part of the app (turnsOf). */
  turns?: readonly string[]
  covers?: string[]
}

export interface StackGoal {
  id: string
  name: string
}

export interface Step {
  /** From 1, the one built first. */
  n: number
  /** Task ids, in order. */
  ids: string[]
}

export interface Stack {
  /** First to last. */
  steps: Step[]
  /** Goals no task builds yet. */
  unbuilt: string[]
  /** The tasks each task rests on directly (ids in the plan only). */
  under: Map<string, string[]>
  /** The tasks resting directly on each task. */
  over: Map<string, string[]>
  /** The tasks whose turn comes just before each task's. It does not need them. */
  turns: Map<string, string[]>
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
 * Lay the plan out as steps. `layer` is each task's depth from the plan's graph (0 = needs nothing), as
 * analyzeGraph works it out; a task missing from it goes in the first one.
 */
export function stackLayout(tasks: readonly StackTask[], layer: Record<string, number>, goals: readonly StackGoal[]): Stack {
  const known = new Set(tasks.map((t) => t.id))
  const under = new Map<string, string[]>()
  const over = new Map<string, string[]>()
  const turns = new Map<string, string[]>()
  for (const t of tasks) {
    turns.set(t.id, (t.turns ?? []).filter((n) => known.has(n) && n !== t.id))
    under.set(t.id, (t.needs ?? []).filter((n) => known.has(n) && n !== t.id))
    over.set(t.id, [])
  }
  for (const [id, needs] of under) for (const n of needs) over.get(n)!.push(id)

  const stepOf = (id: string): number => Math.max(0, layer[id] ?? 0)
  const top = tasks.reduce((m, t) => Math.max(m, stepOf(t.id)), -1)
  const rows: string[][] = Array.from({ length: top + 1 }, () => [])
  for (const t of tasks) rows[stepOf(t.id)].push(t.id)
  // A gap in the layers would be a step with nothing in it: drop it.
  const kept = rows.filter((r) => r.length)

  // Each task stands level with what it rests on: order by the mean place of its needs in the steps before.
  const place = new Map<string, number>()
  const order = (a: number, b: number): number => a - b
  kept.forEach((row, i) => {
    if (i > 0) {
      const at = (id: string): number => {
        const spots = [...(under.get(id) ?? []), ...(turns.get(id) ?? [])].map((n) => place.get(n)).filter((p): p is number => p !== undefined)
        return spots.length ? spots.reduce((s, p) => s + p, 0) / spots.length : Number.POSITIVE_INFINITY
      }
      const ids = tasks.map((t) => t.id)
      row.sort((a, b) => order(at(a), at(b)) || ids.indexOf(a) - ids.indexOf(b))
    }
    // Places are fractions of the step's height, so a short step and a tall one line up by their middles.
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
  const steps: Step[] = kept.map((ids, i) => ({ n: i + 1, ids }))
  const unbuilt = goals.map((g) => g.id).filter((id) => !builds.get(id)!.length)
  return { steps, unbuilt, under, over, turns, builds, color }
}
