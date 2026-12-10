// How much of a plan run the person hands over. Pure: the plan map, the runner and the tests share it.
//
// - Hands-off: builders' open decisions are answered from the person's own picks (citing the pick), each goal is
//   checked as soon as it lands, and a failed check gets a fix and is checked again until it passes (a few times
//   at most). The person is asked only for taste, and for what no pick decides.
// - Guided: builders' guesses wait for the person, and fixes are suggested, not built.
// - Hands-on: as Guided, and every finished task waits for the person to land it.
import type { AfterBuild } from './planRun'

export type RunMode = 'hands-off' | 'guided' | 'hands-on'
export const RUN_MODES: readonly RunMode[] = ['hands-off', 'guided', 'hands-on']
export const DEFAULT_MODE: RunMode = 'hands-off'

/** Fixes a goal gets from failed checks before it waits for the person. */
export const FIX_LOOP_MAX = 3

export interface ModeSettings {
  afterBuild: AfterBuild
  checkGoals: boolean
  /** Builders' guesses go to an agent that answers from the person's picks first. */
  answerFromPicks: boolean
  /** A failed goal check adds a fix for that goal, and the goal is checked again once it lands. */
  fixUntilPass: boolean
  /** A finished task waits for the person before it lands. */
  holdLanding: boolean
}

export function modeSettings(mode: RunMode): ModeSettings {
  if (mode === 'hands-off') return { afterBuild: 'auto', checkGoals: true, answerFromPicks: true, fixUntilPass: true, holdLanding: false }
  if (mode === 'hands-on') return { afterBuild: 'suggest', checkGoals: false, answerFromPicks: false, fixUntilPass: false, holdLanding: true }
  return { afterBuild: 'suggest', checkGoals: false, answerFromPicks: false, fixUntilPass: false, holdLanding: false }
}

export const MODE_META: Record<RunMode, { label: string; line: string }> = {
  'hands-off': { label: 'Hands-off', line: 'Agents answer from your picks, check each goal and fix until it passes. You judge taste.' },
  guided: { label: 'Guided', line: 'Builders’ guesses wait for you, and fixes are suggested for you to pick.' },
  'hands-on': { label: 'Hands-on', line: 'As Guided, and each finished task waits for you to land it.' }
}

export const parseMode = (v: unknown): RunMode | undefined => (RUN_MODES.includes(v as RunMode) ? (v as RunMode) : undefined)

/** What a run does, by its mode. A run from before modes existed has none of these. */
export const answersFromPicks = (run: { mode?: RunMode }): boolean => run.mode !== undefined && modeSettings(run.mode).answerFromPicks
export const fixesUntilPass = (run: { mode?: RunMode }): boolean => run.mode !== undefined && modeSettings(run.mode).fixUntilPass
export const holdsLanding = (run: { mode?: RunMode }): boolean => run.mode !== undefined && modeSettings(run.mode).holdLanding

/** How the fix loop went, for the board and the report: goals fixed, and how many passed after one fix. */
export function fixStats(fixTries: Readonly<Record<string, number>> | undefined, checks: Readonly<Record<string, { verdict: string }>> | undefined): { goals: number; fixes: number; passedFirst: number; passed: number } {
  const tries = Object.entries(fixTries ?? {}).filter(([, n]) => n > 0)
  const passed = tries.filter(([g]) => checks?.[g]?.verdict === 'pass')
  return { goals: tries.length, fixes: tries.reduce((s, [, n]) => s + n, 0), passedFirst: passed.filter(([, n]) => n === 1).length, passed: passed.length }
}
