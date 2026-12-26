// X-ray for apps it could not tag (anything not built with Vite, and Vue or Svelte inside Vite): where a part
// the person points at is written, so its line's history can say which task made it. The page sends what it
// knows about the part (see probeOf in xrayTag.ts): a file and line from the framework, the components that
// rendered it, and what it says. This finds the place in the project's own files, or says it cannot.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { isTranslationFile, parseTranslations, TranslationIndex, type Entry } from './xrayI18n'

/** What the page knows about a part. Every field is optional except its tag. */
export interface Probe {
  tag: string
  /** Where the framework says it is written (React before 19, Svelte), or its component's file (Vue). */
  file?: string
  line?: number
  /** Components that rendered it, the nearest first (React, Vue, Angular). */
  components?: string[]
  id?: string
  classes?: string[]
  /** Its own words. */
  text?: string
  attrs?: Record<string, string>
}

/** Where it is written, and how that was learned: told by the framework, by its component, or by searching. */
export interface Found {
  src: string
  how: 'framework' | 'component' | 'search'
}

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

/** A probe from the page, with anything odd dropped: it comes from the app, which is not trusted. */
export function cleanProbe(raw: unknown): Probe | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const tag = str(r.tag, 40)
  if (!tag || !/^[a-z][a-z0-9-]*$/i.test(tag)) return null
  const list = (v: unknown, n: number, max: number): string[] | undefined => {
    const out = Array.isArray(v) ? v.map((x) => str(x, max)).filter((x): x is string => Boolean(x)).slice(0, n) : []
    return out.length ? out : undefined
  }
  const attrs: Record<string, string> = {}
  if (r.attrs && typeof r.attrs === 'object')
    for (const [k, v] of Object.entries(r.attrs as Record<string, unknown>).slice(0, 12)) {
      const val = str(v, 120)
      if (/^[a-z-]{1,20}$/.test(k) && val) attrs[k] = val
    }
  const line = Number(r.line)
  return {
    tag: tag.toLowerCase(),
    ...(str(r.file, 400) ? { file: str(r.file, 400) } : {}),
    ...(Number.isInteger(line) && line > 0 && line < 1e6 ? { line } : {}),
    ...(list(r.components, 10, 60) ? { components: list(r.components, 10, 60)!.filter((c) => /^[A-Za-z_$][\w$]*$/.test(c)) } : {}),
    ...(str(r.id, 80) ? { id: str(r.id, 80) } : {}),
    ...(list(r.classes, 6, 40) ? { classes: list(r.classes, 6, 40) } : {}),
    ...(str(r.text, 80) ? { text: str(r.text, 80) } : {}),
    ...(Object.keys(attrs).length ? { attrs } : {})
  }
}

/**
 * The project's own file a framework names, relative to the project, or null. Bundlers write it many ways:
 * absolute, "/src/App.vue", "webpack://app/./src/x.tsx", "(app-pages-browser)/./app/page.tsx", with a query.
 */
export function projectFile(projectPath: string, file: string, exists: (rel: string) => boolean): string | null {
  let f = file.replace(/[?#].*$/, '').replace(/^(webpack-internal:\/\/\/|webpack:\/\/[^/]*\/|file:\/\/\/?)/, '')
  f = f.replace(/^\((?:app-pages-browser|ssr|rsc|app-client|pages-dir-browser)\)\//, '').replace(/^\/@fs\//, '')
  if (/node_modules/.test(f)) return null
  const tries: string[] = []
  if (path.isAbsolute(f) || /^[a-z]:[\\/]/i.test(f)) tries.push(path.relative(projectPath, f))
  tries.push(f.replace(/^\.?\//, ''))
  for (const t of tries) {
    const rel = path.normalize(t).split(path.sep).join('/')
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) continue
    if (exists(rel)) return rel
  }
  return null
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Words as they may be written in a template: the same, or with entities for quotes and ampersands. */
const spellings = (s: string): string[] => [...new Set([s, s.replace(/&/g, '&amp;'), s.replace(/'/g, '&#39;'), s.replace(/'/g, '&apos;'), s.replace(/"/g, '&quot;')])]

/**
 * The words to look for: the first 40 characters (long text is wrapped across lines in a template), and the first
 * clause on its own, since a sentence is often broken by a tag ("to you,<br /> we suggest").
 */
const openingWords = (text: string): string[] => {
  // Numbers are usually filled in ("{{ n }} loaves left"): the longest stretch of words without one is written as it is.
  const unnumbered = /\d/.test(text) ? text.split(/[\d(){}[\]$€£%+=#:/]+/).map((s) => s.trim()).sort((a, b) => b.length - a.length)[0] ?? '' : ''
  return [...new Set([text.slice(0, 40), text.split(/[,.;:!?](?:\s|$)/)[0].slice(0, 40), unnumbered.length >= 6 ? unnumbered.slice(0, 40) : ''])].filter((s) => s.length >= 3)
}

/** Where an element like this opens: `<button`, then a space, `>`, `/` or the end of the line. */
const opening = (tag: string): RegExp => new RegExp(`<${escape(tag)}(?=[\\s>/]|$)`, 'i')

/**
 * The line where this part is written in this file's text, 1-based, and how sure: the score counts what
 * matched (its tag opening, id, words, attributes, classes). Each line is judged with the few after it, since
 * a tag and its words are often on different lines. Null when nothing but the tag matched. `tied` says another
 * place in the same file matches just as well (two buttons that both say "Remove"), so the line is a guess.
 */
export function bestLine(text: string, p: Probe): { line: number; score: number; tied?: true } | null {
  const lines = text.split(/\r?\n/)
  const opens = opening(p.tag)
  const start = p.text ? openingWords(p.text).flatMap(spellings) : []
  let best: { line: number; score: number } | null = null
  const scores: { score: number; tag: boolean; end: number }[] = []
  for (let i = 0; i < lines.length; i++) {
    const tagHere = opens.test(lines[i])
    // An element's own lines: up to three more, stopping where the next one like it opens (a sibling).
    let end = i + 1
    while (tagHere && end < Math.min(lines.length, i + 4) && !opens.test(lines[end])) end++
    const block = lines.slice(i, end).join('\n')
    let score = tagHere ? 2 : 0
    if (p.id && new RegExp(`\\bid\\s*[=:]\\s*["'{]?${escape(p.id)}\\b`).test(block)) score += 6
    if (start.some((w) => w && block.includes(w))) score += p.text && p.text.length >= 3 ? 4 : 1
    for (const v of Object.values(p.attrs ?? {})) if (v.length >= 2 && block.includes(v)) score += 3
    for (const c of p.classes ?? []) if (new RegExp(`(^|[\\s"'.\`])${escape(c)}($|[\\s"'\`])`).test(block)) score += 1
    scores.push({ score, tag: tagHere, end })
    if (score > (best?.score ?? 0) || (best && score === best.score && tagHere && !opens.test(lines[best.line - 1]))) best = { line: i + 1, score }
  }
  if (!best || best.score <= 2) return null
  // Another line as good, of the same kind (a tag opening or not), outside this element's own lines.
  const b = best
  const { tag: kind, end: own } = scores[b.line - 1]
  const tied = scores.some((s, i) => (i < b.line - 1 || i >= own) && s.score === b.score && s.tag === kind)
  return tied ? { ...b, tied: true } : b
}

/** The first element inside a single-file component's <template>, 1-based, or null. */
export function rootLine(text: string): number | null {
  const lines = text.split(/\r?\n/)
  const at = lines.findIndex((l) => /^\s*<template(\s|>)/.test(l))
  if (at < 0) return null
  for (let i = at + 1; i < lines.length; i++) if (/<[a-zA-Z]/.test(lines[i])) return i + 1
  return null
}

/** The framework's line, moved by one or two if the tag opens just beside it (some count lines from zero). */
export function nearLine(text: string, line: number, tag: string): number {
  const lines = text.split(/\r?\n/)
  const opens = opening(tag)
  for (const d of [0, 1, -1, 2]) if (lines[line - 1 + d] !== undefined && opens.test(lines[line - 1 + d])) return line + d
  return Math.min(Math.max(1, line), Math.max(1, lines.length))
}


/** Files a page's parts can be written in: templates of every common stack, and component code. */
const TEMPLATES = ['html', 'htm', 'erb', 'haml', 'slim', 'php', 'twig', 'jinja', 'jinja2', 'j2', 'njk', 'hbs', 'handlebars', 'mustache', 'ejs', 'pug', 'liquid', 'cshtml', 'razor', 'gohtml', 'tmpl', 'templ', 'heex', 'eex', 'leex', 'astro', 'vue', 'svelte', 'jsx', 'tsx', 'mdx']
const SOURCES = [...TEMPLATES, 'js', 'ts', 'mjs', 'md', 'rb', 'py', 'go', 'rs', 'cs', 'dart']
const CODE = /\.(js|jsx|ts|tsx|mjs|vue|svelte|astro)$/i
/** Folders frameworks write their own code into. */
const GENERATED = /(^|\/)\.(cache|next|nuxt|svelte-kit|astro|angular|expo|output|vercel|turbo|parcel-cache)\//
// Never an answer even when a project's .gitignore forgets them: installed packages, virtual environments, build output.
const SKIP = ['**/node_modules/**', '**/.venv/**', '**/venv/**', '**/site-packages/**', '**/target/**', '**/bin/**', '**/obj/**', '**/.git/**', '*.min.*', '*.map', '*.test.*', '*.spec.*', '**/__tests__/**', '**/vendor/**', '**/dist/**', '**/build/**', '**/public/build/**', '**/storage/**', '**/.next/**', '**/coverage/**', '**/migrations/**', '**/locale/**', '**/locales/**']
const pathspecs = [...SOURCES.map((e) => `*.${e}`), ...SKIP.map((s) => `:(exclude,glob)${s}`)]
/** Where translations may be: these kinds of file anywhere but packages and build output (isTranslationFile decides). */
const i18nSpecs = [...['json', 'yml', 'yaml', 'po', 'php', 'arb'].map((e) => `*.${e}`), ...SKIP.filter((s) => !/locale/.test(s)).map((s) => `:(exclude,glob)${s}`)]

const git = (cwd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8', timeout: 15000 }, (err, out) => resolve(err && !out ? '' : String(out ?? '')))
  })

/**
 * The project's own source and template files, read once, with an index of the words in them: a page can ask
 * where hundreds of its parts are written, and each answer is found among the few files holding its rarest word
 * instead of by reading the project again.
 */
interface Corpus {
  names: string[]
  texts: string[]
  /** Per word, the files holding it (by number). */
  words: Map<string, number[]>
  byName: Map<string, number>
  /** Components already looked up. */
  defs: Map<string, { file: string; line: number }[]>
  /** The project's translated strings, found by their words. */
  i18n: TranslationIndex
}

const wordsOf = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? []
const MAX_FILE = 1_000_000
const MAX_TOTAL = 64_000_000

async function loadCorpus(projectPath: string): Promise<Corpus> {
  const listed = (await git(projectPath, ['-c', 'core.quotepath=off', 'ls-files', '-z', '-co', '--exclude-standard', '--', ...pathspecs])).split('\0').filter(Boolean)
  // Templates first, so a very large project keeps them within the limit.
  const ext = (n: string): string => n.slice(n.lastIndexOf('.') + 1).toLowerCase()
  const names = [...new Set(listed)].sort((a, b) => Number(!TEMPLATES.includes(ext(a))) - Number(!TEMPLATES.includes(ext(b))))
  const c: Corpus = { names: [], texts: [], words: new Map(), byName: new Map(), defs: new Map(), i18n: new TranslationIndex(await loadTranslations(projectPath)) }
  let total = 0
  for (let i = 0; i < names.length && total < MAX_TOTAL; i += 64) {
    const batch = await Promise.all(
      names.slice(i, i + 64).map(async (rel) => {
        try {
          const p = path.join(projectPath, rel)
          if ((await fs.promises.stat(p)).size > MAX_FILE) return null
          const text = await fs.promises.readFile(p, 'utf8')
          return text.slice(0, 1000).includes('\0') ? null : { rel, text }
        } catch {
          return null
        }
      })
    )
    for (const f of batch) {
      if (!f || total >= MAX_TOTAL) continue
      const n = c.names.length
      c.names.push(f.rel)
      c.texts.push(f.text)
      c.byName.set(f.rel, n)
      total += f.text.length
      for (const w of new Set(wordsOf(f.text))) {
        const at = c.words.get(w)
        if (at) at.push(n)
        else c.words.set(w, [n])
      }
    }
  }
  return c
}

/** Every translated string in the project's translation files (at most 2,000 files of 2 MB each). */
async function loadTranslations(projectPath: string): Promise<Entry[]> {
  const files = (await git(projectPath, ['-c', 'core.quotepath=off', 'ls-files', '-z', '-co', '--exclude-standard', '--', ...i18nSpecs])).split('\0').filter((f) => f && isTranslationFile(f)).slice(0, 2000)
  const out: Entry[] = []
  for (let i = 0; i < files.length; i += 64) {
    const batch = await Promise.all(
      files.slice(i, i + 64).map(async (rel) => {
        try {
          const p = path.join(projectPath, rel)
          return (await fs.promises.stat(p)).size > 2_000_000 ? [] : parseTranslations(rel, await fs.promises.readFile(p, 'utf8'))
        } catch {
          return []
        }
      })
    )
    for (const b of batch) out.push(...b)
  }
  return out
}

/**
 * What has changed since the last look (see stampOf), asked at most every 1.5 seconds per project: moving the pointer from part to part asks often, and
 * git status takes a while in a large project.
 */
const stamps = new Map<string, { at: number; stamp: Promise<string> }>()
function recentStamp(projectPath: string): Promise<string> {
  const had = stamps.get(projectPath)
  if (had && Date.now() - had.at < 1500) return had.stamp
  const stamp = stampOf(projectPath)
  stamps.set(projectPath, { at: Date.now(), stamp })
  return stamp
}

/** What has changed since the last look: the base, and every file changed or added since (with when). */
async function stampOf(projectPath: string): Promise<string> {
  const [head, status] = await Promise.all([git(projectPath, ['rev-parse', 'HEAD']), git(projectPath, ['-c', 'core.quotepath=off', 'status', '--porcelain', '-z', '--untracked-files=all', '--', ...pathspecs, ...i18nSpecs.filter((s) => !s.startsWith(':'))])])
  const changed = status.split('\0').filter(Boolean).map((l) => l.slice(3))
  const times = await Promise.all(changed.slice(0, 500).map((rel) => fs.promises.stat(path.join(projectPath, rel)).then((s) => s.mtimeMs, () => 0)))
  return `${head.trim()}|${changed.map((r, i) => `${r}@${times[i] ?? ''}`).join(',')}`
}

/** One corpus per project, read again only once its files change. */
const corpora = new Map<string, { stamp: string; corpus: Promise<Corpus> }>()
async function corpusFor(projectPath: string, stamp: string): Promise<Corpus> {
  const had = corpora.get(projectPath)
  if (had && had.stamp === stamp) return had.corpus
  const corpus = loadCorpus(projectPath)
  corpora.set(projectPath, { stamp, corpus })
  if (corpora.size > 8) corpora.delete(corpora.keys().next().value as string)
  return corpus
}

/** Files holding this text, in any of the ways a template may spell it. */
function filesWith(c: Corpus, needle: string, only?: RegExp): number[] {
  const words = [...new Set(wordsOf(needle))]
  let pool: number[] | undefined
  for (const w of words) {
    const at = c.words.get(w) ?? []
    if (!pool || at.length < pool.length) pool = at
  }
  const ways = spellings(needle)
  return (pool ?? c.texts.map((_, i) => i)).filter((i) => (!only || only.test(c.names[i])) && ways.some((w) => c.texts[i].includes(w)))
}

/** Where a component is defined: `function Cart`, `const Cart =`, `class Cart`, in the project's own code. */
function definitions(c: Corpus, name: string): { file: string; line: number }[] {
  const known = c.defs.get(name)
  if (known) return known
  const n = escape(name)
  const def = new RegExp(`(function\\*?\\s+${n}\\b|class\\s+${n}\\b|(const|let|var)\\s+${n}\\s*[:=])`)
  const out: { file: string; line: number }[] = []
  for (const i of c.words.get(name.toLowerCase()) ?? []) {
    if (!CODE.test(c.names[i]) || !def.test(c.texts[i])) continue
    out.push({ file: c.names[i], line: c.texts[i].split(/\r?\n/).findIndex((l) => def.test(l)) + 1 })
  }
  // A Vue or Svelte component is its file: Cart.vue.
  if (!out.length) for (const file of c.names) if (new RegExp(`(^|/)${n}\\.(vue|svelte|astro)$`).test(file)) out.push({ file, line: 1 })
  c.defs.set(name, out)
  return out
}

/** An Angular component's template in its own file (templateUrl: './cart.component.html'), relative to the project. */
function templateOf(file: string, code: string): string | null {
  const m = /templateUrl\s*:\s*['"`]([^'"`]+)['"`]/.exec(code)
  if (!m) return null
  const rel = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]))
  return rel.startsWith('..') ? null : rel
}

/** The one line in the project holding these exact words as a quoted string, or null when none or several do. */
function literalLine(c: Corpus, text: string): string | null {
  const ways = ['"', "'", '`'].map((q) => `${q}${text}${q}`)
  let found: string | null = null
  for (const i of filesWith(c, text)) {
    if (c.i18n.files.has(c.names[i])) continue
    const lines = c.texts[i].split(/\r?\n/)
    for (let k = 0; k < lines.length; k++) {
      if (!ways.some((w) => lines[k].includes(w))) continue
      if (found) return null
      found = `${c.names[i]}:${k + 1}`
    }
  }
  return found
}

/** A part's words as found in translation files: the entries, and the lines of code that ask for them. */
interface Translated {
  entries: Entry[]
  usages: { file: string; line: number }[]
}

function translationPlaces(c: Corpus, p: Probe): Translated | null {
  if (!p.text || p.text.length < 2 || !c.i18n.size) return null
  const entries = c.i18n.match(p.text).slice(0, 12)
  if (!entries.length) return null
  const seen = new Set<string>()
  const usages: Translated['usages'] = []
  for (const e of entries)
    for (const u of usagesOf(c, e)) {
      const k = `${u.file}:${u.line}`
      if (!seen.has(k)) {
        seen.add(k)
        usages.push(u)
      }
    }
  return { entries, usages }
}

/**
 * Where code asks for an entry: its key in quotes ("checkout.title", or "common:title" with its namespace);
 * else, for a key code asks for in parts, the last part where the first is known (Rails' t('.title') in
 * app/views/shop/index, next-intl's useTranslations('Checkout') then t('title')); else, for gettext, the source
 * words inside a trans block.
 */
function usagesOf(c: Corpus, e: Entry): { file: string; line: number }[] {
  const quoted = (k: string): string[] => ['"', "'", '`'].map((q) => `${q}${k}${q}`)
  const scan = (needles: string[], hint: string, only?: (file: string, text: string) => boolean, line?: RegExp): { file: string; line: number }[] => {
    const out: { file: string; line: number }[] = []
    for (const i of filesWith(c, hint)) {
      const file = c.names[i]
      if (c.i18n.files.has(file) || (only && !only(file, c.texts[i]))) continue
      c.texts[i].split(/\r?\n/).forEach((l, k) => {
        if (needles.some((n) => l.includes(n)) && (!line || line.test(l))) out.push({ file, line: k + 1 })
      })
      if (out.length > 50) break
    }
    return out
  }
  const direct = scan([e.key, ...(e.ns ? [`${e.ns}:${e.key}`] : [])].flatMap(quoted), e.key)
  if (direct.length) return direct
  const parts = e.key.split('.')
  for (let i = parts.length - 1; i >= 1; i--) {
    const prefix = parts.slice(0, i).join('.')
    const suffix = parts.slice(i).join('.')
    const lazy = scan(quoted(`.${suffix}`), suffix, (file) => file.includes(prefix.replace(/\./g, '/')))
    if (lazy.length) return lazy
    const named = scan(quoted(suffix), suffix, (_file, text) => quoted(prefix).some((q) => text.includes(q)))
    if (named.length) return named
  }
  if (e.file.endsWith('.po')) return scan([e.key], e.key, undefined, /trans|gettext|\b_\(|i18n/)
  return []
}

/**
 * The one place for translated words: the line asking for them that fits the part best (its tag, id or classes
 * near it), else the entry in the translation file when only one key has these words; null when it is a tie.
 */
function pickTranslated(c: Corpus, t: Translated, p: Probe): string | null {
  const keys = new Set(t.entries.map((e) => e.key))
  const entry = keys.size === 1 ? `${t.entries[0].file}:${t.entries[0].line}` : null
  if (!t.usages.length) return entry
  if (t.usages.length === 1) return `${t.usages[0].file}:${t.usages[0].line}`
  const opens = opening(p.tag)
  const classed = (l: string, cl: string): boolean => new RegExp(`class(Name)?\\s*=\\s*["'{][^"'}]*\\b${escape(cl)}\\b`).test(l)
  // What is on the line itself counts in full; the two lines before it (a tag opened above its words), half.
  const judge = (l: string, w: number): number => w * ((opens.test(l) ? 3 : 0) + (p.id && l.includes(p.id) ? 6 : 0) + (p.classes ?? []).filter((cl) => classed(l, cl)).length)
  const scored = t.usages.map((u) => {
    const lines = c.texts[c.byName.get(u.file) ?? -1]?.split(/\r?\n/) ?? []
    const s = judge(lines[u.line - 1] ?? '', 1) + judge(lines[u.line - 2] ?? '', 0.5) + judge(lines[u.line - 3] ?? '', 0.5)
    return { src: `${u.file}:${u.line}`, s }
  })
  scored.sort((a, b) => b.s - a.s)
  return scored[0].s > scored[1].s ? scored[0].src : entry
}

/** How many lines of a text hold this part with at least this score. */
function countLines(text: string, p: Probe, atLeast: number): number {
  let n = 0
  for (const line of text.split(/\r?\n/)) if ((bestLine(line, p)?.score ?? 0) >= atLeast) n++
  return n
}

/**
 * Where this part is written in the project, or null when that cannot be told: what the framework says
 * first, then the components that rendered it, then a search of the project's templates and code for what
 * it says. A search with two equally good answers gives none, rather than a guess.
 */
function findIn(projectPath: string, c: Corpus, p: Probe): Found | null {
  const text = (rel: string): string | null => {
    const i = c.byName.get(rel)
    if (i !== undefined) return c.texts[i]
    try {
      const f = path.join(projectPath, rel)
      return fs.statSync(f).size <= MAX_FILE ? fs.readFileSync(f, 'utf8') : null
    } catch {
      return null
    }
  }
  // Looked up once, only if a path needs it.
  let tp: Translated | null | undefined
  const translated = (): Translated | null => (tp === undefined ? (tp = translationPlaces(c, p)) : tp)

  if (p.file) {
    // Only the project's own source: never what a framework generates for itself (Gatsby's .cache, .next, .nuxt),
    // which git ignores, or which sits in a build folder in a project that ignores nothing.
    const own = (r: string): boolean => c.byName.has(r) && !GENERATED.test(r)
    const rel = projectFile(projectPath, p.file, own)
    const body = rel ? text(rel) : null
    if (rel && body !== null) {
      if (p.line) return { src: `${rel}:${nearLine(body, p.line, p.tag)}`, how: 'framework' }
      // Only the file (Vue): the part's own line when it is clear, else the component's top element, which the
      // task that made the component wrote. Never line 1, which is its script.
      const hit = bestLine(body, p)
      if (hit && !hit.tied) return { src: `${rel}:${hit.line}`, how: 'framework' }
      // Its words are translated ({{ $t('basket.title') }}): the one line of this file that asks for them.
      const asks = translated()?.usages.filter((u) => u.file === rel) ?? []
      if (asks.length === 1) return { src: `${rel}:${asks[0].line}`, how: 'framework' }
      const line = rootLine(body)
      return line ? { src: `${rel}:${line}`, how: 'component' } : null
    }
  }

  for (const name of p.components ?? []) {
    const defs = definitions(c, name)
    if (!defs.length) continue
    // A name defined more than once: the file where this part is written is the one.
    let pick: { src: string; score: number } | null = null
    for (const d of defs.slice(0, 6)) {
      const code = text(d.file) ?? ''
      const tpl = templateOf(d.file, code)
      const tplText = tpl ? text(tpl) : null
      const where = tplText !== null && tpl ? tpl : d.file
      // Translated words ({t('checkout.title')}): the one line of this component that asks for them is the place.
      const asks = translated()?.usages.filter((u) => u.file === where) ?? []
      if (asks.length === 1) {
        pick = { src: `${where}:${asks[0].line}`, score: 100 }
        break
      }
      const hit = bestLine(tplText ?? code, p)
      const score = hit?.score ?? 0
      if (!pick || score > pick.score) pick = { src: `${where}:${hit?.line ?? (tplText !== null ? 1 : d.line)}`, score }
    }
    if (pick) return { src: pick.src, how: 'component' }
  }

  // Nothing from the framework: search for what it says, rarest first.
  const needles = [p.id, ...Object.entries(p.attrs ?? {}).filter(([k]) => k !== 'type' && k !== 'src').map(([, v]) => v), ...(p.text && p.text.length >= 3 ? openingWords(p.text) : [])].filter(
    (n): n is string => Boolean(n && n.length >= 2)
  )
  const candidates = new Set<number>()
  for (const n of needles.slice(0, 4)) for (const i of filesWith(c, n)) candidates.add(i)
  let first: { src: string; score: number } | null = null
  let second = 0
  for (const i of [...candidates].slice(0, 200)) {
    if (c.i18n.files.has(c.names[i])) continue
    const hit = bestLine(c.texts[i], p)
    if (!hit) continue
    if (!first || hit.score > first.score) {
      second = first?.score ?? 0
      first = { src: `${c.names[i]}:${hit.line}`, score: hit.score }
    } else if (hit.score > second) second = hit.score
    // Two places in one file as good as each other: a tie too.
    if (hit.tied) second = Math.max(second, hit.score)
  }
  // Only the tag and a class or two is not enough to say; neither is a tie.
  if (first && first.score >= 5 && first.score > second) return { src: first.src, how: 'search' }
  // Words from a translation file: where the code asks for them, else the entry itself.
  const tr = translated()
  if (tr) {
    const at = pickTranslated(c, tr, p)
    if (at) return { src: at, how: 'search' }
  }
  // Pages built from code (Streamlit's st.title("Shop"), Gradio, a list of names in a view): the exact words in
  // quotes on one line of the whole project, and only one.
  const quoted = p.text && p.text.length >= 3 && !tr ? literalLine(c, p.text) : null
  if (quoted) return { src: quoted, how: 'search' }
  if (first) return null

  // Words filled in by code ("v{{ version }}") are nowhere in the files. With utility classes, the whole set of
  // a part's classes on one tag is often written once: enough when it is, and only then.
  const classes = p.classes ?? []
  if (classes.length < 2) return null
  const rarest = [...classes].sort((a, b) => b.length - a.length)[0]
  const all = 2 + classes.length
  const hits: { src: string; text: string }[] = []
  for (const i of filesWith(c, rarest)) {
    const hit = bestLine(c.texts[i], { tag: p.tag, classes })
    if (hit && hit.score >= all) hits.push({ src: `${c.names[i]}:${hit.line}`, text: c.texts[i] })
  }
  return hits.length === 1 && countLines(hits[0].text, { tag: p.tag, classes }, all) === 1 ? { src: hits[0].src, how: 'search' } : null
}

/** Where this part is written in the project, or null. See findIn. */
export async function findSource(projectPath: string, p: Probe): Promise<Found | null> {
  return (await findSources(projectPath, [p]))[0]
}

/**
 * Where each of these parts is written, in order. Answers are kept until the project's files change, so a
 * page looked at again, or a part pointed at again, is answered at once.
 */
const answers = new Map<string, Found | null>()
export async function findSources(projectPath: string, probes: Probe[]): Promise<(Found | null)[]> {
  const stamp = await recentStamp(projectPath)
  const key = (p: Probe): string => `${projectPath}\0${stamp}\0${JSON.stringify(p)}`
  const missing = probes.filter((p) => !answers.has(key(p)))
  if (missing.length) {
    const c = await corpusFor(projectPath, stamp)
    if (answers.size > 5000) answers.clear()
    for (let i = 0; i < missing.length; i++) {
      answers.set(key(missing[i]), findIn(projectPath, c, missing[i]))
      // Room for the rest of the app between parts of a long page.
      if (i % 10 === 9) await new Promise((r) => setImmediate(r))
    }
  }
  return probes.map((p) => answers.get(key(p)) ?? null)
}
