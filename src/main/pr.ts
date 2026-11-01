// Landing through a pull request: push the branch and open a PR with GitHub's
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

// --- the whole trip: review, test, merge ----------------------------------------
//
// Agent Ship never passes --admin and never force-pushes, so a repository's branch
// protection decides. A merge GitHub refuses is reported to the person, not worked around.

export type GitHubAccess =
  | { ok: true; defaultBranch: string; methods: MergeMethod[] }
  | { ok: false; code: 'no-remote' | 'no-gh' | 'signed-out' | 'not-github' | 'read-only'; reason: string }

export type MergeMethod = 'merge' | 'squash' | 'rebase'

/** Everything needed before promising a merged PR, and if something is missing, the one thing to fix. */
export async function githubAccess(cwd: string, exec: Exec = realExec): Promise<GitHubAccess> {
  const gh = await exec('gh', ['--version'], cwd)
  if (gh.code !== 0) return { ok: false, code: 'no-gh', reason: 'The GitHub CLI (gh) is not installed. Install it from cli.github.com, then run: gh auth login' }
  const auth = await exec('gh', ['auth', 'status'], cwd)
  if (auth.code !== 0) return { ok: false, code: 'signed-out', reason: 'The GitHub CLI is not signed in. Run: gh auth login' }
  const remote = await exec('git', ['remote', 'get-url', 'origin'], cwd)
  if (remote.code !== 0 || !remote.stdout.trim()) return { ok: false, code: 'no-remote', reason: 'This project has no GitHub repository yet.' }
  const view = await exec('gh', ['repo', 'view', '--json', 'viewerPermission,defaultBranchRef,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed'], cwd)
  if (view.code !== 0) return { ok: false, code: 'not-github', reason: `GitHub does not know this repository (${remote.stdout.trim()}). Check that origin points at a GitHub repository you can reach.` }
  try {
    const v = JSON.parse(view.stdout) as { viewerPermission?: string; defaultBranchRef?: { name?: string }; mergeCommitAllowed?: boolean; squashMergeAllowed?: boolean; rebaseMergeAllowed?: boolean }
    if (!['ADMIN', 'MAINTAIN', 'WRITE'].includes(v.viewerPermission ?? '')) {
      return { ok: false, code: 'read-only', reason: `Your GitHub account can only read this repository (${v.viewerPermission ?? 'no access'}). Ask for write access, or fork it.` }
    }
    const methods: MergeMethod[] = [...(v.mergeCommitAllowed ? (['merge'] as const) : []), ...(v.squashMergeAllowed ? (['squash'] as const) : []), ...(v.rebaseMergeAllowed ? (['rebase'] as const) : [])]
    return { ok: true, defaultBranch: v.defaultBranchRef?.name ?? '', methods }
  } catch {
    return { ok: false, code: 'not-github', reason: 'GitHub answered with something unreadable. Try again.' }
  }
}

// Starts with a letter or digit, so it can never be read as a command-line flag.
const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

/** Only ever on the person's click: a new private repository for a project with no remote. */
export async function createPrivateRepo(cwd: string, name: string, exec: Exec = realExec): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  if (!REPO_NAME.test(name)) return { ok: false, error: 'A repository name starts with a letter or number, and can only have letters, numbers, dots, dashes and underscores.' }
  const r = await exec('gh', ['repo', 'create', name, '--private', '--source', '.', '--remote', 'origin', '--push'], cwd)
  if (r.code !== 0) return { ok: false, error: `GitHub refused: ${(r.stderr || r.stdout).trim().slice(0, 400)}` }
  return { ok: true, url: r.stdout.trim().split(/\s+/).find((w) => w.startsWith('https://')) ?? '' }
}

export type ChecksState = 'none' | 'pending' | 'passed' | 'failed'

interface CheckRow {
  conclusion?: string | null
  status?: string | null
  state?: string | null
}

/** One verdict from GitHub's list of check runs and commit statuses. */
export function checksState(rows: readonly CheckRow[] | undefined): ChecksState {
  if (!rows?.length) return 'none'
  const of = (r: CheckRow): string => (r.conclusion || r.state || r.status || '').toUpperCase()
  if (rows.some((r) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(of(r)))) return 'failed'
  if (rows.every((r) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(of(r)))) return 'passed'
  return 'pending'
}

export interface PrStatus {
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  checks: ChecksState
  headSha: string
  reviewDecision: string
  mergeable: string
}

export async function prStatus(cwd: string, number: number, exec: Exec = realExec): Promise<PrStatus | null> {
  const r = await exec('gh', ['pr', 'view', String(number), '--json', 'state,headRefOid,reviewDecision,mergeable,statusCheckRollup'], cwd)
  if (r.code !== 0) return null
  try {
    const v = JSON.parse(r.stdout) as { state: PrStatus['state']; headRefOid?: string; reviewDecision?: string; mergeable?: string; statusCheckRollup?: CheckRow[] }
    return { state: v.state, headSha: v.headRefOid ?? '', reviewDecision: v.reviewDecision ?? '', mergeable: v.mergeable ?? '', checks: checksState(v.statusCheckRollup) }
  } catch {
    return null
  }
}

export async function commentOnPr(cwd: string, number: number, body: string, exec: Exec = realExec): Promise<void> {
  await exec('gh', ['pr', 'comment', String(number), '--body-file', '-'], cwd, body)
}

/**
 * Merges only the commit that was tested (`--match-head-commit`). A merge commit
 * is preferred because it keeps the branch's history connected to the base.
 */
export async function mergePr(cwd: string, number: number, headSha: string, methods: readonly MergeMethod[], exec: Exec = realExec): Promise<{ ok: true; method: MergeMethod } | { ok: false; error: string }> {
  const method = methods[0]
  if (!method) return { ok: false, error: 'This repository allows no merge method.' }
  const r = await exec('gh', ['pr', 'merge', String(number), `--${method}`, '--match-head-commit', headSha], cwd)
  if (r.code !== 0) return { ok: false, error: (r.stderr || r.stdout).trim().slice(0, 600) }
  return { ok: true, method }
}

/** Why GitHub would not merge, in a person's terms. */
export function mergeBlockedReason(status: PrStatus | null, raw: string): string {
  if (status?.reviewDecision === 'REVIEW_REQUIRED') return 'Needs an approving review on GitHub. GitHub does not let an account approve its own pull request.'
  if (status?.reviewDecision === 'CHANGES_REQUESTED') return 'A reviewer asked for changes on GitHub.'
  if (status?.mergeable === 'CONFLICTING') return 'Conflicts with the base branch on GitHub.'
  return `GitHub would not merge it: ${raw}`
}

/** Where GitHub's base branch is right now, without touching anything local. Empty when it cannot be told. */
export async function remoteTip(cwd: string, base: string, exec: Exec = realExec): Promise<string> {
  const r = await exec('git', ['ls-remote', 'origin', `refs/heads/${base}`], cwd)
  return r.code === 0 ? (r.stdout.trim().split(/\s+/)[0] ?? '') : ''
}

/** The GitHub commit the last sync fetched: what a proof that follows it is really tested on. */
export async function syncedTip(cwd: string, base: string, exec: Exec = realExec): Promise<string> {
  const r = await exec('git', ['rev-parse', `refs/remotes/origin/${base}`], cwd)
  return r.code === 0 ? r.stdout.trim() : ''
}

/** Brings the local base branch up to the remote's. Never moves it over uncommitted work. */
export async function syncBase(cwd: string, base: string, exec: Exec = realExec): Promise<{ ok: true } | { ok: false; error: string }> {
  const fetch = await exec('git', ['fetch', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`], cwd)
  if (fetch.code !== 0) return { ok: false, error: `Could not fetch ${base}: ${fetch.stderr.trim().slice(0, 300)}` }
  const current = (await exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd)).stdout.trim()
  if (current === base) {
    const ff = await exec('git', ['merge', '--ff-only', `refs/remotes/origin/${base}`], cwd)
    if (ff.code === 0) return { ok: true }
    // Local commits GitHub does not have: the approved plan, once a squash has carried its content
    // over, or an edit made during the run. They were never pushed, so replaying them rewrites nothing
    // anyone else has, and what is already upstream drops out. A conflict is undone, not guessed at.
    // No --autostash: a clash on the way back would leave the person's edits in a stash, with no word.
    // A rebase of their own is theirs, so it is never started on top of, or aborted.
    const gitDir = (await exec('git', ['rev-parse', '--absolute-git-dir'], cwd)).stdout.trim()
    if (gitDir && (fs.existsSync(path.join(gitDir, 'rebase-merge')) || fs.existsSync(path.join(gitDir, 'rebase-apply')))) {
      return { ok: false, error: `A rebase is already in progress on ${base}. Finish or abort it, then try again.` }
    }
    const rebase = await exec('git', ['rebase', `refs/remotes/origin/${base}`], cwd)
    if (rebase.code === 0) return { ok: true }
    await exec('git', ['rebase', '--abort'], cwd)
    return { ok: false, error: `${base} could not catch up with GitHub's, so it was left as it was. Reconcile the two, then try again. ${(rebase.stderr || rebase.stdout).trim().slice(0, 200)}` }
  }
  const ff = await exec('git', ['fetch', '.', `refs/remotes/origin/${base}:refs/heads/${base}`], cwd)
  return ff.code === 0 ? { ok: true } : { ok: false, error: `${base} has local commits that GitHub does not. Reconcile them first.` }
}
