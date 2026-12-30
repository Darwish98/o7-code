// Git state for a room/agent: which branch it sits on, and whether it is
// carrying work that hasn't reached the main branch yet (the "envelope").
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { OLD_DIR, OWN_DIR } from '../../shared/ownNames'

const run = promisify(execFile)

export interface GitState {
  /** Whether the path is inside a git work tree at all. */
  isRepo: boolean
  branch: string
  /** Short id of the commit HEAD points at. */
  head: string
  /** Base branch this repo merges into ("main" / "master"). */
  baseBranch: string
  /** Commits on this branch that the base branch doesn't have. */
  ahead: number
  /** Uncommitted/untracked files in the work tree. */
  dirtyFiles: number
  /** True when there is unmerged work worth collecting - drives the envelope. */
  hasUnmergedWork: boolean
}

const EMPTY: GitState = {
  isRepo: false,
  branch: '',
  head: '',
  baseBranch: '',
  ahead: 0,
  dirtyFiles: 0,
  hasUnmergedWork: false
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, windowsHide: true, timeout: 5000 })
  return stdout.trim()
}

async function resolveBaseBranch(cwd: string): Promise<string> {
  // One call for both names; the base is a local branch.
  const found = (await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/main', 'refs/heads/master']).catch(() => '')).split('\n')
  if (found.includes('main')) return 'main'
  if (found.includes('master')) return 'master'
  return ''
}

export async function gitState(cwd: string): Promise<GitState> {
  if (!cwd) return EMPTY
  // Polled for every project: as few git processes as possible (each one costs on Windows). One status call says
  // whether it is a repository, the branch, the commit and the changed files.
  let raw: string
  try {
    // `.o7/` (once `.agentship/`) is where o7 Code keeps this project's flows; it is not work in progress.
    raw = await git(cwd, ['status', '--porcelain=v2', '--branch', '--', '.', `:(exclude)${OWN_DIR}`, `:(exclude)${OLD_DIR}`])
  } catch {
    return EMPTY
  }
  const lines = raw.split('\n').filter(Boolean)
  const header = (key: string): string => lines.find((l) => l.startsWith(`# branch.${key} `))?.slice(`# branch.${key} `.length) ?? ''
  const oid = header('oid')
  const named = header('head')
  const branch = named === '(detached)' ? 'HEAD' : named
  const head = /^[0-9a-f]{7,}$/.test(oid) ? oid.slice(0, 7) : ''
  const dirtyFiles = lines.filter((l) => !l.startsWith('#')).length
  const baseBranch = await resolveBaseBranch(cwd)

  let ahead = 0
  if (baseBranch && branch && branch !== baseBranch && head) {
    const count = await git(cwd, ['rev-list', '--count', `${baseBranch}..HEAD`]).catch(() => '0')
    ahead = Number.parseInt(count, 10) || 0
  }

  return {
    isRepo: true,
    branch,
    head,
    baseBranch,
    ahead,
    dirtyFiles,
    hasUnmergedWork: ahead > 0 || dirtyFiles > 0
  }
}

/** Branches other than the base branch that hold commits the base lacks -
 *  what the orchestrator offers to merge. */
export interface BranchInfo {
  branch: string
  ahead: number
  /** Unix ms of the newest commit on the branch. */
  lastCommitAt: number
  subject: string
}

export async function unmergedBranches(cwd: string): Promise<BranchInfo[]> {
  const base = await resolveBaseBranch(cwd)
  if (!base) return []

  // Every branch and how far it is ahead, in one call (git 2.41 and later); older git counts branch by branch.
  const fast = await git(cwd, ['for-each-ref', `--format=%(refname:short)%09%(committerdate:unix)%09%(ahead-behind:${base})%09%(subject)`, 'refs/heads']).catch(() => null)
  const raw = fast ?? (await git(cwd, ['for-each-ref', '--format=%(refname:short)%09%(committerdate:unix)%09%(subject)', 'refs/heads']).catch(() => ''))

  const out: BranchInfo[] = []
  for (const line of raw.split('\n').filter(Boolean)) {
    const parts = line.split('\t')
    const [branch, unix] = parts
    if (!branch || branch === base) continue
    let ahead: number
    let subject: string[]
    if (fast !== null) {
      ahead = Number.parseInt((parts[2] ?? '').split(' ')[0], 10) || 0
      subject = parts.slice(3)
    } else {
      ahead = Number.parseInt(await git(cwd, ['rev-list', '--count', `${base}..${branch}`]).catch(() => '0'), 10) || 0
      subject = parts.slice(2)
    }
    if (ahead > 0) out.push({ branch, ahead, lastCommitAt: (Number.parseInt(unix, 10) || 0) * 1000, subject: subject.join('\t') })
  }
  return out.sort((a, b) => b.lastCommitAt - a.lastCommitAt)
}
