// Showing a finished project to people. Pure: what was found in the project in, the launch checks, the story and
// the words to post out. No model is asked: every line comes from the person's own plan and what is in the folder.

/** What a look through the project's files found (main/projects/launch.ts). */
export interface LaunchFacts {
  /** It is something people open in a browser. */
  web: boolean
  title: string
  description: string
  /** The picture shown when its link is shared. */
  picture: boolean
  /** An icon of its own in the browser's tab. */
  icon: boolean
  readme: boolean
  /** Backed up: the project has an origin remote. */
  remote: boolean
  /** Its public address, when the project itself names one. */
  link: string
  /** Files in git that hold a key or a password. */
  keys: string[]
}

export interface LaunchStory {
  name: string
  /** What it is, in one line. */
  line: string
  goals: { title: string; works: boolean }[]
  /** Tasks shipped. */
  tasks: number
  link: string
}

export type LaunchGroup = 'works' | 'look' | 'safe'
export const LAUNCH_GROUPS: readonly { id: LaunchGroup; title: string }[] = [
  { id: 'works', title: 'It works' },
  { id: 'look', title: 'It makes a good first impression' },
  { id: 'safe', title: 'It is safe to show' }
]

export interface LaunchCheck {
  id: string
  group: LaunchGroup
  ok: boolean
  label: string
  /** What was found, or what is missing, in a few words. */
  note: string
  /** What would settle it. `build`: words for a task. The others are the person's own to do. */
  fix?: { kind: 'build'; words: string } | { kind: 'goals' } | { kind: 'link' } | { kind: 'backup' } | { kind: 'plan' }
}

/** Titles a project starts with, that say nothing about it. */
const STARTER_TITLE = /^(vite\b.*|react app|document|untitled.*|create next app|next\.?js.*|home|index|my app|app|title)$/i
export const isStarterTitle = (t: string): boolean => !t.trim() || STARTER_TITLE.test(t.trim())

export function launchChecks(f: LaunchFacts, s: LaunchStory): LaunchCheck[] {
  const works = s.goals.filter((g) => g.works).length
  const out: LaunchCheck[] = [
    {
      id: 'goals',
      group: 'works',
      ok: s.goals.length > 0 && works === s.goals.length,
      label: 'Every goal works',
      note: s.goals.length ? `${works} of ${s.goals.length}` : 'No goals yet',
      ...(s.goals.length ? { fix: { kind: 'goals' as const } } : { fix: { kind: 'plan' as const } })
    },
    { id: 'link', group: 'works', ok: Boolean(s.link), label: 'People can open it', note: s.link ? s.link.replace(/^https?:\/\//, '').replace(/\/$/, '') : 'No public link yet', fix: { kind: 'link' } }
  ]
  if (f.web) {
    const titled = !isStarterTitle(f.title)
    out.push(
      { id: 'title', group: 'look', ok: titled, label: 'A name in the browser tab', note: titled ? f.title : f.title ? `Still "${f.title}"` : 'Missing', fix: { kind: 'build', words: 'Give the page a title that says what this is, in place of the starter one.' } },
      { id: 'description', group: 'look', ok: f.description.length >= 20, label: 'A line for search results', note: f.description.length >= 20 ? f.description : 'Missing', fix: { kind: 'build', words: 'Add a one-sentence meta description that says what this is and who it is for.' } },
      { id: 'picture', group: 'look', ok: f.picture, label: 'A picture when it is shared', note: f.picture ? 'Set' : 'A bare link', fix: { kind: 'build', words: 'Add a 1200 by 630 picture for link previews (og:image and the Twitter card tags), in the look of the app.' } },
      { id: 'icon', group: 'look', ok: f.icon, label: 'Its own icon', note: f.icon ? 'Set' : 'The default one', fix: { kind: 'build', words: 'Give the app its own icon (a favicon that reads at 16 pixels, and one for phones).' } }
    )
  }
  out.push(
    { id: 'readme', group: 'look', ok: f.readme, label: 'A README that explains it', note: f.readme ? 'Set' : 'Missing or a template', fix: { kind: 'build', words: 'Write a README: what this is in one line, a picture, how to use it, and how to run it.' } },
    { id: 'keys', group: 'safe', ok: f.keys.length === 0, label: 'No keys or passwords in the code', note: f.keys.length ? f.keys.slice(0, 2).join(', ') + (f.keys.length > 2 ? ` +${f.keys.length - 2}` : '') : 'None found', fix: { kind: 'build', words: `Move the keys out of the code (${f.keys.slice(0, 5).join(', ')}) into environment variables, and keep those files out of git.` } },
    { id: 'remote', group: 'safe', ok: f.remote, label: 'Backed up', note: f.remote ? 'Has a remote' : 'Only on this computer', fix: { kind: 'backup' } }
  )
  return out.map(({ fix, ...c }) => (c.ok ? c : { ...c, fix }))
}

/** One task's words for everything Agent Ship can build itself, or '' when nothing is left to build. */
export function launchTask(checks: readonly LaunchCheck[]): string {
  const words = checks.flatMap((c) => (c.fix?.kind === 'build' ? [c.fix.words] : []))
  return words.length < 2 ? (words[0] ?? '') : `Get it ready to show people:\n${words.map((w) => `- ${w}`).join('\n')}`
}

/** The text under a heading, without the list marks and bold. */
function under(markdown: string, heading: RegExp): string {
  const lines = markdown.split(/\r?\n/)
  const at = lines.findIndex((l) => /^#{1,6}\s/.test(l) && heading.test(l.replace(/^#+\s*/, '')))
  if (at < 0) return ''
  const end = lines.findIndex((l, i) => i > at && /^#{1,6}\s/.test(l))
  return lines
    .slice(at + 1, end < 0 ? undefined : end)
    .map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/\*\*|`/g, '').trim())
    .filter(Boolean)
    .join(' ')
}

const firstSentence = (t: string): string => (/^.*?[.!?](?=\s|$)/.exec(t)?.[0] ?? t).trim()
const clip = (t: string, max: number): string => (t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`)

/** Its name and its one line, from the plan's own documents. */
export function storyFrom(overview: string, direction: string, projectName: string): { name: string; line: string } {
  const h1 = /^#\s+(.+)$/m.exec(overview)?.[1].replace(/\s*[-–—:]\s*overview\s*$/i, '').trim()
  const line = firstSentence(under(direction, /^concept\b/i) || under(overview, /^goal\b/i))
  return { name: h1 && !/^overview$/i.test(h1) ? h1 : projectName, line: clip(line, 160) }
}

export type PostKind = 'short' | 'story' | 'hn'
export const POSTS: readonly { id: PostKind; title: string; where: string }[] = [
  { id: 'short', title: 'X', where: 'X' },
  { id: 'story', title: 'LinkedIn', where: 'LinkedIn' },
  { id: 'hn', title: 'Hacker News', where: 'Hacker News' }
]

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

/** A first draft of a post, from the plan's own words. Only goals that were shown to work are claimed. */
export function postWords(s: LaunchStory, kind: PostKind): string {
  const works = s.goals.filter((g) => g.works).map((g) => g.title)
  const link = s.link
  if (kind === 'hn') return `Show HN: ${clip(s.line ? `${s.name} – ${s.line.replace(/[.!?]$/, '')}` : s.name, 71)}`
  if (kind === 'short') {
    // X counts any link as 23 characters.
    const room = 280 - (link ? 25 : 0)
    let text = [link ? `${s.name} is live.` : `Meet ${s.name}.`, s.line].filter(Boolean).join('\n\n')
    for (const g of works.slice(0, 3)) {
      const more = `${text}${text.includes('\n→') ? '' : '\n'}\n→ ${g}`
      if (more.length > room) break
      text = more
    }
    return [clip(text, room), link].filter(Boolean).join('\n\n')
  }
  return [
    link ? `I just launched ${s.name}.` : `I have been building ${s.name}.`,
    s.line,
    works.length ? `What it does today:\n${works.slice(0, 6).map((g) => `• ${g}`).join('\n')}` : '',
    s.tasks ? `It took ${plural(s.tasks, 'task')}. I wrote down what I wanted, and AI agents built it${works.length ? ' and checked it against my words' : ''}.` : '',
    link ? `Try it: ${link}` : '',
    'What should I build next?'
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Where a draft opens for the person to post it themselves. */
export function postUrl(kind: PostKind, words: string, link: string): string {
  const q = encodeURIComponent
  if (kind === 'short') return `https://x.com/intent/post?text=${q(words)}`
  if (kind === 'story') return `https://www.linkedin.com/feed/?shareActive=true&text=${q(words)}`
  return `https://news.ycombinator.com/submitlink?u=${q(link)}&t=${q(words)}`
}

/** A link as typed, made whole; '' when it is not a web address. */
export function cleanLink(typed: string): string {
  const t = typed.trim()
  if (!t) return ''
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.') && !u.username ? u.href : ''
  } catch {
    return ''
  }
}
