// The models Agent Ship knows: what changes when a company releases new ones.
//
// When a new model comes out:
// - Claude: Agent Ship asks Claude Code for a tier by alias (`--model opus`), and Claude Code runs that tier's
//   latest model it knows. Add the new model to `newest`, with the first Claude Code that runs it, so Settings,
//   Models can say when an old Claude Code holds it back; and its context window if that differs.
// - OpenAI: Codex lists the models an account may use; Agent Ship picks among them by family (`openai.rungs`).
//   A new family needs a rung; a new model of a known family needs only its price (`openai.prices`).
// Which model each step gets is in router.ts; what a plan is expected to cost, in estimate.ts.

/** How hard a model thinks, least first: the router's scale, and Claude Code's `--effort` values. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export const CLAUDE = {
  /** Claude's tiers, weakest first. The router speaks in these for every company (see `openai.tierRung`). */
  tiers: ['haiku', 'sonnet', 'opus'] as const,
  /** As a person sees each tier: "Opus · high". */
  names: { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' },
  /**
   * The newest model of each tier, and the first Claude Code whose alias runs it (code.claude.com/docs/en/model-config).
   * An older Claude Code quietly runs an older model; Settings, Models says so and offers the update. `since: ''`: the
   * docs do not say which, so it is never called held back.
   */
  newest: {
    haiku: { name: 'Haiku 5.5', since: '' },
    sonnet: { name: 'Sonnet 5.6', since: '2.1.354' },
    opus: { name: 'Opus 5.6', since: '2.1.354' }
  },
  /** Tried in order when a tier is overloaded or not on the person's plan. */
  fallback: { haiku: ['sonnet'], sonnet: [], opus: ['sonnet'] },
  /** Tiers Agent Ship no longer offers, and the one a saved flow or learned floor that named them gets instead. */
  retired: { fable: 'opus' } as Readonly<Record<string, 'haiku' | 'sonnet' | 'opus'>>,
  /**
   * Context window per model, by model-id prefix. Claude Code never records it in the transcript, so these are
   * assumptions: the gauge raises its ceiling if a session is seen going past one.
   */
  contextWindow: {
    'claude-opus-5': 1_000_000,
    'claude-sonnet-5': 1_000_000,
    'claude-haiku-5': 1_000_000,
    'claude-fable-5': 1_000_000,
    'claude-haiku-4-5': 200_000
  } as Record<string, number>,
  /** For a model not listed above. */
  defaultContextWindow: 200_000
} as const

/**
 * Steps whose model is fixed rather than routed: small or read-only jobs where the router's tables would be
 * overkill. Claude tiers; on Codex they become a rung of its ladder like any other.
 */
export const FIXED_MODELS = {
  /** The tournament judge: it reads and judges. */
  judge: 'sonnet',
  /** Settling merge conflicts, and the ones the first agent could not settle. */
  resolver: 'sonnet',
  resolverStuck: 'opus',
  /** Shipped playbooks' steps that only read and judge: their planner and reviewer, and agent gates. */
  reader: 'sonnet',
  /** Deciding which of the agents at work must hear what, while they build. */
  orchestrator: 'sonnet',
  /** Working out which plan tasks depend on which. */
  dependencies: 'haiku',
  /** The one-word call that checks Claude Code is signed in. */
  signInCheck: 'haiku'
} as const

/** Dollars per million tokens. */
export interface TokenPrice {
  input: number
  cached: number
  output: number
}

export const OPENAI = {
  /**
   * Where each family sits on OpenAI's ladder: 0 small, 1 frontier, 2 premium. Matched against the model id with
   * dashes, dots and underscores read as spaces; the first that matches wins.
   */
  rungs: [
    [/astra/i, 2],
    [/\b(sol|terra)\b/i, 1],
    [/luna/i, 0]
  ] as readonly (readonly [RegExp, 0 | 1 | 2])[],
  /**
   * The rung each router tier gets. Haiku and Sonnet are Claude's cheaper models, for work that is well specified
   * and checked afterwards: Luna, at about a twentieth of the frontier's price. Opus is where one decision shapes
   * everything after it: the frontier.
   */
  tierRung: { haiku: 0, sonnet: 0, opus: 1 },
  /** Codex's description of a model a newer one replaced: never chosen while a current one is offered. */
  legacy: /\blegacy\b/i,
  /** Codex's reasoning efforts, least first. */
  efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as readonly string[],
  /** What every model takes, when Codex's list does not say. */
  safeEfforts: ['low', 'medium', 'high'] as readonly string[],
  /**
   * OpenAI's published rates (learn.chatgpt.com/docs/pricing; developers.openai.com for Terra). A credit is $0.04
   * (GPT-6.2 Sol is both 50 credits and $2 per million input). The first pattern that matches the model id wins,
   * so a specific model comes before its family.
   */
  prices: [
    { match: /^gpt-6-astra\b/i, name: 'GPT-6 Astra', price: { input: 10, cached: 1, output: 50 } }, // 250 / 25 / 1,250 credits
    { match: /astra/i, name: 'Astra', price: { input: 8, cached: 0.4, output: 40 } }, // GPT-6.3 and 6.2 Astra: 200 / 10 / 1,000 credits
    { match: /^gpt-6-sol\b/i, name: 'GPT-6 Sol', price: { input: 2, cached: 0.2, output: 10 } }, // 50 / 5 / 250 credits
    { match: /sol/i, name: 'Sol', price: { input: 2, cached: 0.1, output: 10 } }, // GPT-6.2 Sol
    { match: /^gpt-6\.1-terra\b/i, name: 'GPT-6.1 Terra', price: { input: 1, cached: 0.05, output: 5 } }, // 25 / 1.25 / 125 credits
    { match: /terra/i, name: 'Terra', price: { input: 2, cached: 0.2, output: 12 } }, // GPT-5.6 Terra: 50 / 5 / 300 credits
    { match: /^gpt-5\.6-luna\b/i, name: 'GPT-5.6 Luna', price: { input: 0.2, cached: 0.02, output: 1.2 } }, // 5 / 0.5 / 30 credits
    { match: /luna/i, name: 'Luna', price: { input: 0.1, cached: 0.01, output: 0.5 } } // GPT-6 Luna: 2.5 / 0.25 / 12.5 credits
  ] as readonly { match: RegExp; name: string; price: TokenPrice }[],
  /**
   * A model with no rate above, priced cautiously (between Sol and Astra), so an unknown model's step is stopped
   * early rather than late.
   */
  unknownPrice: { input: 1.25, cached: 0.125, output: 10 } as TokenPrice
} as const
