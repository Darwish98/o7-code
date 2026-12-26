// X-ray: which plan task wrote a line of code. Every landing merge carries an "Agent-Ship-Task: 3"
// trailer, so a line's blame leads to its commit, and that commit's landing merge names the task.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { TASK_TRAILER } from '../plan/planRunner'

const run = (cwd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (err, out) => resolve(err ? '' : String(out)))
  })

const TRAILER = new RegExp(`^${TASK_TRAILER}:\\s*(.+)$`, 'im')
const tasksIn = (message: string): string[] | null => {
  const m = TRAILER.exec(message)
  return m ? [...new Set(m[1].match(/\d+/g) ?? [])] : null
}

/** The commits on the base's own line, merges included: none of them was built on a task's branch. */
const bases = new Map<string, Set<string>>()
async function baseCommits(cwd: string, head: string): Promise<Set<string>> {
  const key = `${cwd}\0${head}`
  if (!bases.has(key)) bases.set(key, new Set((await run(cwd, ['rev-list', '--first-parent', head])).split('\n').filter(Boolean)))
  return bases.get(key)!
}

/**
 * Per commit: the message of the landing that brought it in (or its own, when it names its tasks). Kept for
 * as long as the base does not move. The message is kept, not the tasks, because which task a branch was can
 * be learned later.
 */
const cache = new Map<string, string>()

/** A landing from before task numbers were written: "Merge branch 'agentship/418bef97-build'", looked up by branch. */
const byBranch = (message: string, branches: Record<string, string[]>): string[] | null => {
  const m = /^Merge branch '([^']+)'/m.exec(message)
  return m && branches[m[1]] ? branches[m[1]] : null
}

async function tasksOfCommit(cwd: string, sha: string, head: string, branches: Record<string, string[]>): Promise<string[] | null> {
  const key = `${cwd}\0${head}\0${sha}`
  let message = cache.get(key)
  if (message === undefined) {
    message = await run(cwd, ['log', '-1', '--format=%B', sha])
    // A commit made on the base itself (the project's own, or a plan edit) came in through no landing.
    if (!tasksIn(message)) {
      // The first merge on the way from this commit to the base is the landing that brought it in.
      message = (await baseCommits(cwd, head)).has(sha) ? '' : ((await run(cwd, ['log', '--merges', '--ancestry-path', '--reverse', '--format=%B%x1e', `${sha}..${head}`])).split('\x1e')[0] ?? '')
    }
    cache.set(key, message)
  }
  if (!message) return null
  // Landed by a plan run whose tasks are no longer known: built by Agent Ship, task unknown, which is not "the project's own".
  return tasksIn(message) ?? byBranch(message, branches) ?? (/^Merge branch 'agentship\//m.test(message) ? [] : null)
}

/**
 * For each line asked about, the plan tasks that wrote it as the file stands on disk: null for a line no
 * task wrote (the project's own code, or a change not committed yet).
 */
/** Per file, who last changed each line: read once for as long as neither the file nor the base changes. */
const blames = new Map<string, Map<number, string>>()

export async function tasksForLines(projectPath: string, file: string, lines: readonly number[], branches: Record<string, string[]> = {}): Promise<Record<number, string[] | null>> {
  const out: Record<number, string[] | null> = {}
  const rel = path.relative(projectPath, path.resolve(projectPath, file))
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return out
  const head = (await run(projectPath, ['rev-parse', 'HEAD'])).trim()
  if (!head) return out
  let changed = 0
  try {
    changed = fs.statSync(path.join(projectPath, rel)).mtimeMs
  } catch {
    return out
  }
  const key = [projectPath, head, rel, changed].join('|')
  let shaOf = blames.get(key)
  if (!shaOf) {
    shaOf = new Map<number, string>()
    const blame = await run(projectPath, ['blame', '--porcelain', '--', rel.split(path.sep).join('/')])
    for (const l of blame.split('\n')) {
      const m = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l)
      if (m) shaOf.set(Number(m[2]), m[1])
    }
    if (blames.size > 200) blames.clear()
    blames.set(key, shaOf)
  }
  for (const line of lines) {
    const sha = shaOf.get(line)
    out[line] = !sha || /^0+$/.test(sha) ? null : await tasksOfCommit(projectPath, sha, head, branches)
  }
  return out
}
