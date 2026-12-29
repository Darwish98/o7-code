// Opening a pull request for one finished branch: push it and open a PR with GitHub's
// own CLI (`gh`), so a team's review, CI and branch protection apply instead of
// Agent Ship moving the base branch itself. Agent Ship holds no GitHub token:
// `gh` uses whatever account it is signed in to, as `claude` does.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export interface ExecResult {
  code: number
  stdout: string
  stderr: string
}

/** Runs a program (never through a shell). Injected so tests need neither git remotes nor GitHub. */
export type Exec = (cmd: string, args: string[], cwd: string, input?: string) => Promise<ExecResult>

export const realExec: Exec = (cmd, args, cwd, input) =>
  new Promise((resolve) => {
    const child = execFile(cmd, args, { cwd, windowsHide: true, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      // A non-zero exit carries its number; a program that is not there (ENOENT) does not.
      const raw = (err as { code?: unknown } | null)?.code
      const code = !err ? 0 : typeof raw === 'number' ? raw : 1
      resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : '')) })
    })
    if (input !== undefined) child.stdin?.end(input)
  })

export type PrReadiness = { ok: true; remote: string } | { ok: false; reason: string }

/** Whether a pull request can be opened from here, and if not, the one thing to fix. */
export async function prReadiness(cwd: string, exec: Exec = realExec): Promise<PrReadiness> {
  const remote = await exec('git', ['remote', 'get-url', 'origin'], cwd)
  if (remote.code !== 0 || !remote.stdout.trim()) return { ok: false, reason: 'This repository has no "origin" remote to open a pull request on.' }
  const gh = await exec('gh', ['--version'], cwd)
  if (gh.code !== 0) return { ok: false, reason: 'The GitHub CLI (gh) is not installed. Install it from cli.github.com, then run gh auth login.' }
  const auth = await exec('gh', ['auth', 'status'], cwd)
  if (auth.code !== 0) return { ok: false, reason: 'The GitHub CLI is not signed in. Run gh auth login, then try again.' }
  return { ok: true, remote: remote.stdout.trim() }
}

export type PrResult = { ok: true; url: string; number: number | null; existed: boolean } | { ok: false; error: string }

const prNumber = (url: string): number | null => {
  const m = /\/pull\/(\d+)/.exec(url)
  return m ? Number(m[1]) : null
}

/**
 * Pushes `branch` to origin and opens a pull request into `base`, or returns the
 * one already open for it. Nothing local changes: no checkout, no merge.
 */
export async function openPullRequest(
  o: { cwd: string; branch: string; base: string; title: string; body: string },
  exec: Exec = realExec
): Promise<PrResult> {
  const ready = await prReadiness(o.cwd, exec)
  if (!ready.ok) return { ok: false, error: ready.reason }

  const existing = await exec('gh', ['pr', 'view', o.branch, '--json', 'url,state'], o.cwd)
  if (existing.code === 0) {
    try {
      const v = JSON.parse(existing.stdout) as { url?: string; state?: string }
      if (v.url && v.state === 'OPEN') return { ok: true, url: v.url, number: prNumber(v.url), existed: true }
    } catch {
      /* not a PR we can read: open a new one */
    }
  }

  const push = await exec('git', ['push', '--set-upstream', 'origin', `refs/heads/${o.branch}:refs/heads/${o.branch}`], o.cwd)
  if (push.code !== 0) return { ok: false, error: `Could not push ${o.branch}: ${(push.stderr || push.stdout).trim().slice(0, 600)}` }

  // The body goes over stdin: it can be long, and it never touches a command line.
  const create = await exec('gh', ['pr', 'create', '--base', o.base, '--head', o.branch, '--title', o.title, '--body-file', '-'], o.cwd, o.body)
  if (create.code !== 0) return { ok: false, error: `GitHub refused the pull request: ${(create.stderr || create.stdout).trim().slice(0, 600)}` }
  const url = create.stdout.trim().split(/\s+/).reverse().find((w) => /^https?:\/\//.test(w)) ?? ''
  if (!url) return { ok: false, error: 'gh created something but printed no pull request URL.' }
  return { ok: true, url, number: prNumber(url), existed: false }
}

// --- which branches have a pull request (so their cards can say so) -------------

export interface PrRecord {
  projectId: string
  branch: string
  url: string
  number: number | null
  at: number
}

const file = (dir: string): string => path.join(dir, 'prs.json')

export function loadPrs(dir: string): PrRecord[] {
  try {
    const list = JSON.parse(fs.readFileSync(file(dir), 'utf8')) as unknown
    return Array.isArray(list) ? (list.filter((r) => r && typeof r === 'object' && typeof (r as PrRecord).url === 'string') as PrRecord[]) : []
  } catch {
    return []
  }
}

export function recordPr(dir: string, rec: PrRecord): PrRecord[] {
  const list = [...loadPrs(dir).filter((r) => !(r.projectId === rec.projectId && r.branch === rec.branch)), rec].slice(-500)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file(dir)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2))
  fs.renameSync(tmp, file(dir))
  return list
}

// --- a repository for a project that has none -------------------------------------

// Starts with a letter or digit, so it can never be read as a command-line flag.
const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

/** Only ever on the person's click: a new private repository for a project with no remote. */
export async function createPrivateRepo(cwd: string, name: string, exec: Exec = realExec): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  if (!REPO_NAME.test(name)) return { ok: false, error: 'A repository name starts with a letter or number, and can only have letters, numbers, dots, dashes and underscores.' }
  const r = await exec('gh', ['repo', 'create', name, '--private', '--source', '.', '--remote', 'origin', '--push'], cwd)
  if (r.code !== 0) return { ok: false, error: `GitHub refused: ${(r.stderr || r.stdout).trim().slice(0, 400)}` }
  return { ok: true, url: r.stdout.trim().split(/\s+/).find((w) => w.startsWith('https://')) ?? '' }
}
