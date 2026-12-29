// Getting a folder ready to be a project: what state it is in, and turning a
// folder with no git into a repository with a first commit, so a brand new idea
// can start from an empty directory. It never touches a folder already in a repo.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { identityArgs, inTurn } from '../engine/gitops'
import { realExec, type Exec } from '../plan/pr'

export interface ProjectState {
  /** The folder is inside a git repository. */
  inRepo: boolean
  /** That repository has at least one commit (the engine needs one). */
  hasCommit: boolean
  /** Nothing to work on yet: no files beyond a README, a licence and dotfiles. */
  empty: boolean
}

export type InitResult = { ok: true; created: boolean } | { ok: false; error: string }

/** Secrets and build output never reach the first commit, whatever is in the folder. */
const GITIGNORE = `# Dependencies and build output
node_modules/
dist/
build/
out/
target/
__pycache__/
.venv/
venv/

# Secrets
.env
.env.*
!.env.example
!.env.sample
!.env.template
*.pem
*.key
*.p12
*.pfx
id_rsa
id_ed25519
id_ecdsa
credentials.json
.npmrc
.netrc

# Machine files
.DS_Store
Thumbs.db
*.log
`

const SECRET_FILE = /(^|\/)(\.env(\.(?!(example|sample|template)$)[^/]*)?|[^/]*\.(pem|key|p12|pfx)|id_(rsa|ed25519|ecdsa)|credentials\.json|\.npmrc|\.netrc)$/i

/** Exported for tests. */
export const isSecretFile = (file: string): boolean => SECRET_FILE.test(file.replace(/\\/g, '/'))

const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

/** Whole-disk or whole-account folders are never turned into a repository. */
function tooBroad(dir: string): boolean {
  const full = path.resolve(dir)
  return same(full, path.parse(full).root) || same(full, os.homedir())
}

function isEmptyFolder(dir: string): boolean {
  try {
    return fs.readdirSync(dir).every((name) => name.startsWith('.') || /^(readme|license|licence)(\..*)?$/i.test(name))
  } catch {
    return false
  }
}

export async function inspectProject(dir: string, exec: Exec = realExec): Promise<ProjectState> {
  const top = await exec('git', ['rev-parse', '--show-toplevel'], dir)
  const inRepo = top.code === 0
  const hasCommit = inRepo && (await exec('git', ['rev-parse', '--verify', 'HEAD'], dir)).code === 0
  return { inRepo, hasCommit, empty: isEmptyFolder(dir) }
}

/**
 * The folder to add as the project: the top of the repository `dir` is inside, since runs work on the
 * whole repository and plans live at its top. `dir` itself when it is the top, or not in one.
 */
/** True when two paths are the same folder, however each is written. */
const sameFolder = (a: string, b: string): boolean => {
  try {
    return fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase()
  } catch {
    return false
  }
}

export async function projectRoot(dir: string, exec: Exec = realExec): Promise<string> {
  const top = await exec('git', ['rev-parse', '--show-toplevel'], dir)
  if (top.code !== 0 || !top.stdout.trim()) return path.resolve(dir)
  const root = path.resolve(top.stdout.trim())
  // The folder itself is the root: keep it as it was given. Git writes it its own way (a long name for a short
  // Windows one, a real path for a link), and the project should be known by the path the person chose.
  return sameFolder(root, dir) ? path.resolve(dir) : root
}

/** Commits just these paths, taking turns with whatever else moves this checkout's branch (a landing). */
export function commitPaths(dir: string, paths: string[], message: string, exec: Exec = realExec): Promise<{ ok: boolean; error?: string }> {
  return inTurn(dir, () => commitNow(dir, paths, message, exec))
}

async function commitNow(dir: string, paths: string[], message: string, exec: Exec): Promise<{ ok: boolean; error?: string }> {
  const add = await exec('git', ['add', '--', ...paths], dir)
  if (add.code !== 0) return { ok: false, error: add.stderr.trim() }
  const staged = await exec('git', ['diff', '--cached', '--quiet', '--', ...paths], dir)
  if (staged.code === 0) return { ok: true }
  // Limited to these paths, so anything else the person has staged stays out of it.
  const done = await exec('git', [...(await identityArgs(dir)), 'commit', '-m', message, '--', ...paths], dir)
  return done.code === 0 ? { ok: true } : { ok: false, error: (done.stderr || done.stdout).trim().slice(0, 400) }
}

/** Makes `dir` a repository with a first commit, unless it is one already. */
export async function initRepo(dir: string, exec: Exec = realExec): Promise<InitResult> {
  const state = await inspectProject(dir, exec)
  if (state.inRepo) return { ok: true, created: false }
  if (tooBroad(dir)) return { ok: false, error: `${dir} is too broad to make a repository of. Pick or create a project folder inside it.` }

  const init = await exec('git', ['init', '-b', 'main'], dir)
  if (init.code !== 0) return { ok: false, error: `Could not start a repository here: ${init.stderr.trim().slice(0, 300)}` }
  try {
    const ignore = path.join(dir, '.gitignore')
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, GITIGNORE)
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
  const add = await exec('git', ['add', '-A'], dir)
  if (add.code !== 0) return { ok: false, error: `Could not add the folder's files: ${add.stderr.trim().slice(0, 300)}` }
  // A .gitignore already in the folder may not cover them, so look at what was actually staged.
  const staged = await exec('git', ['diff', '--cached', '--name-only', '-z'], dir)
  const secrets = staged.stdout.split('\0').filter(isSecretFile)
  if (secrets.length) {
    const unstaged = await exec('git', ['rm', '--cached', '-q', '--', ...secrets], dir)
    if (unstaged.code !== 0) return { ok: false, error: `Could not keep ${secrets.join(', ')} out of the first commit, so nothing was committed. ${unstaged.stderr.trim().slice(0, 200)}` }
    fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), `${secrets.join('\n')}\n`)
  }
  const commit = await exec('git', [...(await identityArgs(dir)), 'commit', '-m', 'Initial commit'], dir)
  if (commit.code !== 0) return { ok: false, error: `Could not make the first commit: ${(commit.stderr || commit.stdout).trim().slice(0, 300)}` }
  return { ok: true, created: true }
}
