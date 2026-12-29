// A scratch copy's node_modules: a real folder of its own, whose packages are links into a shared install.
//
// It used to be one link to the shared folder. Then an agent that ran `npm ci` in its copy emptied the folder every
// other task was using (npm clears node_modules through the link), or the person's own. Here the folder belongs to
// the copy: clearing it removes the links and nothing else, and what tools write beside the packages (.vite, .cache)
// stays apart from other copies too.
import fs from 'node:fs'
import path from 'node:path'

const LINK = process.platform === 'win32' ? 'junction' : 'dir'

/** What tools and npm keep in node_modules for one checkout: never shared between copies. */
const OWN = new Set(['.cache', '.vite', '.vite-temp', '.vitest', '.vitest-cache', '.agentship-xray', '.tmp', '.package-lock.json'])

const isLink = (p: string): boolean => {
  try {
    return fs.lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

/**
 * Unlinks every package link in `nm`, so whatever deletes the folder next cannot reach the packages themselves.
 * Deleting through a junction is a real risk on Windows: git does it, and so do some versions of Node.
 */
export function detachPackages(nm: string): void {
  if (isLink(nm)) return fs.unlinkSync(nm)
  let names: string[]
  try {
    names = fs.readdirSync(nm)
  } catch {
    return
  }
  for (const name of names) {
    const p = path.join(nm, name)
    if (isLink(p)) fs.unlinkSync(p)
    else if (name.startsWith('@')) {
      for (const inner of fs.readdirSync(p)) if (isLink(path.join(p, inner))) fs.unlinkSync(path.join(p, inner))
    }
  }
}

/** Removes a scratch copy's node_modules, and only that: never a package it links to. */
export function removePackages(nm: string): void {
  detachPackages(nm)
  fs.rmSync(nm, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
}

/**
 * Makes `nm` a folder of links to the packages installed in `source`. `project` is the checkout `source` belongs to,
 * when it is one: a workspace package it links to inside itself is linked to this copy's own files instead.
 */
export function linkPackages(nm: string, source: string, project?: string): void {
  removePackages(nm)
  fs.mkdirSync(nm, { recursive: true })
  const copy = path.dirname(nm)
  const root = project ? fs.realpathSync(project) : null
  const link = (from: string, to: string): void => {
    let target = from
    if (root && isLink(from)) {
      const real = fs.realpathSync(from)
      const rel = path.relative(root, real)
      // A workspace package: this copy has its own version of it.
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.split(path.sep).includes('node_modules') && fs.existsSync(path.join(copy, rel))) target = path.join(copy, rel)
    }
    fs.symlinkSync(target, to, LINK)
  }
  for (const e of fs.readdirSync(source, { withFileTypes: true })) {
    if (OWN.has(e.name)) continue
    const from = path.join(source, e.name)
    const to = path.join(nm, e.name)
    // The commands' shims point at the package next to them, so a copy of them runs this copy's.
    if (e.name === '.bin') fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
    else if (e.name.startsWith('@') && e.isDirectory()) {
      fs.mkdirSync(to)
      for (const inner of fs.readdirSync(from)) link(path.join(from, inner), path.join(to, inner))
    } else if (e.isDirectory() || e.isSymbolicLink()) link(from, to)
    else fs.copyFileSync(from, to)
  }
}
