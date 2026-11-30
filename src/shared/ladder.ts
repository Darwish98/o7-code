// Which of a company's own models a step runs on. The router speaks in Claude's tiers (Haiku, Sonnet, Opus,
// Fable); every other company has a ladder of its own, and this turns a tier into a rung of it, from the
// models that company offers this person today. Pure: the tier and the offered models in, a model out.
//
// OpenAI's ladder, from what its models cost in Codex credits (learn.chatgpt.com/docs/pricing):
// - small: Luna. Fast and affordable, about a twentieth of the frontier's price.
// - frontier: Sol, and Terra before it. Where judgement is needed.
// - premium: Astra, at four times the frontier's price.
// Claude's Haiku and Sonnet are both its cheaper models, for work that is well specified and checked
// afterwards: on OpenAI that is Luna, at the effort the step needs. Opus is where one decision shapes
// everything after it: the frontier. Fable: premium (the router never asks for it today).
import type { ModelTier } from './router'

/** A model a company offers, as its CLI lists it (Codex: $CODEX_HOME/models_cache.json, its default first). */
export interface LadderModel {
  id: string
  name?: string
  description?: string
  /** Reasoning efforts it takes, lowest first. */
  efforts?: readonly string[]
}

/** 0 small, 1 frontier, 2 premium. */
type Rung = 0 | 1 | 2

const TIER_RUNG: Record<ModelTier, Rung> = { haiku: 0, sonnet: 0, opus: 1, fable: 2 }

const OPENAI_RUNGS: readonly [RegExp, Rung][] = [
  [/astra/i, 2],
  [/\b(sol|terra)\b/i, 1],
  [/luna/i, 0]
]

/** Where an OpenAI model sits on the ladder; undefined for one it does not know. */
export function openaiRung(id: string): Rung | undefined {
  return OPENAI_RUNGS.find(([re]) => re.test(id.replace(/[-_.]/g, ' ')))?.[1]
}

/** Codex marks a model a newer one replaced as legacy: never chosen while a current one is offered. */
const legacy = (m: LadderModel): boolean => /\blegacy\b/i.test(m.description ?? '')

/**
 * The OpenAI model for a router tier: one at its rung, else the nearest below (never a dearer rung than the
 * step asked for while a cheaper one is offered), else the nearest above. Within a rung, Codex's own order.
 * Undefined when the tier is not one of the router's, or none of the offered models is one it knows: then
 * Codex runs its own default.
 */
export function openaiModelFor(tier: string | undefined, offered: readonly LadderModel[]): LadderModel | undefined {
  const wanted = tier && tier in TIER_RUNG ? TIER_RUNG[tier as ModelTier] : undefined
  if (wanted === undefined) return undefined
  const known = offered.filter((m) => openaiRung(m.id) !== undefined)
  const current = known.filter((m) => !legacy(m))
  const pool = current.length ? current : known
  const at = (r: number): LadderModel | undefined => pool.find((m) => openaiRung(m.id) === r)
  for (let r = wanted; r >= 0; r--) if (at(r)) return at(r)
  for (let r = wanted + 1; r <= 2; r++) if (at(r)) return at(r)
  return undefined
}

/**
 * The Codex model a step runs on: the one the person named in settings, always; else the ladder's pick for
 * the step's tier (Automatic). Undefined: Codex's own default.
 */
export function codexModelFor(tier: string | undefined, pinned: string | undefined, offered: readonly LadderModel[]): LadderModel | undefined {
  if (pinned) return offered.find((m) => m.id === pinned) ?? { id: pinned }
  return openaiModelFor(tier, offered)
}

/** What Automatic does with these models, in a line for Settings. */
export function describeOpenaiLadder(offered: readonly LadderModel[]): string {
  const small = openaiModelFor('sonnet', offered)
  const top = openaiModelFor('opus', offered)
  if (!small || !top) return `Codex's own default for every step.`
  const name = (m: LadderModel): string => m.name ?? m.id
  if (small.id === top.id) return `${name(small)} for every step, at the effort each needs.`
  return `${name(small)} for routine work, ${name(top)} for judgement.`
}
