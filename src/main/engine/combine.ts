// Combining a branch with the branch it lands on, in a scratch copy: git's own merge first, then the rules that need no
// agent (mergeRules.ts, and what git remembers from last time), and only then an agent, on the files that are left.
//
// The agent gets room in proportion to the work, and what it settles is never thrown away: a second, stronger one
// takes only the files the first left, and git remembers each settled conflict for the next try.
import crypto from 'node:crypto'
import { renderTemplate } from '../../shared/flows/blueprint'
import { RESOLVER_PROMPT } from '../../shared/flows/patterns'
import { brief } from '../../shared/crew'
import { FIXED_MODELS } from '../../../config/models'
import { MONEY, ROUNDS, TIME } from '../../../config/limits'
import type { StepRequest, StepResult } from './adapter'
import * as git from './gitops'

export interface CombineJob {
  /** The scratch copy the merge happens in. */
  cwd: string
  repo: string
  base: string
  /** What the base branch points at: merged with exactly this, whatever it does meanwhile. */
  baseTip: string
  source: string
  sourceTip: string
  message?: string
  /** An agent may settle what conflicts. */
  resolve: boolean
  /** A flow's own brief for that agent. */
  prompt?: string
  vars: Record<string, string>
  /** What the work being landed is for, when the caller knows more than its commits say. */
  about?: string
  /** Do not reuse remembered resolutions: last time they led to a result that failed its tests. */
  forget?: boolean
  minutes?: number
  signal: AbortSignal
  /** Room for up to `usd`, asking for more when there is not: what may really be spent. */
  room(usd: number): number
  run(req: Omit<StepRequest, 'env'>): Promise<StepResult>
}

export type Combined =
  | { ok: true; how: string; /** An agent was paid for part of it. */ paid: boolean; costUsd: number; tokens: number }
  | { ok: false; status: 'failed' | 'budget' | 'cancelled'; reason: string; costUsd: number; tokens: number }

/** What settling this many files may cost: a base, plus so much for each. */
export const resolveCapUsd = (files: number): number => Math.min(MONEY.resolveMaxUsd, MONEY.resolveBaseUsd + files * MONEY.resolvePerFileUsd)

const some = (files: readonly string[], n = 4): string => files.slice(0, n).join(', ') + (files.length > n ? ` and ${files.length - n} more` : '')
const plural = (n: number): string => `${n} file${n === 1 ? '' : 's'}`

/** Merges `into` (the source branch, or the base's newer commits) into what `cwd` has checked out. */
export async function combine(job: CombineJob, into: 'source' | 'base'): Promise<Combined> {
  const bring = into === 'source' ? job.sourceTip : job.baseTip
  const free = (how: string): Combined => ({ ok: true, how, paid: false, costUsd: 0, tokens: 0 })
  let costUsd = 0
  let tokens = 0
  const end = (status: 'failed' | 'budget' | 'cancelled', reason: string): Combined => ({ ok: false, status, reason, costUsd, tokens })

  const message = job.message ?? `Merge branch '${job.source}' into ${job.base}`
  const m = await git.mergeNoFf(job.cwd, bring, message, { forget: job.forget }).catch((err: Error) => err)
  if (m instanceof Error) return end('failed', `Could not merge ${job.source} into ${job.base}: ${m.message}`)
  const byRule = m.settled.length ? ` ${plural(m.settled.length)} settled without an agent (${some(m.settled)}).` : ''
  if (m.ok) return free(m.settled.length ? byRule.trim() : 'No conflicts.')

  const files = m.conflicts
  if (!job.resolve) {
    await git.abortMerge(job.cwd)
    return end('failed', `${job.source} conflicts with ${job.base} in: ${files.join(', ')}. Nothing was changed.`)
  }

  const marked = git.withMarkers(job.cwd, files)
  const fork = await git.mergeBase(job.repo, job.baseTip, job.sourceTip).catch(() => job.baseTip)
  const [theirs, ours] = await Promise.all([git.storyOf(job.repo, fork, job.sourceTip), git.storyOf(job.repo, fork, job.baseTip, files)])
  const tools = ['Bash']
  let left = files
  let said = ''
  let broke = false

  for (let pass = 1; pass <= ROUNDS.resolvePasses && left.length; pass++) {
    const want = resolveCapUsd(left.length)
    const cap = Math.min(want, job.room(want))
    if (cap < Math.min(want, MONEY.resolveLeastUsd)) {
      broke = true
      break
    }
    const vars = {
      ...job.vars,
      branch: job.source,
      baseBranch: job.base,
      conflicts: left.map((f) => `  - ${f}`).join('\n'),
      theirs: [job.about?.trim(), theirs].filter(Boolean).join('\n') || 'Its commits do not say.',
      ours: ours || 'Its commits do not say.',
      said: said || 'It did not say.'
    }
    const prompt = pass === 1 ? renderTemplate(job.prompt || RESOLVER_PROMPT, vars) : renderTemplate(brief('merger', 'resolve-rest'), vars)
    const res = await job.run({
      role: 'merge',
      prompt,
      cwd: job.cwd,
      sessionId: crypto.randomUUID(),
      resume: false,
      // What the first could not settle goes to a stronger model, not to the same one again.
      model: pass === 1 ? FIXED_MODELS.resolver : FIXED_MODELS.resolverStuck,
      access: 'edit',
      tools,
      maxUsd: cap,
      jsonSchema: '',
      timeoutMs: (job.minutes ?? TIME.agentStepMinutes) * 60_000,
      signal: job.signal
    })
    costUsd += res.costUsd
    tokens += res.tokens
    if (res.cancelled) {
      // Remember what it had settled: stopping is not a reason to pay for it twice.
      if (await git.mergeInProgress(job.cwd)) await git.stillConflicted(job.cwd, left, marked).catch(() => undefined)
      await git.abortMerge(job.cwd)
      return end('cancelled', 'Cancelled.')
    }
    // It finished the merge itself, against its brief: fine, if nothing is left in the files.
    const open = await git.mergeInProgress(job.cwd)
    if (!open && !(await git.contains(job.cwd, 'HEAD', bring))) return end('failed', `The conflicts with ${job.base} were not settled: the agent undid the merge. Try again.`)
    const now = open ? await git.stillConflicted(job.cwd, left, marked) : git.withMarkers(job.cwd, files)
    const stuck = now.length >= left.length
    left = now
    said = (res.result || res.error || '').slice(-1_500)
    // Something is wrong with the agent itself (signed out, say), not with the conflict: more passes would only repeat it.
    if (!res.ok && !res.budgetExhausted && !res.timedOut && stuck) {
      await git.abortMerge(job.cwd)
      return end('failed', `The conflicts with ${job.base} were not settled: ${res.error ?? 'the agent stopped'}`)
    }
    if (stuck && pass > 1) break
  }

  if (left.length) {
    await git.abortMerge(job.cwd)
    const kept = files.length - left.length
    const keptSaid = kept ? ` The ${plural(kept)} already settled ${kept === 1 ? 'is' : 'are'} kept.` : ''
    return broke
      ? end('budget', `Settling the conflicts with ${job.base} needs more than is left of the limit. Raise it to carry on.${keptSaid}`)
      : end('failed', `Still conflicts with ${job.base} in ${some(left)}.${keptSaid} Try again to have another go.`)
  }
  try {
    if (await git.mergeInProgress(job.cwd)) await git.concludeMerge(job.cwd)
  } catch (err) {
    await git.abortMerge(job.cwd)
    return end('failed', `Could not finish the merge: ${(err as Error).message}`)
  }
  return { ok: true, how: `An agent settled ${plural(files.length)}: ${some(files, 8)}.${byRule}`, paid: true, costUsd, tokens }
}
