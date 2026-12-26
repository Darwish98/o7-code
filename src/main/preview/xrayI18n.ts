// Translated text for X-ray: a part whose words live in a translation file (en.json, config/locales/en.yml,
// lang/en/messages.php, a gettext .po) is not written in any template. Its words lead to an entry, the entry to
// its key, and the key to the line of code that uses it (see usages in xrayFind.ts). Pure: text in, entries out.
import path from 'node:path'

/** One translated string: its key as code asks for it ("checkout.title"), its words, and where it is written. */
export interface Entry {
  key: string
  value: string
  file: string
  line: number
  /** A namespace code may name it by (i18next "common:title", Laravel's file "messages"), when the file gives one. */
  ns?: string
}

/** Folders that hold translations, by the names every common stack uses. */
const DIRS = /(^|\/)(locales?|lang|langs|languages|i18n|translations?|messages|l10n|intl)\//i

/** True for a file of translations: a gettext catalogue, a Flutter .arb, or JSON, YAML or PHP in a translations folder. */
export function isTranslationFile(rel: string): boolean {
  const ext = path.posix.extname(rel).toLowerCase()
  if (ext === '.po' || ext === '.arb') return true
  return ['.json', '.yml', '.yaml', '.php'].includes(ext) && DIRS.test(`/${rel}`)
}

/** A locale code standing as the root of a file's keys ("en:", { "en-GB": ... }), which code never names. */
const LOCALE = /^[a-z]{2}([-_][A-Za-z]{2,4})?$/

/** The words as a page shows them: no tags, spaces as one. */
export const plain = (s: string): string =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const lineWith = (lines: string[], ...parts: string[]): number => {
  const i = lines.findIndex((l) => parts.every((p) => l.includes(p)))
  return i >= 0 ? i + 1 : 0
}

function fromJson(rel: string, text: string): Entry[] {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return []
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  const lines = text.split(/\r?\n/)
  const out: Entry[] = []
  const ns = path.posix.basename(rel).replace(/\.(json|arb)$/i, '')
  const walk = (o: Record<string, unknown>, prefix: string[]): void => {
    for (const [k, v] of Object.entries(o)) {
      if (k.startsWith('@')) continue // .arb descriptions
      if (typeof v === 'string') {
        const key = [...prefix, k].join('.')
        const inJson = JSON.stringify(v).slice(1, -1)
        out.push({ key, value: v, file: rel, line: lineWith(lines, JSON.stringify(k), inJson) || lineWith(lines, inJson) || 1, ...(LOCALE.test(ns) ? {} : { ns }) })
      } else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v as Record<string, unknown>, [...prefix, k])
    }
  }
  const keys = Object.keys(data)
  // { "en": { ... } }: the locale is not part of the key.
  if (keys.length === 1 && LOCALE.test(keys[0]) && typeof (data as Record<string, unknown>)[keys[0]] === 'object') walk((data as Record<string, Record<string, unknown>>)[keys[0]], [])
  else walk(data as Record<string, unknown>, [])
  return out
}

const unquote = (s: string): string => {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    const inner = t.slice(1, -1)
    return t.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\n/g, '\n') : inner.replace(/''/g, "'")
  }
  return t.replace(/\s+#.*$/, '')
}

/** Rails-style YAML: nested keys by indentation, a locale at the root. Only what translations use. */
function fromYaml(rel: string, text: string): Entry[] {
  const out: Entry[] = []
  const stack: { indent: number; key: string }[] = []
  const lines = text.split(/\r?\n/)
  lines.forEach((raw, i) => {
    if (!raw.trim() || raw.trim().startsWith('#')) return
    const m = /^(\s*)("[^"]+"|'[^']+'|[^\s:#][^:#]*?):(?:\s+(.*))?$/.exec(raw)
    if (!m) return
    const indent = m[1].length
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop()
    const key = unquote(m[2])
    const rest = (m[3] ?? '').trim()
    if (!rest || rest === '|' || rest === '>' || rest.startsWith('&')) {
      stack.push({ indent, key })
      return
    }
    const parts = [...stack.map((s) => s.key), key]
    if (LOCALE.test(parts[0])) parts.shift()
    if (parts.length) out.push({ key: parts.join('.'), value: unquote(rest), file: rel, line: i + 1 })
  })
  return out
}

/** Laravel's lang/en/messages.php: `'welcome' => 'Welcome'`, nested arrays too; code asks for "messages.welcome". */
function fromPhp(rel: string, text: string): Entry[] {
  const out: Entry[] = []
  const ns = path.posix.basename(rel, '.php')
  const stack: string[] = []
  text.split(/\r?\n/).forEach((raw, i) => {
    const m = /^\s*(['"])(.+?)\1\s*=>\s*(.*?)\s*,?\s*$/.exec(raw)
    if (m) {
      const rest = m[3]
      if (/^(\[|array\s*\()\s*$/.test(rest)) return void stack.push(m[2])
      const v = /^(['"])([\s\S]*)\1$/.exec(rest)
      if (v) out.push({ key: [ns, ...stack, m[2]].join('.'), value: v[1] === "'" ? v[2].replace(/\\'/g, "'") : v[2], file: rel, line: i + 1, ns })
      return
    }
    if (/^\s*(\]|\))\s*,?\s*$/.test(raw)) stack.pop()
  })
  return out
}

/** gettext: the key is the source text (msgid), the words shown are the translation (msgstr). */
function fromPo(rel: string, text: string): Entry[] {
  const out: Entry[] = []
  const lines = text.split(/\r?\n/)
  let id: string | null = null
  let str: string | null = null
  let at = 0
  let into: 'id' | 'str' | null = null
  const flush = (): void => {
    if (id && str) out.push({ key: id, value: str, file: rel, line: at })
    id = str = null
    into = null
  }
  const q = (s: string): string => JSON.parse(s.trim()) as string
  lines.forEach((l, i) => {
    try {
      if (l.startsWith('msgid ')) {
        flush()
        id = q(l.slice(6))
        into = 'id'
      } else if (l.startsWith('msgstr ')) {
        str = q(l.slice(7))
        at = i + 1
        into = 'str'
      } else if (l.startsWith('"') && into) {
        if (into === 'id') id = (id ?? '') + q(l)
        else str = (str ?? '') + q(l)
      } else if (!l.trim()) flush()
    } catch {
      // A line this reader does not understand.
    }
  })
  flush()
  return out
}

/** Every translated string in a file, or [] when it is not one this reader knows. */
export function parseTranslations(rel: string, text: string): Entry[] {
  const ext = path.posix.extname(rel).toLowerCase()
  if (ext === '.json' || ext === '.arb') return fromJson(rel, text)
  if (ext === '.yml' || ext === '.yaml') return fromYaml(rel, text)
  if (ext === '.php') return fromPhp(rel, text)
  if (ext === '.po') return fromPo(rel, text)
  return []
}

/** Places a value leaves for words filled in: {{count}}, {count}, %{count}, %(count)s, %s, {0}, Laravel's :count. */
const HOLE = /\{\{\s*[\w.-]+\s*\}\}|%\{\w+\}|%\(\w+\)[sd]|\{\w+\}|%[sd@]|(?:^|(?<=\s)):[A-Za-z_]\w*/g

/** A pattern for a value with holes ("{{n}} loaves left" matches "3 loaves left"), or null when it has none. */
export function valuePattern(value: string): RegExp | null {
  const v = plain(value)
  const parts = v.split(new RegExp(HOLE.source, 'g'))
  if (parts.length < 2) return null
  // Mostly holes ("{name}") would match anything.
  if (parts.join('').replace(/\W/g, '').length < 4) return null
  return new RegExp(`^${parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+?')}$`, 'i')
}

/** Entries, found by the words a page shows. */
export class TranslationIndex {
  private exact = new Map<string, Entry[]>()
  private holes: { re: RegExp; entry: Entry }[] = []
  readonly files = new Set<string>()
  constructor(entries: Entry[]) {
    for (const e of entries) {
      this.files.add(e.file)
      const k = plain(e.value).toLowerCase()
      if (!k) continue
      const list = this.exact.get(k)
      if (list) list.push(e)
      else this.exact.set(k, [e])
      const re = valuePattern(e.value)
      if (re) this.holes.push({ re, entry: e })
    }
  }
  get size(): number {
    return this.exact.size
  }
  /** The entries whose words are these, exactly or with their holes filled. */
  match(text: string): Entry[] {
    const t = plain(text)
    const hit = this.exact.get(t.toLowerCase())
    if (hit) return hit
    return this.holes.filter((h) => h.re.test(t)).map((h) => h.entry)
  }
}
