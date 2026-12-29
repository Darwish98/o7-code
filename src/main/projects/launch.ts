// Reads a project the way a stranger meets it: the tab's name, the search line, the picture on a shared link, the
// README, and whether a key was left in the code. It only looks at files git knows, runs nothing and sends nothing.
import fs from 'node:fs'
import path from 'node:path'
import type { LaunchFacts } from '../../shared/launch'
import { realExec, type Exec } from '../plan/pr'
import { isSecretFile } from './projectSetup'

/** Where the page's head is written, most likely first. */
const PAGES = [/^(public\/|src\/|www\/|static\/|docs\/)?index\.html$/, /^(src\/)?app\.html$/, /^(src\/)?app\/layout\.[jt]sx?$/, /^(src\/)?pages\/_(document|app)\.[jt]sx?$/, /(^|\/)templates\/(base|layout|index)\.html$/, /^[^/]+\/(public\/|src\/)?index\.html$/]
const NOT_OURS = /(^|\/)(node_modules|dist|build|out|vendor|coverage)\//

/** Shapes of real keys: Anthropic, OpenAI, Stripe, AWS, GitHub, Slack, Google, and private key files. */
const KEY_SHAPE = 'sk-ant-[A-Za-z0-9_-]{24,}|sk-proj-[A-Za-z0-9_-]{24,}|sk_live_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|xox[baprs]-[A-Za-z0-9-]{20,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----'

const read = (file: string): string => {
  try {
    return fs.statSync(file).size > 1_000_000 ? '' : fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
const tidy = (s: string | undefined): string => (s ?? '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim().slice(0, 300)

/** The content of a <meta> tag, whichever order its attributes are in. */
function meta(html: string, name: string): string {
  const tag = (html.match(/<meta\b[^>]*>/gi) ?? []).find((t) => new RegExp(`(?:name|property)\\s*=\\s*\\{?["']${name}["']`, 'i').test(t))
  const m = tag && /content\s*=\s*\{?(?:"([^"]*)"|'([^']*)')/i.exec(tag)
  return m ? tidy(m[1] ?? m[2]) : ''
}

/** Exported for tests. What the page's head says, in HTML or in a Next.js `metadata` object. */
export function readHead(text: string): { title: string; description: string; picture: boolean; icon: boolean } {
  const field = (name: string): string => {
    const m = new RegExp(`\\b${name}\\s*:\\s*(?:"([^"]*)"|'([^']*)'|\`([^\`]*)\`)`).exec(text)
    return m ? tidy(m[1] ?? m[2] ?? m[3]) : ''
  }
  const js = /\bmetadata\b/.test(text)
  const icon = (text.match(/<link\b[^>]*>/gi) ?? []).find((t) => /rel\s*=\s*["'][^"']*\bicon\b/i.test(t))
  return {
    title: tidy(/<title[^>]*>([^<{]*)<\/title>/i.exec(text)?.[1]) || (js ? field('default') || field('title') : ''),
    description: meta(text, 'description') || (js ? field('description') : ''),
    picture: Boolean(meta(text, 'og:image')) || (js && /\bopenGraph\s*:\s*\{[\s\S]*?\bimages\b/.test(text)),
    icon: Boolean(icon && !/vite\.svg|react\.svg|data:,/.test(icon))
  }
}

const TEMPLATE_README = /^#\s*(React|Vue|Svelte|Vanilla)\b.*\bVite\b|bootstrapped with .{0,3}create-next-app|Getting Started with Create React App/im

export async function lookForLaunch(dir: string, exec: Exec = realExec): Promise<LaunchFacts> {
  const [ls, remote, grep] = await Promise.all([
    exec('git', ['ls-files', '-z'], dir),
    exec('git', ['remote', 'get-url', 'origin'], dir),
    exec('git', ['grep', '-lIzE', '-e', KEY_SHAPE], dir)
  ])
  const files = ls.code === 0 ? ls.stdout.split('\0').filter((f) => f && !NOT_OURS.test(f)) : []
  const page = PAGES.map((re) => files.find((f) => re.test(f))).find(Boolean)
  const head = readHead(page ? read(path.join(dir, page)) : '')
  const readme = files.find((f) => /^readme(\.\w+)?$/i.test(f))
  const about = readme ? read(path.join(dir, readme)) : ''
  let home = ''
  try {
    const pkg = JSON.parse(read(path.join(dir, 'package.json')) || '{}') as { homepage?: unknown }
    if (typeof pkg.homepage === 'string' && /^https?:\/\//.test(pkg.homepage) && !/github\.com/.test(pkg.homepage)) home = pkg.homepage
  } catch {
    /* no address there */
  }
  return {
    web: Boolean(page),
    title: head.title,
    description: head.description,
    picture: head.picture || files.some((f) => /(^|\/)app\/(.+\/)?opengraph-image\.\w+$/.test(f)),
    icon: head.icon || files.some((f) => /(^|\/)(favicon|icon|apple-icon|apple-touch-icon)\.(ico|png|svg)$/.test(f)),
    readme: about.split(/\s+/).filter(Boolean).length >= 40 && !TEMPLATE_README.test(about),
    remote: remote.code === 0 && Boolean(remote.stdout.trim()),
    link: home,
    keys: [...new Set([...files.filter(isSecretFile), ...(grep.code === 0 ? grep.stdout.split('\0').filter((f) => f && !NOT_OURS.test(f)) : [])])]
  }
}
