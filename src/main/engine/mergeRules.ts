// Conflicts that have one right answer, worked out without an agent: a list both sides added to, a checklist both
// sides ticked, a JSON file whose keys were changed on one side each. Most of what conflicts between tasks built side
// by side is this, and paying an agent to retype it was the largest cost of landing. Pure: gitops.ts does the reading
// and writing. Every rule answers null when it is not certain, and the conflict goes to the resolver as before.

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
type Obj = { [k: string]: Json }

/** Notes and lists every task adds lines to: the answer is always both sides' lines. */
export const APPEND_ONLY: readonly string[] = ['planning/LESSONS.md', '.gitignore']

const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const same = (a: Json | undefined, b: Json | undefined): boolean => a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b))

/** "^1.10.2" and "1.9" as numbers to compare; null for anything that is not a plain version or range. */
function versionOf(v: unknown): number[] | null {
  const m = typeof v === 'string' ? /^[~^]?(?:>=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(v.trim()) : null
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null
}

/** The higher of two versions, or null when they cannot be compared. */
function newer(a: unknown, b: unknown): 'ours' | 'theirs' | null {
  const x = versionOf(a)
  const y = versionOf(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 'ours' : 'theirs'
  return 'ours'
}

class Clash extends Error {}

/** Settles a value both sides changed differently, or throws. */
type Settle = (path: readonly string[], ours: Json | undefined, theirs: Json | undefined) => Json

function merge3(path: readonly string[], base: Json | undefined, ours: Json | undefined, theirs: Json | undefined, settle: Settle, whole: (path: readonly string[]) => boolean): Json | undefined {
  if (same(ours, theirs) || same(base, theirs)) return ours
  if (same(base, ours)) return theirs
  if (whole(path) || !isObj(ours) || !isObj(theirs)) return settle(path, ours, theirs)
  const was = isObj(base) ? base : {}
  const out: Obj = {}
  const put = (k: string): void => {
    if (k in out) return
    const v = merge3([...path, k], was[k], ours[k], theirs[k], settle, whole)
    if (v !== undefined) out[k] = v
  }
  // Our order, with each key only they have straight after the one it follows on their side.
  const after = new Map<string, string[]>()
  let prev = ''
  for (const k of Object.keys(theirs)) {
    if (!(k in ours)) after.set(prev, [...(after.get(prev) ?? []), k])
    else prev = k
  }
  for (const k of after.get('') ?? []) put(k)
  for (const k of Object.keys(ours)) {
    put(k)
    for (const added of after.get(k) ?? []) put(added)
  }
  return out
}

const DEPS = new Set(['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'engines'])

/** Written back the way the file was, or null when it would not be byte for byte the same style. */
function styleOf(text: string): ((v: Json) => string) | null {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const indent = /^([ \t]+)\S/m.exec(text)?.[1] ?? '  '
  const end = /\r?\n$/.test(text) ? eol : ''
  const write = (v: Json): string => JSON.stringify(v, null, indent).split('\n').join(eol) + end
  try {
    return write(JSON.parse(text) as Json) === text ? write : null
  } catch {
    return null
  }
}

/**
 * Merges a JSON file key by key. Two sides that changed the same key differently are a real conflict, except where
 * the answer is known: a package wanted at two versions gets the higher one. `file` is its name in the project.
 */
export function mergeJson(file: string, base: string | null, ours: string, theirs: string): string | null {
  const write = styleOf(ours)
  if (!write || !styleOf(theirs)) return null
  const name = file.split('/').pop() ?? file
  const lock = name === 'package-lock.json' || name === 'npm-shrinkwrap.json'
  try {
    const settle: Settle = (path, a, b) => {
      // A locked package is one record (its version, address and checksum): taken whole from the newer side.
      if (lock && path[0] === 'packages' && path.length === 2 && isObj(a) && isObj(b)) {
        const side = newer(a.version, b.version)
        if (side) return side === 'ours' ? a : b
      }
      const deps = (name === 'package.json' && DEPS.has(path[0])) || (lock && path[0] === 'packages' && path[1] === '' && DEPS.has(path[2] ?? ''))
      if (deps && typeof a === 'string' && typeof b === 'string') {
        const side = newer(a, b)
        if (side) return side === 'ours' ? a : b
      }
      throw new Clash(path.join('.'))
    }
    const whole = (path: readonly string[]): boolean => lock && path[0] === 'packages' && path.length === 2 && path[1] !== ''
    const merged = merge3([], base === null ? {} : (JSON.parse(base) as Json), JSON.parse(ours) as Json, JSON.parse(theirs) as Json, settle, whole)
    return merged === undefined ? null : write(merged)
  } catch {
    return null
  }
}

const BOX = /^(\s*(?:>\s*)?[-*+]\s+\[)([ xX])(\].*)$/
const lines = (t: string): string[] => t.split(/\r?\n/)
const ticked = (t: string): Set<string> => new Set(lines(t).flatMap((l) => {
  const m = BOX.exec(l)
  return m && m[2] !== ' ' ? [m[3].trim()] : []
}))

/** The same text with every box empty: what is left to merge once who finished what is set aside. */
export function untick(text: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return lines(text).map((l) => l.replace(BOX, '$1 $3')).join(eol)
}

/** Ticks in `merged` (every box empty) whatever either side ticked, less what either side unticked on purpose. */
export function retick(merged: string, base: string, ours: string, theirs: string): string {
  const [was, a, b] = [ticked(base), ticked(ours), ticked(theirs)]
  const done = (k: string): boolean => (was.has(k) ? a.has(k) && b.has(k) : a.has(k) || b.has(k))
  const eol = merged.includes('\r\n') ? '\r\n' : '\n'
  return lines(merged)
    .map((l) => {
      const m = BOX.exec(l)
      return m && done(m[3].trim()) ? `${m[1]}x${m[3]}` : l
    })
    .join(eol)
}
