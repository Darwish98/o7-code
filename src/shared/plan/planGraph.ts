// The plan as a graph. PLAN.md stays the one source of truth, readable and
// diffable: a task is a tick-box item, and what it depends on is a `Needs:` line
// under it. Everything here is pure text in, text or data out, so the map, the
// scheduler and the tests share one definition.
//
//   - [ ] 3. **Login form.** Add the form.
//         Done when: `npm test` passes with a test for a bad password.
//         In the app: a wrong password shows a clear message under the field.
//         Kind: ui · Size: S
//         Area: sign-in
//         Needs: 1, 2
//
// `Needs:` is what a task builds on. `Area:` is the part of the app it changes: two tasks in one area take turns,
// so they never edit the same files at once, but neither holds the other up when it fails.

export interface PlanTask {
  /** The item's number in the file, as text. Stable: edits never renumber. */
  id: string
  /** Survives a renumbering, so editing the plan never duplicates a board task. */
  key: string
  title: string
  /** Everything after the title on the first line. */
  detail: string
  done: boolean
  doneWhen: string
  /** What a person must be able to do and see in the running app. Empty when the task has no such line. */
  inApp: string
  /** As written on its `Kind:` line (slice, core, feature, ui, polish, integration, mechanical), if any. */
  kind?: string
  /** As written on its `Size:` line (S, M, L), if any. */
  size?: string
  /** A fix that trying the result out suggested: the try-out it came from (`From: try-out 2` on its label line). */
  polishRound?: number
  /** Ids. `null` when the item has no `Needs:` line: nobody has said yet, as opposed to `[]`, "needs nothing". */
  needs: string[] | null
  /** What the person asked for that this item delivers: must-haves (M1, M2 …) and signature moments (D1 …). Absent when it has no `Covers:` line. */
  covers?: string[]
  /** The assumptions (A1, A2 …) this item depends on, from its `Rests on:` line: flipping one of them changes it. */
  restsOn?: string[]
  /** The parts of the app it changes, from its `Area:` line, lower-cased. `all` is every part. */
  area?: string[]
  /** Lines of the file this item occupies: [start, end). */
  start: number
  end: number
}

const BOX_LINE = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s*(.*)$/
const NUMBERED = /^(\d+)[.)]\s+(.*)$/
const BOLD = /^\*\*(.+?)\*\*\s*(.*)$/
const NEEDS_LINE = /^\s*Needs:\s*(.*)$/i
const DONE_WHEN_LINE = /^\s*Done when:\s*(.*)$/i
const IN_APP_LINE = /^\s*In the app:\s*(.*)$/i
const COVERS_LINE = /^\s*Covers:\s*(.*)$/i
const AREA_LINE = /^\s*Area:\s*(.*)$/i
const RESTS_ON_LINE = /^\s*Rests on:\s*(.*)$/i
/** `Kind:` and `Size:` may share a line ("Kind: ui · Size: M") or have one each. */
const KIND = /\bKind:\s*([A-Za-z]+)/i
const SIZE = /\bSize:\s*([A-Za-z]+)/i
const FROM = /\bFrom:\s*try-out\s+(\d+)/i
const LABEL_LINE = /^\s*(?:Kind|Size):/i
const HEADING = /^#{1,6}\s/
const DETAIL_INDENT = '      '

export const taskKey = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

function parseNeeds(raw: string): string[] {
  if (/^(none|nothing|-|n\/a)?\.?$/i.test(raw.trim())) return []
  return [...new Set(raw.match(/\d+/g) ?? [])]
}

/** "M1, D2" or "A1 and A3": the references a `Covers:` or `Rests on:` line names, upper-cased. "none" is none. */
export function parseRefs(raw: string, letters: string): string[] {
  if (/^(none|nothing|-|n\/a)?\.?$/i.test(raw.trim())) return []
  return [...new Set((raw.match(new RegExp(`\\b[${letters}]\\d+\\b`, 'gi')) ?? []).map((r) => r.toUpperCase()))]
}

/** "Map, station panel": the parts an `Area:` line names. */
const parseAreas = (raw: string): string[] => (/^(none|nothing|-|n\/a)?\.?$/i.test(raw.trim()) ? [] : [...new Set(raw.split(/[,;·]|\band\b/i).map((a) => taskKey(a)).filter(Boolean))])

/** Whether two tasks change the same part of the app. Ones that do not say are free of each other. */
export const sharesArea = (a: Pick<PlanTask, 'area'>, b: Pick<PlanTask, 'area'>): boolean => {
  const [x, y] = [a.area ?? [], b.area ?? []]
  return x.length > 0 && y.length > 0 && (x.includes('all') || y.includes('all') || x.some((p) => y.includes(p)))
}

function splitTitle(rest: string): { title: string; detail: string } {
  const bold = BOLD.exec(rest)
  if (bold) return { title: bold[1].replace(/[.:]\s*$/, '').trim(), detail: bold[2].trim() }
  const sentence = /^(.{1,100}?[.:])\s+(.*)$/.exec(rest)
  if (sentence) return { title: sentence[1].replace(/[.:]$/, '').trim(), detail: sentence[2].trim() }
  return { title: rest.trim(), detail: '' }
}

export function parsePlan(text: string): PlanTask[] {
  const lines = text.split(/\r?\n/)
  const tasks: PlanTask[] = []
  let current: PlanTask | null = null
  let blank = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const box = BOX_LINE.exec(line)
    if (box) {
      const numbered = NUMBERED.exec(box[3])
      const own = /^\s*\d+[.)]/.exec(line)
      const id = numbered?.[1] ?? own?.[0].replace(/\D/g, '') ?? String(tasks.length + 1)
      const { title, detail } = splitTitle(numbered?.[2] ?? box[3])
      current = { id, key: taskKey(title), title, detail, done: box[2] !== ' ', doneWhen: '', inApp: '', needs: null, start: i, end: i + 1 }
      tasks.push(current)
      blank = false
      continue
    }
    if (!current) continue
    if (!line.trim()) {
      blank = true
      continue
    }
    // An unindented line after a gap, or a heading, is not part of the item any more.
    if (HEADING.test(line) || (blank && !/^\s/.test(line))) {
      current = null
      continue
    }
    blank = false
    const needs = NEEDS_LINE.exec(line)
    const doneWhen = DONE_WHEN_LINE.exec(line)
    const inApp = IN_APP_LINE.exec(line)
    const covers = COVERS_LINE.exec(line)
    const restsOn = RESTS_ON_LINE.exec(line)
    const area = AREA_LINE.exec(line)
    const t = current as PlanTask
    if (needs) t.needs = parseNeeds(needs[1])
    else if (covers) t.covers = parseRefs(covers[1], 'MD')
    else if (restsOn) t.restsOn = parseRefs(restsOn[1], 'A')
    else if (area) t.area = parseAreas(area[1])
    else if (doneWhen) t.doneWhen = doneWhen[1].trim()
    else if (inApp) t.inApp = inApp[1].trim()
    else if (LABEL_LINE.test(line)) {
      t.kind = KIND.exec(line)?.[1].toLowerCase() ?? t.kind
      t.size = SIZE.exec(line)?.[1].toUpperCase() ?? t.size
      const from = FROM.exec(line)
      if (from) t.polishRound = Number(from[1])
    }
    ;(current as PlanTask).end = i + 1
  }
  return tasks
}

// --- the graph -----------------------------------------------------------------

export interface PlanGraph {
  /** Longest chain of dependencies leading to each task: its column on the map. */
  layer: Record<string, number>
  /** Needs that name no task, per task. Reported, and ignored when scheduling. */
  unknown: Record<string, string[]>
  /** A loop of ids, in order, when there is one. Nothing can start until it is broken. */
  cycle: string[] | null
}

export function analyzeGraph(tasks: readonly PlanTask[]): PlanGraph {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const unknown: Record<string, string[]> = {}
  const deps = new Map<string, string[]>()
  for (const t of tasks) {
    const needs = t.needs ?? []
    const missing = needs.filter((n) => !byId.has(n))
    if (missing.length) unknown[t.id] = missing
    deps.set(t.id, needs.filter((n) => byId.has(n)))
  }

  let cycle: string[] | null = null
  const state = new Map<string, 'open' | 'closed'>()
  const stack: string[] = []
  const visit = (id: string): void => {
    if (cycle) return
    state.set(id, 'open')
    stack.push(id)
    for (const d of deps.get(id) ?? []) {
      if (state.get(d) === 'open') {
        cycle = stack.slice(stack.indexOf(d))
        return
      }
      if (!state.has(d)) visit(d)
      if (cycle) return
    }
    stack.pop()
    state.set(id, 'closed')
  }
  for (const t of tasks) if (!state.has(t.id)) visit(t.id)

  const layer: Record<string, number> = {}
  const depth = (id: string, seen: ReadonlySet<string>): number => {
    if (layer[id] !== undefined) return layer[id]
    if (seen.has(id)) return 0
    const next = new Set(seen).add(id)
    const d = Math.max(-1, ...(deps.get(id) ?? []).map((x) => depth(x, next))) + 1
    if (!cycle) layer[id] = d
    return d
  }
  for (const t of tasks) layer[t.id] = depth(t.id, new Set())
  return { layer, unknown, cycle }
}

/**
 * Whose turn comes before each task's: the tasks earlier in the plan that change the same part of the app, where its
 * needs do not already put it after them. An order to build in, not a dependency. Only the nearest are named.
 */
export function turnsOf(tasks: readonly PlanTask[]): Record<string, string[]> {
  const after = new Map(tasks.map((t) => [t.id, [...(t.needs ?? [])]]))
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean =>
    from === to || (!seen.has(from) && (seen.add(from), (after.get(from) ?? []).some((n) => reaches(n, to, seen))))
  const turns: Record<string, string[]> = {}
  tasks.forEach((t, i) => {
    turns[t.id] = []
    for (let j = i - 1; j >= 0; j--) {
      const before = tasks[j]
      if (!sharesArea(before, t) || reaches(t.id, before.id) || reaches(before.id, t.id)) continue
      turns[t.id].push(before.id)
      after.get(t.id)!.push(before.id)
    }
    turns[t.id] = turns[t.id].filter((id) => !turns[t.id].some((o) => o !== id && reaches(o, id)))
  })
  return turns
}

/** How a fix names the task it changes: "Task 5 built ...". */
const CHANGES = /\bTask (\d+) built\b/

/**
 * What a task added after planning grew out of, for the ones whose `Needs:` says none: a changed choice names the task
 * that made it, a fix follows the last task of its goal, and anything else the plan's first task. Only for drawing: a
 * planner's own first tasks (they say which `Area:` they change) really do start side by side, and are left alone.
 */
export function followsOf(tasks: readonly PlanTask[]): Record<string, string> {
  const planned = tasks.some((t) => t.area?.length)
  const out: Record<string, string> = {}
  tasks.forEach((t, i) => {
    if (!i || t.needs === null || t.needs.length) return
    const before = tasks.slice(0, i)
    const named = CHANGES.exec(t.detail)?.[1]
    if (!named && !t.polishRound && !(planned && !t.area?.length)) return
    const from = before.find((b) => b.id === named) ?? before.filter((b) => b.covers?.some((c) => t.covers?.includes(c))).at(-1) ?? before[0]
    out[t.id] = from.id
  })
  return out
}

/** A plan nobody has given dependencies: run in file order, the safe reading of a list. */
export function sequentialNeeds(tasks: readonly PlanTask[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  tasks.forEach((t, i) => {
    out[t.id] = t.needs ?? (i > 0 ? [tasks[i - 1].id] : [])
  })
  return out
}

// --- edits ---------------------------------------------------------------------

/** Gives every item a number and a blank line after it. The blank line matters:
 *  two parallel builders ticking neighbouring items then merge without a conflict. */
export function normalizePlan(text: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const tasks = parsePlan(text)
  const used = new Set(tasks.map((t) => t.id))
  let next = Math.max(0, ...[...used].map(Number).filter((n) => Number.isFinite(n))) + 1
  const seen = new Set<string>()
  // Bottom up, so inserted lines do not move the items still to do.
  const fresh = tasks.map((t) => {
    if (!seen.has(t.id)) {
      seen.add(t.id)
      return t.id
    }
    return String(next++)
  })
  for (let i = tasks.length - 1; i >= 0; i--) {
    const t = tasks[i]
    const m = BOX_LINE.exec(lines[t.start])
    if (m && (!NUMBERED.test(m[3]) || fresh[i] !== t.id)) {
      const body = NUMBERED.exec(m[3])?.[2] ?? m[3]
      lines[t.start] = `${m[1]}- [${m[2]}] ${fresh[i]}. ${body}`
    }
    const after = lines[t.end]
    if (i < tasks.length - 1 && after !== undefined && after.trim()) lines.splice(t.end, 0, '')
  }
  return lines.join(eol)
}

export interface TaskEdit {
  title?: string
  doneWhen?: string
  needs?: string[]
  area?: string[]
}

function setDetailLine(block: string[], pattern: RegExp, line: string | null): string[] {
  const at = block.findIndex((l) => pattern.test(l))
  if (line === null) return at >= 0 ? block.filter((_, i) => i !== at) : block
  if (at >= 0) return block.map((l, i) => (i === at ? line : l))
  return [...block, line]
}

/** Every task back to not done, as if nothing had been built. Only the tick boxes of plan items change. */
export function untickAll(text: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return text
    .split(/\r?\n/)
    .map((line) => (BOX_LINE.test(line) ? line.replace(/\[[xX]\]/, '[ ]') : line))
    .join(eol)
}

/**
 * These tasks marked done (`- [ ] 3.` becomes `- [x] 3.`), and nothing else changed; `changed` is false when
 * every one was already ticked or is not in the plan.
 */
export function tickTasks(text: string, ids: readonly string[]): { text: string; changed: boolean } {
  const want = new Set(ids.map((i) => i.trim()).filter(Boolean))
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  let changed = false
  const lines = text.split(/\r?\n/).map((line) => {
    const m = BOX_LINE.exec(line)
    if (!m || m[2] !== ' ') return line
    const id = /^(\d+)[.)]/.exec(m[3])?.[1]
    if (!id || !want.has(id)) return line
    changed = true
    return line.replace('[ ]', '[x]')
  })
  return { text: lines.join(eol), changed }
}

export function editTask(text: string, id: string, edit: TaskEdit): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const t = parsePlan(text).find((x) => x.id === id)
  if (!t) return text
  let block = lines.slice(t.start, t.end)
  if (edit.title !== undefined) {
    const m = BOX_LINE.exec(block[0])
    if (m) block[0] = `${m[1]}- [${m[2]}] ${t.id}. **${edit.title.trim()}.**${t.detail ? ` ${t.detail}` : ''}`
  }
  if (edit.doneWhen !== undefined) block = setDetailLine(block, DONE_WHEN_LINE, edit.doneWhen.trim() ? `${DETAIL_INDENT}Done when: ${edit.doneWhen.trim()}` : null)
  if (edit.area?.length) block = setDetailLine(block, AREA_LINE, `${DETAIL_INDENT}Area: ${edit.area.join(', ')}`)
  if (edit.needs !== undefined) block = setDetailLine(block, NEEDS_LINE, `${DETAIL_INDENT}Needs: ${edit.needs.length ? edit.needs.join(', ') : 'none'}`)
  lines.splice(t.start, t.end - t.start, ...block)
  return lines.join(eol)
}

/** Writes dependencies for the items that do not have them yet. What a person wrote stays, unless the whole order was
 *  asked for `again`: then every task still to build gets its new one. */
export function applyNeeds(text: string, needs: Readonly<Record<string, readonly string[]>>, areas: Readonly<Record<string, readonly string[]>> = {}, again = false): string {
  let out = text
  for (const t of parsePlan(text)) {
    if ((again ? !t.done : t.needs === null) && needs[t.id]) out = editTask(out, t.id, { needs: [...needs[t.id]], ...(areas[t.id] ? { area: [...areas[t.id]] } : {}) })
  }
  return out
}

/** How many steps the plan takes when everything that can be built side by side is. */
export function stepsOf(tasks: readonly PlanTask[]): number {
  const turns = turnsOf(tasks)
  return Math.max(0, ...Object.values(analyzeGraph(tasks.map((t) => ({ ...t, needs: [...(t.needs ?? []), ...turns[t.id]] }))).layer)) + (tasks.length ? 1 : 0)
}

/**
 * Whether the plan is one long queue nobody meant: four tasks or more, each waiting for the one before, and none saying
 * which part of the app it changes. Plans from before areas look like this, since sharing a file was written as a need.
 */
export function isQueue(tasks: readonly PlanTask[]): boolean {
  const open = tasks.filter((t) => !t.done)
  return open.length >= 4 && open.every((t) => !t.area) && tasks.every((t) => t.needs !== null) && !analyzeGraph(tasks).cycle && stepsOf(open.map((t) => ({ ...t, needs: (t.needs ?? []).filter((n) => open.some((o) => o.id === n)) }))) === open.length
}

/** What else a new item may carry, beyond its title, "Done when" and needs. */
export interface NewTaskExtras {
  detail?: string
  inApp?: string
  kind?: string
  size?: string
  /** Marks it as a fix from this try-out. Goes on the kind and size line, so it needs one of them. */
  polishRound?: number
  /** The goals it delivers (M1 …, D1 …), written on its Covers line. */
  covers?: readonly string[]
  /** The assumptions it depends on (A1 …), written on its Rests on line. */
  restsOn?: readonly string[]
}

export function addTask(text: string, title: string, doneWhen: string, needs: readonly string[], extras: NewTaskExtras = {}): { text: string; id: string } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const tasks = parsePlan(text)
  const id = String(Math.max(0, ...tasks.map((t) => Number(t.id)).filter((n) => Number.isFinite(n))) + 1)
  const oneLine = (x: string | undefined): string => (x ?? '').replace(/\s+/g, ' ').trim()
  const item = [`- [ ] ${id}. **${oneLine(title).replace(/[.:]+$/, '')}.**${oneLine(extras.detail) ? ` ${oneLine(extras.detail)}` : ''}`]
  if (doneWhen.trim()) item.push(`${DETAIL_INDENT}Done when: ${oneLine(doneWhen)}`)
  if (oneLine(extras.inApp)) item.push(`${DETAIL_INDENT}In the app: ${oneLine(extras.inApp)}`)
  const covers = (extras.covers ?? []).filter((c) => /^[MD]\d{1,3}$/.test(c))
  if (covers.length) item.push(`${DETAIL_INDENT}Covers: ${covers.join(', ')}`)
  const rests = (extras.restsOn ?? []).filter((c) => /^A\d{1,3}$/.test(c))
  if (rests.length) item.push(`${DETAIL_INDENT}Rests on: ${rests.join(', ')}`)
  const labels = [extras.kind && `Kind: ${oneLine(extras.kind)}`, extras.size && `Size: ${oneLine(extras.size)}`, extras.polishRound && (extras.kind || extras.size) && `From: try-out ${extras.polishRound}`].filter(Boolean)
  if (labels.length) item.push(`${DETAIL_INDENT}${labels.join(' · ')}`)
  item.push(`${DETAIL_INDENT}Needs: ${needs.length ? needs.join(', ') : 'none'}`)
  const lines = text.split(/\r?\n/)
  const last = tasks.at(-1)
  if (last) lines.splice(last.end, 0, '', ...item)
  else lines.push(...(lines.at(-1)?.trim() ? [''] : []), ...item, '')
  return { text: lines.join(eol), id }
}

/** Removes an item and every other item's need of it. */
export function removeTask(text: string, id: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const t = parsePlan(text).find((x) => x.id === id)
  if (!t) return text
  const lines = text.split(/\r?\n/)
  // Its trailing blank line goes with it.
  lines.splice(t.start, t.end - t.start + (lines[t.end]?.trim() === '' ? 1 : 0))
  let out = lines.join(eol)
  for (const other of parsePlan(out)) {
    if (other.needs?.includes(id)) out = editTask(out, other.id, { needs: other.needs.filter((n) => n !== id) })
  }
  return out
}

/** The task's own text, as a builder is given it: nothing else from the plan. */
export function taskBrief(text: string, id: string): string {
  const t = parsePlan(text).find((x) => x.id === id)
  if (!t) return ''
  const body = text
    .split(/\r?\n/)
    .slice(t.start, t.end)
    .filter((l) => !NEEDS_LINE.test(l) && !LABEL_LINE.test(l))
    .join('\n')
    .replace(BOX_LINE, '$3')
    .replace(/^\s*\d+[.)]\s*/, '')
  return `${t.title}\n${body.trim()}`
}

/** How many open tasks wait, directly, on each task. */
export function dependentsOf(tasks: readonly PlanTask[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const t of tasks) out[t.id] = 0
  for (const t of tasks) if (!t.done) for (const n of t.needs ?? []) if (n in out) out[n]++
  return out
}
