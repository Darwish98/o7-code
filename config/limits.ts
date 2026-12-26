// How far Agent Ship lets work go: money, time, how much runs at once, how many tries and rounds. These are
// judgement calls, not facts: change them when real use says they are wrong. Internal guards (output caps, poll
// intervals, parsing limits) stay in the code that needs them.

/** Dollars. Every figure is a guard; with a subscription plan the money is the plan's usage, counted as dollars. */
export const MONEY = {
  /** What a run may spend unless the person says otherwise. */
  defaultRunLimitUsd: 10,
  /** The smallest spending limit a person may set. Below this the CLI cannot even complete one call. */
  minRunLimitUsd: 0.05,
  /** Less than this left, and no new plan task is worth starting. */
  minStartUsd: 0.05,
  /** The whole interview, the planner's pass included. A plan is the cheapest place to buy quality. */
  interviewCapUsd: 8,
  /** Less than this left, and a look at the finished product is not worth starting. */
  minLookUsd: 1
}

/** Minutes and milliseconds. */
export const TIME = {
  /** An agent step with no time limit of its own. */
  agentStepMinutes: 30,
  /** A gate (a test command, say) with no time limit of its own. */
  gateMinutes: 10,
  /** Installing a project's dependencies. */
  installMs: 10 * 60_000,
  /** Try it: an app's server to answer, and one whose recipe compiles a lot first (Next, Rails, .NET). */
  appStartMs: 60_000,
  appStartSlowMs: 150_000,
  /** A Rust app's first build compiles every crate it uses, which takes minutes. */
  appFirstBuildMs: 10 * 60_000,
  /** How long an interrupted run keeps its scratch copy before the sweep reclaims it. */
  resumeWindowMs: 7 * 24 * 60 * 60 * 1000
}

/** How much runs at once. */
export const PARALLEL = {
  /** Runs live at the same time. */
  liveRuns: 4,
  /** Copies of one step running at once (more may be declared; they queue). */
  copies: 4,
  /** The most plan tasks built in one session. One experiment found resetting every three tasks cheapest. */
  tasksPerSession: 3
}

/** Tries, rounds and when to stop. */
export const ROUNDS = {
  /** The interview's questions before it must write the plan. */
  interviewTurns: 14,
  /** Items one Autopilot builder session works through before the step ends. */
  itemsPerSession: 8,
  /** A session this large (tokens) starts to rot: a fresh one is cheaper and sharper. */
  rotateSessionTokens: 400_000,
  /** Repairs in a row that change nothing before a gate gives up. */
  idleRepairs: 2,
  /** Sessions in a row that complete no plan item before the run stops. */
  stalledSessions: 2,
  /** The most sessions one Autopilot run starts (the real guards are the limit and the stall stop). */
  autopilotPasses: 40,
  /** Times a build that ran out of time is carried on by itself before it waits for Try again. */
  carryOn: 2,
  /** Tries to land a plan task before it waits for a person. */
  landAttempts: 3,
  /** Repairs of a failing merged result before landing gives up. */
  landRepairs: 2
}

/** Trying the finished product out (QA), once every task has landed. */
export const QA = {
  /** Most looks at the result per quality, when the plan's After building is Suggest or Auto (src/shared/plan/planRun.ts, lookRounds). */
  rounds: { fast: 0, balanced: 2, best: 4 },
  /** Polish tasks one round may add. */
  maxTasks: 6,
  /** Every score (works, looks, feels; out of 10) at least this, and the product is ready to ship. */
  shipScore: 8
}
