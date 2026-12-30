// Names o7 Code gives things outside itself: branches, commits and files in a person's projects. It was called
// Agent Ship until 30 December 2026, so what it made under that name is still known as its own. New things only
// ever get the new name; nothing in a person's project is renamed for them.

const BRANCH = 'o7/'
const OLD_BRANCH = 'agentship/'

/** The branch a piece of work is built on. */
export const ownBranch = (name: string): string => `${BRANCH}${name}`
/** True for a branch this app made, under either name. Only these are ever deleted by it. */
export const isOwnBranch = (branch: string): boolean => branch.startsWith(BRANCH) || branch.startsWith(OLD_BRANCH)

/** The trailer that names the plan tasks a landing merge brings in: git blame on any line leads to it. */
export const TASK_TRAILER = 'O7-Task'
/** Reads the trailer, under either name. */
export const TASK_TRAILER_LINE = /^(?:O7-Task|Agent-Ship-Task):\s*(.+)$/im
/** A landing merge that names no task, only the branch. */
export const OWN_MERGE = /^Merge branch '(?:o7|agentship)\//m

/** The folder in a project that holds its playbooks and how its app is started. */
export const OWN_DIR = '.o7'
export const OLD_DIR = '.agentship'

/**
 * Where one of this app's files lives in a project: `.o7/<rel>`, or `.agentship/<rel>` for a project that already
 * has it there and not in the new place. `has` says whether a path, relative to the project, exists.
 */
export const ownFile = (rel: string, has: (rel: string) => boolean): string => (!has(`${OWN_DIR}/${rel}`) && has(`${OLD_DIR}/${rel}`) ? `${OLD_DIR}/${rel}` : `${OWN_DIR}/${rel}`)
