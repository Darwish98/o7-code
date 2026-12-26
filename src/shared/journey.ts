import { landedOf, tally, type PlanRunState } from './planRun'

/** The six steps every project goes through, in the words people see. */
export const JOURNEY = ['describe', 'pick', 'plan', 'build', 'check', 'preview'] as const
export type JourneyStep = (typeof JOURNEY)[number]

export const STEP_LABEL: Record<JourneyStep, string> = {
  describe: 'Describe',
  pick: 'Pick',
  plan: 'Plan',
  build: 'Build',
  check: 'Check',
  preview: 'Preview'
}

/** What each step is, in one line: the tooltip, and what a screen reader says. */
export const STEP_HINT: Record<JourneyStep, string> = {
  describe: 'Say what you want, in your own words',
  pick: 'Pick from concepts and options, one question at a time',
  plan: 'See the plan and approve it. Nothing runs before',
  build: 'Agents build each task, test it and review it',
  check: 'An agent uses your app and checks each goal in your words',
  preview: 'Use your app, point at any part, and change it'
}

export type StepState = 'done' | 'now' | 'next'

export interface Journey {
  /** The step the project is on. */
  at: JourneyStep
  /** Whether that step is moving by itself (agents at work) or waits for the person. */
  live: boolean
  steps: { id: JourneyStep; state: StepState }[]
}

/**
 * Where a project stands on the six steps. With no plan it is still being described; a plan with no run
 * waits for approval; a run builds until every task has shipped; then the goals are checked, and once
 * every checked goal passes, it is the person's to use. `at` pins the step a screen is showing
 * (the interview is on Describe, then Pick).
 */
export function journeyOf(o: { hasPlan: boolean; run: PlanRunState | null | undefined; at?: JourneyStep }): Journey {
  const { hasPlan, run } = o
  let at: JourneyStep
  let live = false
  if (!hasPlan && !run) at = 'describe'
  else if (!run) at = 'plan'
  else if (landedOf(run) < run.tasks.length || run.tasks.length === 0) {
    at = 'build'
    live = run.status === 'running'
  } else {
    const checks = run.qa?.checks ?? {}
    const t = tally(checks)
    const checking = run.qa?.status === 'running' || Boolean(run.goalLook)
    if (checking || t.total === 0 || t.fail > 0 || run.qa?.status === 'review') {
      at = 'check'
      live = checking
    } else at = 'preview'
  }
  if (o.at) at = o.at
  const i = JOURNEY.indexOf(at)
  return { at, live, steps: JOURNEY.map((id, j) => ({ id, state: j < i ? 'done' : j === i ? 'now' : 'next' })) }
}
