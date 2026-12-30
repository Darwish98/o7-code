// The git operations the engine needs. Branches are the durable outcome of a
// run; worktrees are scratch space that is removed afterwards, so nothing
// accumulates on disk (the "worktrees pile up" complaint from the research).
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { APPEND_ONLY, mergeJson, retick, untick } from './mergeRules'
import { detachPackages, linkPackages } from './nodeModules'
import { stopStrays } from './strays'
import { ownBranch } from '../../shared/ownNames'

const exec = promisify(execFile)

async function git(cwd: string, args: string[], timeout = 30_000): Promise<string> {
  const { stdout } = await exec('git', args, { cwd, windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 })
  return stdout.trim()
}

/** Like `git`, but a non-zero exit is a result, not an exception. */
async function gitRaw(
  cwd: string,
  args: string[],
  timeout = 60_000,
  env?: NodeJS.ProcessEnv
): Promise<{ code: number; out: string; err: string }> {
  try {
    const { stdout, stderr } = await exec('git', args, { cwd, windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024, env: env ? { ...process.env, ...env } : undefined })
    return { code: 0, out: stdout.trim(), err: stderr.trim() }
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string; message: string }
    return { code: typeof x.code === 'number' ? x.code : 1, out: (x.stdout ?? '').trim(), err: (x.stderr ?? x.message ?? '').trim() }
  }
}

const turns = new Map<string, Promise<unknown>>()

/**
 * One at a time in each repository, for whatever adds, removes or lists its worktrees, and for whatever moves the
 * branch the person has checked out (a landing, o7 Code saving the plan). Git reads the records of all worktrees
 * each time, and fails on one that another git is still writing: agents starting together would trip.
 * Not to be nested: the inner one would wait for the outer one forever.
 */
export function inTurn<T>(repo: string, work: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? path.resolve(repo).toLowerCase() : path.resolve(repo)
  const mine = (turns.get(key) ?? Promise.resolve()).then(work, work)
  turns.set(key, mine)
  const done = (): void => void (turns.get(key) === mine && turns.delete(key))
  mine.then(done, done)
  return mine
}

export async function isRepoWithCommit(cwd: string): Promise<boolean> {
  try {
    await git(cwd, ['rev-parse', '--verify', 'HEAD'])
    return true
  } catch {
    return false
  }
}

/** Branch and worktree names must be safe as both git refs and directory names. */
export function safeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x'
}

export interface Worktree {
  path: string
  /** Empty for a detached scratch copy: those hold no work worth keeping. */
  branch: string
  detached?: boolean
  /** A link to the repo's dependencies that must be unlinked, never deleted through. */
  depsLink?: string
}

// A fresh worktree has none of the untracked files a project needs to run its
// tests. Node projects are the common case, so link the repo's packages in.
function linkDependencies(repo: string, wt: string): string | undefined {
  const source = path.join(repo, 'node_modules')
  const link = path.join(wt, 'node_modules')
  try {
    if (!fs.existsSync(source) || fs.existsSync(link)) return undefined
    linkPackages(link, source, repo)
    return link
  } catch {
    return undefined
  }
}

/** Never let `git worktree remove` recurse through a link into the real dependencies. */
function unlinkDependencies(link: string | undefined): void {
  if (!link) return
  try {
    detachPackages(link)
  } catch {
    /* already gone */
  }
}

/** The pathspec that keeps a linked or generated node_modules out of commits. */
const NO_DEPS = [':(exclude)node_modules']

/** `NO_DEPS`, unless the project already ignores node_modules. Naming an ignored
 *  path in a pathspec makes `git add` fail outright ("The following paths are
 *  ignored by one of your .gitignore files"), and an ignored directory is kept
 *  out of the commit anyway. A linked node_modules the project does not ignore
 *  (a symlink is not matched by a `node_modules/` rule) still gets excluded. */
async function depsSpec(cwd: string): Promise<string[]> {
  const r = await gitRaw(cwd, ['check-ignore', '-q', 'node_modules'])
  return r.code === 0 ? [] : NO_DEPS
}

/** New branch `branch` from `base`, checked out in a fresh directory. */
export async function createWorktree(repo: string, root: string, name: string, base: string): Promise<Worktree> {
  const dir = path.join(root, name)
  const branch = ownBranch(name)
  fs.mkdirSync(root, { recursive: true })
  await inTurn(repo, () => git(repo, ['worktree', 'add', '-b', branch, dir, base], 60_000))
  return { path: dir, branch, depsLink: linkDependencies(repo, dir) }
}

/** A throwaway checkout of `rev` (a branch or a commit). No branch is created. */
export async function createDetachedWorktree(repo: string, root: string, name: string, rev: string): Promise<Worktree> {
  const dir = path.join(root, name)
  fs.mkdirSync(root, { recursive: true })
  await inTurn(repo, async () => {
    // A resumed run reuses these deterministic scratch names; a killed app may have
    // left the old directory behind. It only ever held a throwaway copy, so clear it.
    if (fs.existsSync(dir)) {
      // It may link a node_modules (the dependency stage does). `git worktree remove`
      // and a recursive delete both follow such a link on Windows and delete the
      // TARGET's files, so unlink it first, always.
      unlinkDependencies(path.join(dir, 'node_modules'))
      await git(repo, ['worktree', 'remove', '--force', dir]).catch(() => undefined)
      fs.rmSync(dir, { recursive: true, force: true })
    }
    await git(repo, ['worktree', 'prune']).catch(() => undefined)
    await git(repo, ['worktree', 'add', '--detach', dir, rev], 60_000)
  })
  return { path: dir, branch: '', detached: true, depsLink: linkDependencies(repo, dir) }
}

/** Checks an existing branch out into `wt.path` again (resuming a run whose
 *  scratch directory was removed, or lost when the app was killed). */
export async function attachWorktree(repo: string, wt: Worktree): Promise<void> {
  fs.mkdirSync(path.dirname(wt.path), { recursive: true })
  await inTurn(repo, async () => {
    // A hard kill leaves registrations for directories that no longer exist;
    // git refuses to reuse the branch until they are pruned.
    await git(repo, ['worktree', 'prune']).catch(() => undefined)
    await git(repo, ['worktree', 'add', wt.path, wt.branch], 60_000)
  })
}

export interface SweepResult {
  /** Directories whose work was committed to its branch and which were removed. */
  removed: string[]
  /** Directories a run may still resume in. */
  kept: string[]
  /** Not touched: not a git worktree, or its repository is gone. */
  skipped: string[]
}

/**
 * Removes scratch worktrees nothing will use again. A run that ends normally
 * cleans up after itself; a killed app cannot, so its directories pile up. Any
 * uncommitted work is committed to the worktree's branch first, so removing the
 * directory never loses anything. Directories that are not recognisably a git
 * worktree are left alone rather than deleted.
 */
export async function sweepWorktrees(root: string, keep: (dirName: string) => boolean): Promise<SweepResult> {
  const out: SweepResult = { removed: [], kept: [], skipped: [] }
  if (!fs.existsSync(root)) return out
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    if (keep(entry.name)) {
      out.kept.push(dir)
      continue
    }
    try {
      const common = path.resolve(dir, await git(dir, ['rev-parse', '--git-common-dir']))
      if (path.basename(common) !== '.git') throw new Error('not a plain repository')
      const repo = path.dirname(common)
      // Only a branch an agent made keeps its work; a detached scratch copy (a
      // merge or a source checkout) has no branch to commit to.
      const detached = (await currentBranch(dir).catch(() => '')) === ''
      if (!detached) {
        await dropUnfinishedMerge(dir)
        await commitAll(dir, 'o7: work recovered after the app closed unexpectedly').catch(() => false)
      }
      // The copy may still link the project's node_modules. Unlink it before
      // removal so nothing can recurse into the real dependencies.
      await removeWorktree(repo, { path: dir, branch: '', detached, depsLink: path.join(dir, 'node_modules') })
      if (fs.existsSync(dir)) out.skipped.push(dir)
      else out.removed.push(dir)
    } catch {
      out.skipped.push(dir)
    }
  }
  return out
}

/**
 * Removes the scratch copies of some runs, named by the start of their run ids. Ones whose
 * project folder is gone cannot be removed through git, so their directories are deleted,
 * after unlinking any shared node_modules so nothing reaches the real dependencies.
 */
export async function removeRunCopies(root: string, runIds: readonly string[]): Promise<number> {
  const ours = (name: string): boolean => runIds.some((id) => name.startsWith(`${id.slice(0, 8)}-`))
  const swept = await sweepWorktrees(root, (name) => !ours(name))
  for (const dir of swept.skipped) {
    if (!ours(path.basename(dir))) continue
    unlinkDependencies(path.join(dir, 'node_modules'))
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
  }
  return swept.removed.length + swept.skipped.filter((d) => ours(path.basename(d)) && !fs.existsSync(d)).length
}

export async function identityArgs(cwd: string): Promise<string[]> {
  const have = async (key: string): Promise<boolean> => {
    try {
      return Boolean(await git(cwd, ['config', key]))
    } catch {
      return false
    }
  }
  // Only fill in what the user has not configured; never override their identity.
  return [
    ...((await have('user.name')) ? [] : ['-c', 'user.name=o7 Code']),
    ...((await have('user.email')) ? [] : ['-c', 'user.email=o7code@localhost'])
  ]
}

/** Commits whatever the agent left in the tree. Returns true if a commit was made. */
export async function commitAll(cwd: string, message: string): Promise<boolean> {
  const deps = await depsSpec(cwd)
  await git(cwd, ['add', '-A', '--', '.', ...deps])
  const dirty = await git(cwd, ['status', '--porcelain', '--', '.', ...deps])
  if (!dirty) return false
  await git(cwd, [...(await identityArgs(cwd)), 'commit', '-q', '-m', message])
  return true
}

/** Removes the working directory but keeps the branch and its commits. */
export async function removeWorktree(repo: string, wt: Worktree): Promise<void> {
  // A dev server an agent left running holds the directory open and keeps its port: stop it first.
  await stopStrays(wt.path, repo)
  unlinkDependencies(wt.depsLink)
  // The dependency stage may have linked a node_modules after creation; whatever
  // is linked must be unlinked, never removed through.
  unlinkDependencies(path.join(wt.path, 'node_modules'))
  await inTurn(repo, async () => {
    try {
      await git(repo, ['worktree', 'remove', '--force', wt.path], 60_000)
    } catch {
      // Already gone, or held open by a lingering process; prune what we can.
      await git(repo, ['worktree', 'prune']).catch(() => undefined)
    }
  })
}

export async function refExists(repo: string, ref: string): Promise<boolean> {
  return (await gitRaw(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).code === 0
}

export async function tip(repo: string, ref: string): Promise<string> {
  return git(repo, ['rev-parse', `${ref}^{commit}`])
}

export async function head(cwd: string): Promise<string> {
  return git(cwd, ['rev-parse', 'HEAD'])
}

export async function unmergedPaths(cwd: string): Promise<string[]> {
  const out = await git(cwd, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')
  return out.split('\n').map((l) => l.trim()).filter(Boolean)
}

/** A file's text at one side of a conflict (1 base, 2 ours, 3 theirs), exactly as committed. Null when that side has none. */
async function stage(cwd: string, n: 1 | 2 | 3, file: string): Promise<string | null> {
  try {
    const { stdout } = await exec('git', ['show', `:${n}:${file}`], { cwd, windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 })
    return stdout
  } catch {
    return null
  }
}

/** Git's own three-way merge of three texts. Null when they conflict; with `union`, both sides' lines are kept. */
async function mergeTexts(base: string, ours: string, theirs: string, union = false): Promise<string | null> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-merge-'))
  try {
    for (const [name, text] of [['ours', ours], ['base', base], ['theirs', theirs]] as const) fs.writeFileSync(path.join(dir, name), text)
    const { stdout } = await exec('git', ['merge-file', '-p', ...(union ? ['--union'] : []), 'ours', 'base', 'theirs'], { cwd: dir, windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 })
    return stdout
  } catch {
    return null
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Settles one conflicted file where the answer is certain (mergeRules.ts), and stages it. */
async function settleByRule(cwd: string, file: string): Promise<boolean> {
  const name = path.posix.basename(file)
  const list = APPEND_ONLY.includes(file) || name === '.gitignore'
  const plan = /(^|\/)PLAN\.md$/i.test(file)
  if (!list && !plan && !name.endsWith('.json')) return false
  const [base, ours, theirs] = await Promise.all([stage(cwd, 1, file), stage(cwd, 2, file), stage(cwd, 3, file)])
  if (ours === null || theirs === null) return false
  let text: string | null
  if (list) text = await mergeTexts(base ?? '', ours, theirs, true)
  else if (plan) {
    const merged = base === null ? null : await mergeTexts(untick(base), untick(ours), untick(theirs))
    text = merged === null ? null : retick(merged, base!, ours, theirs)
  } else text = mergeJson(file, base, ours, theirs)
  if (text === null) return false
  fs.writeFileSync(path.join(cwd, file), text)
  return (await gitRaw(cwd, ['add', '--', file])).code === 0
}

let conflictStyle: Promise<string> | undefined
/** The conflict style that shows what both sides started from, as tightly as this git can (zdiff3 came in 2.35). */
const styleArg = (): Promise<string> =>
  (conflictStyle ??= gitRaw(process.cwd(), ['--version']).then(({ out }) => {
    const [, major, minor] = /(\d+)\.(\d+)/.exec(out) ?? []
    return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 35) ? 'zdiff3' : 'diff3'
  }))

/** Git remembers how a conflict was settled (rerere), so the same one is never settled, or paid for, twice. */
const REMEMBER = ['-c', 'rerere.enabled=true', '-c', 'rerere.autoupdate=true']

export type MergeOutcome = { ok: true; /** Files that conflicted and were settled without an agent. */ settled: string[] } | { ok: false; conflicts: string[]; settled: string[]; message: string }

/** A real merge commit (never a fast-forward), so landing is one revertable step. `forget`: do not reuse remembered resolutions. */
export async function mergeNoFf(cwd: string, source: string, message?: string, o: { forget?: boolean } = {}): Promise<MergeOutcome> {
  const before = await head(cwd)
  // A message given here is kept through a conflict: git saves it for the commit that concludes the merge.
  const r = await gitRaw(cwd, [
    ...(await identityArgs(cwd)), ...(o.forget ? ['-c', 'rerere.enabled=false'] : REMEMBER), '-c', `merge.conflictStyle=${await styleArg()}`,
    'merge', '--no-ff', '--no-edit', ...(message ? ['-m', message] : []), source
  ])
  if (r.code === 0) return { ok: true, settled: [] }
  // A failure that left no merge in progress is not a conflict (unrelated histories, a bad ref...).
  if (!(await mergeInProgress(cwd)) || (await head(cwd)) !== before) throw new Error(r.err || r.out || 'git merge failed')
  const all = await unmergedPaths(cwd)
  for (const file of all) await settleByRule(cwd, file)
  const conflicts = await unmergedPaths(cwd)
  const settled = all.filter((f) => !conflicts.includes(f))
  if (conflicts.length === 0) {
    await concludeMerge(cwd)
    return { ok: true, settled }
  }
  return { ok: false, conflicts, settled, message: r.out }
}

/** True while a merge waits to be finished in this checkout. */
export async function mergeInProgress(cwd: string): Promise<boolean> {
  return (await gitRaw(cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0
}

export async function abortMerge(cwd: string): Promise<void> {
  await gitRaw(cwd, ['merge', '--abort'])
}

const MARKER = /^(<{7}|\|{7}|>{7})( |\r?$)/m

/** Of these files, the ones that still hold conflict markers. Only a marker counts: stray spaces are not a conflict. */
export function withMarkers(cwd: string, files: readonly string[]): string[] {
  return files.filter((f) => {
    try {
      return MARKER.test(fs.readFileSync(path.join(cwd, f), 'utf8'))
    } catch {
      return false // deleted: nothing left to mark
    }
  })
}

/**
 * What is still in conflict after someone worked on it. `marked` are the files git had put markers in: one whose markers
 * are gone was settled, staged or not, so it is staged here. One that never had any (deleted on one side, a picture) is
 * settled only once it was staged. What was settled is remembered for the next time.
 */
export async function stillConflicted(cwd: string, files: readonly string[], marked: readonly string[]): Promise<string[]> {
  const open = withMarkers(cwd, files)
  for (const f of await unmergedPaths(cwd)) if (marked.includes(f) && !open.includes(f)) await gitRaw(cwd, ['add', '-A', '--', f])
  await gitRaw(cwd, ['-c', 'rerere.enabled=true', 'rerere'])
  return [...new Set([...(await unmergedPaths(cwd)), ...open])].sort()
}

/** Commits a merge whose conflicts are all settled, with whatever else was changed. False when no merge is in progress. */
export async function finishMerge(cwd: string): Promise<boolean> {
  if (!(await mergeInProgress(cwd))) return false
  await git(cwd, ['add', '-A', '--', '.', ...(await depsSpec(cwd))])
  await concludeMerge(cwd)
  return true
}

/** An unfinished merge nobody will finish: undone, so its markers can never be committed as if they were work. */
export async function dropUnfinishedMerge(cwd: string): Promise<boolean> {
  if (!(await mergeInProgress(cwd))) return false
  await abortMerge(cwd)
  return true
}

/** Finishes a merge whose conflicts have been resolved and staged. */
export async function concludeMerge(cwd: string): Promise<void> {
  await git(cwd, [...(await identityArgs(cwd)), 'commit', '--no-edit', '-q'])
}

/** True when everything on `ancestor` is already in `ref`. */
export async function contains(repo: string, ref: string, ancestor: string): Promise<boolean> {
  return (await gitRaw(repo, ['merge-base', '--is-ancestor', ancestor, ref])).code === 0
}

/** Files that differ between two commits. */
export async function changedBetween(repo: string, a: string, b: string): Promise<string[]> {
  return (await git(repo, ['diff', '--name-only', '--no-renames', a, b])).split('\n').filter(Boolean)
}

/** What a branch's own commits say they did, newest last, for whoever has to combine it with another. */
export async function storyOf(repo: string, from: string, to: string, files: readonly string[] = [], max = 3_000): Promise<string> {
  const out = await git(repo, ['log', '--first-parent', '--reverse', '-n', '30', '--format=- %s%n%b', `${from}..${to}`, ...(files.length ? ['--', ...files] : [])]).catch(() => '')
  const text = out.replace(/\n{2,}/g, '\n').trim()
  return text.length > max ? `${text.slice(0, max)}\n…` : text
}

export async function mergeBase(repo: string, a: string, b: string): Promise<string> {
  return git(repo, ['merge-base', a, b])
}

/** What `cwd` has checked out as one merge commit of `source` into `base`, whatever steps led to it. Only an object: nothing moves. */
export async function sealed(cwd: string, base: string, source: string, message: string): Promise<string> {
  const tree = await git(cwd, ['rev-parse', 'HEAD^{tree}'])
  return git(cwd, [...(await identityArgs(cwd)), 'commit-tree', tree, '-p', base, '-p', source, '-m', message])
}

/** The same, and checks it out there. */
export async function sealMerge(cwd: string, base: string, source: string, message: string): Promise<string> {
  const sha = await sealed(cwd, base, source, message)
  await git(cwd, ['reset', '-q', '--soft', sha])
  return sha
}

/** The files a branch that has just landed brought into the base: what its merge commit changed. */
export async function landedFiles(repo: string, branch: string): Promise<string[]> {
  const merge = (await git(repo, ['log', '--all', '--merges', '-n', '40', '--format=%H %P'])).split('\n').map((l) => l.split(' '))
  const at = await git(repo, ['rev-parse', '--verify', `refs/heads/${branch}`])
  const hit = merge.find((m) => m[2] === at)
  return hit ? changedBetween(repo, hit[1], hit[0]) : []
}

/** Puts tracked files back to what is committed. Only for scratch copies. */
export async function discardEdits(cwd: string): Promise<void> {
  await gitRaw(cwd, ['reset', '-q', '--hard'])
}

export async function messageOf(repo: string, sha: string): Promise<string> {
  return git(repo, ['log', '-1', '--format=%B', sha])
}

// --- merged results worth keeping ---------------------------------------------------
//
// A merge an agent was paid to settle is kept under a ref of o7 Code's own (no branch list shows it), so landing
// the same branch again starts from it instead of paying for it again.

// Not renamed with the app: what was kept under the old name must still be found.
const keptRef = (branch: string): string => `refs/agentship/merged/${branch}`

export async function keepMerge(repo: string, branch: string, sha: string): Promise<void> {
  await gitRaw(repo, ['update-ref', keptRef(branch), sha])
}

export async function dropKeptMerge(repo: string, branch: string): Promise<void> {
  await gitRaw(repo, ['update-ref', '-d', keptRef(branch)])
}

/** The kept merge of this branch as it is now, and the base it was made on. Null when there is none, or the branch has moved on. */
export async function keptMerge(repo: string, branch: string): Promise<{ sha: string; base: string } | null> {
  const r = await gitRaw(repo, ['rev-list', '--parents', '-n', '1', keptRef(branch)])
  if (r.code !== 0) return null
  const [sha, base, source] = r.out.split(' ')
  return source && source === (await tip(repo, `refs/heads/${branch}`).catch(() => '')) ? { sha, base } : null
}

/** A tree without the plan's own documents: they change while work lands, and no test reads them. */
export async function treeWithoutPlan(repo: string, tree: string): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-idx-'))
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') }
  try {
    if ((await gitRaw(repo, ['read-tree', tree], 60_000, env)).code !== 0) return tree
    await gitRaw(repo, ['rm', '-r', '-f', '-q', '--cached', '--ignore-unmatch', '--', 'planning'], 60_000, env)
    const w = await gitRaw(repo, ['write-tree'], 60_000, env)
    return w.code === 0 && w.out ? w.out : tree
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Uncommitted files in a checkout (`path` as git prints it), untracked ones included. */
export async function uncommitted(cwd: string): Promise<string[]> {
  const { stdout } = await exec('git', ['status', '--porcelain', '-z', '--no-renames', '-uall'], { cwd, windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 })
  return stdout.split('\0').filter(Boolean).map((l) => l.slice(3))
}

export async function isClean(cwd: string): Promise<boolean> {
  return (await git(cwd, ['status', '--porcelain', '--untracked-files=no'])) === ''
}

/** Where `branch` is checked out right now (the main checkout or any worktree), if anywhere. */
export async function worktreeHolding(repo: string, branch: string): Promise<string | null> {
  const out = await inTurn(repo, () => git(repo, ['worktree', 'list', '--porcelain'])).catch(() => '')
  let current = ''
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) current = line.slice('worktree '.length).trim()
    else if (line.trim() === `branch refs/heads/${branch}`) return current
  }
  return null
}

/** Moves a checked-out branch forward. Fails, harmlessly, if it is not a fast-forward. */
export async function fastForward(cwd: string, sha: string): Promise<boolean> {
  return (await gitRaw(cwd, ['merge', '--ff-only', sha])).code === 0
}

/** Moves a branch that is checked out nowhere. Fails if it moved since `oldSha`. */
export async function updateBranch(repo: string, branch: string, sha: string, oldSha: string): Promise<boolean> {
  return (await gitRaw(repo, ['update-ref', `refs/heads/${branch}`, sha, oldSha])).code === 0
}

// --- turning a session's uncommitted work into something landable -----------------
//
// Everything here reads and writes git objects directly. It never checks
// anything out, never touches the real index, and never rewrites your files:
// the worst a failure can do is leave an unused commit behind.

export async function topLevel(cwd: string): Promise<string> {
  return path.resolve(await git(cwd, ['rev-parse', '--show-toplevel']))
}

/** '' when HEAD is detached. */
export async function currentBranch(cwd: string): Promise<string> {
  const r = await gitRaw(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'])
  return r.code === 0 ? r.out : ''
}

/** The repository a checkout belongs to, so a session's checkout (the main one or a linked worktree) can be matched to a project. */
export async function commonDir(cwd: string): Promise<string> {
  const out = await git(cwd, ['rev-parse', '--git-common-dir'])
  const resolved = path.resolve(cwd, out)
  // Git can print the SAME directory two different ways depending on how it
  // was reached: the main worktree's own git-common-dir is often relative
  // ('.git', resolved against our own path), while a linked worktree's is
  // always absolute and built by git itself - which on Windows can come out
  // as an 8.3 short name (e.g. `RUNNER~1`) even when our own path uses the
  // long form. Canonicalise through the filesystem so both agree; falls back
  // to the un-canonicalised path if that ever fails (a case this had no
  // trouble with before realpath was added).
  let real = resolved
  try {
    real = fs.realpathSync.native(resolved)
  } catch {
    /* keep `resolved` - see above */
  }
  return real.replace(/\\/g, '/').toLowerCase()
}

/** The tree of everything in the working directory (tracked changes and untracked files, ignore rules respected), built in a throwaway index. */
export async function workingTreeId(cwd: string): Promise<string> {
  const top = await topLevel(cwd)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-idx-'))
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') }
  try {
    const add = await gitRaw(top, ['add', '-A', '--', '.', ...(await depsSpec(top))], 120_000, env)
    if (add.code !== 0) throw new Error(add.err || 'git add failed')
    const w = await gitRaw(top, ['write-tree'], 60_000, env)
    if (w.code !== 0) throw new Error(w.err || 'git write-tree failed')
    return w.out
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** True when the working directory is exactly what `commitish` contains. */
export async function workingTreeMatches(cwd: string, commitish: string): Promise<boolean> {
  const [now, want] = await Promise.all([workingTreeId(cwd), git(cwd, ['rev-parse', `${commitish}^{tree}`])])
  return now === want
}

export interface Snapshot {
  sha: string
  parent: string
  /** False when the working directory already equals HEAD: there is nothing to commit. */
  changed: boolean
}

/** A commit of "HEAD plus the working directory". Nothing is moved: it is just an object. */
export async function snapshotCommit(cwd: string, message: string): Promise<Snapshot> {
  const top = await topLevel(cwd)
  const parent = await git(top, ['rev-parse', 'HEAD'])
  const tree = await workingTreeId(top)
  const headTree = await git(top, ['rev-parse', 'HEAD^{tree}'])
  if (tree === headTree) return { sha: parent, parent, changed: false }
  const sha = await git(top, [...(await identityArgs(top)), 'commit-tree', tree, '-p', parent, '-m', message])
  return { sha, parent, changed: true }
}

/**
 * Commits the working directory onto the branch that is checked out, exactly
 * as `git add -A && git commit` would, but without touching the real index
 * first. If files change while this runs, the newer edits simply stay
 * uncommitted; nothing is lost.
 */
export async function commitToCurrentBranch(cwd: string, message: string): Promise<{ branch: string; sha: string }> {
  const top = await topLevel(cwd)
  const branch = await currentBranch(top)
  if (!branch) throw new Error('This checkout is on a detached HEAD, so there is no branch to commit to.')
  const snap = await snapshotCommit(top, message)
  if (!snap.changed) throw new Error('There is nothing to commit.')
  const moved = await gitRaw(top, ['update-ref', `refs/heads/${branch}`, snap.sha, snap.parent])
  if (moved.code !== 0) throw new Error(`${branch} moved while committing; nothing was changed. Try again.`)
  // The branch now contains the files; bring the index in line with it (files untouched).
  await gitRaw(top, ['reset', '-q'])
  return { branch, sha: snap.sha }
}

/** A new branch pointing at `sha`, named uniquely. Returns the name used. */
export async function createBranchAt(repo: string, wanted: string, sha: string): Promise<string> {
  let name = wanted
  for (let i = 2; await refExists(repo, `refs/heads/${name}`); i++) name = `${wanted}-${i}`
  await git(repo, ['branch', name, sha])
  return name
}

/** Deletes a branch this app created itself (never one of yours). */
export async function deleteBranch(repo: string, name: string): Promise<void> {
  await inTurn(repo, () => gitRaw(repo, ['branch', '-D', name]))
}

/** Points the index at HEAD without touching any file. */
export async function resetIndexToHead(cwd: string): Promise<void> {
  await gitRaw(cwd, ['reset', '-q'])
}

/** Files changed and lines added/removed on `branch` relative to `base`. */
export async function diffSummary(
  repo: string,
  base: string,
  branch: string
): Promise<{ files: number; added: number; removed: number }> {
  const out = await git(repo, ['diff', '--numstat', `${base}...${branch}`]).catch(() => '')
  let files = 0
  let added = 0
  let removed = 0
  for (const line of out.split('\n').filter(Boolean)) {
    const [a, r] = line.split('\t')
    files++
    added += Number.parseInt(a, 10) || 0
    removed += Number.parseInt(r, 10) || 0
  }
  return { files, added, removed }
}

/** What `branch` changed relative to `base`, as a stat plus the patch, cut to `max`
 *  characters. For a judge that has to compare attempts without checking them out. */
export async function diffText(repo: string, base: string, branch: string, max = 12_000): Promise<string> {
  const stat = await git(repo, ['diff', '--stat', `${base}...${branch}`]).catch(() => '')
  const patch = await git(repo, ['diff', '--no-color', `${base}...${branch}`]).catch(() => '')
  const body = patch.length > max ? `${patch.slice(0, max)}\n…(patch truncated)` : patch
  return stat ? `${stat}\n\n${body}` : body
}

/** A sensible default test command for a project, or '' when there is none to guess. */
export function detectTestCommand(repo: string): { command: string; source: string } {
  const has = (f: string): boolean => fs.existsSync(path.join(repo, f))
  try {
    if (has('package.json')) {
      const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
      const t = pkg.scripts?.test
      // `npm init` writes a placeholder that always fails.
      if (t && !/no test specified/i.test(t)) return { command: 'npm test', source: 'package.json "test" script' }
    }
  } catch {
    /* unreadable package.json: fall through */
  }
  if (has('Cargo.toml')) return { command: 'cargo test', source: 'Cargo.toml' }
  if (has('go.mod')) return { command: 'go test ./...', source: 'go.mod' }
  if (has('pytest.ini') || has('pyproject.toml')) return { command: 'pytest', source: 'pytest / pyproject.toml' }
  return { command: '', source: '' }
}

/** Conservative on purpose: these end up in git commands and run labels. */
export const BRANCH_NAME = /^[A-Za-z0-9._/@#+-]{1,200}$/
