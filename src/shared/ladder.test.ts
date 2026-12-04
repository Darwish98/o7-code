import { describe, expect, it } from 'vitest'
import { codexModelFor, describeOpenaiLadder, openaiModelFor, openaiRung, type LadderModel } from './ladder'

// What a Free ChatGPT account's Codex listed (models_cache.json, visibility "list"), in Codex's order.
const FREE: LadderModel[] = [
  { id: 'gpt-6-luna', name: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'gpt-5.6-terra', name: 'GPT-5.6-Terra', description: 'Legacy balanced model for agentic coding.', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6-Luna', description: 'Legacy fast model for simpler tasks.', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }
]
// A paid account, with the frontier and premium models as well.
const PAID: LadderModel[] = [
  { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', description: 'Frontier agentic coding model.' },
  { id: 'gpt-6-luna', name: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.' },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', description: 'Most capable model.' },
  ...FREE.slice(1)
]

describe("OpenAI's model ladder", () => {
  it('knows where each family sits', () => {
    expect(openaiRung('gpt-6-luna')).toBe(0)
    expect(openaiRung('gpt-5.6-terra')).toBe(1)
    expect(openaiRung('gpt-6.2-sol')).toBe(1)
    expect(openaiRung('gpt-6.2-astra')).toBe(2)
    expect(openaiRung('gpt-reserve')).toBeUndefined()
  })

  it('gives routine work the small model and judgement the frontier, on a paid account', () => {
    expect(openaiModelFor('haiku', PAID)?.id).toBe('gpt-6-luna')
    expect(openaiModelFor('sonnet', PAID)?.id).toBe('gpt-6-luna')
    expect(openaiModelFor('opus', PAID)?.id).toBe('gpt-6.2-sol')
    // Premium (Astra) is never picked by the ladder: only when a person pins it.
    for (const tier of ['haiku', 'sonnet', 'opus']) expect(openaiModelFor(tier, PAID)?.id).not.toBe('gpt-6.2-astra')
  })

  it('never picks a legacy model while a current one is offered, nor a dearer rung than asked', () => {
    // Free offers no current frontier model: the plan stays on Luna rather than legacy Terra at twenty times the price.
    for (const tier of ['haiku', 'sonnet', 'opus']) expect(openaiModelFor(tier, FREE)?.id).toBe('gpt-6-luna')
    // Only legacy models known: they are used, the nearest below first.
    expect(openaiModelFor('opus', FREE.slice(1))?.id).toBe('gpt-5.6-terra')
    expect(openaiModelFor('sonnet', FREE.slice(1))?.id).toBe('gpt-5.6-luna')
    // No small model offered: the nearest above.
    expect(openaiModelFor('sonnet', [PAID[0]])?.id).toBe('gpt-6.2-sol')
  })

  it("leaves Codex its own default when it cannot tell", () => {
    expect(openaiModelFor('default', PAID)).toBeUndefined()
    expect(openaiModelFor(undefined, PAID)).toBeUndefined()
    expect(openaiModelFor('opus', [{ id: 'gpt-reserve' }])).toBeUndefined()
    expect(openaiModelFor('opus', [])).toBeUndefined()
  })

  it('runs the model the person named for every step', () => {
    expect(codexModelFor('haiku', 'gpt-6.2-astra', PAID)?.id).toBe('gpt-6.2-astra')
    expect(codexModelFor('opus', 'gpt-9-new', PAID)).toEqual({ id: 'gpt-9-new' })
    expect(codexModelFor('opus', undefined, PAID)?.id).toBe('gpt-6.2-sol')
  })

  it('says what Automatic does, in a line', () => {
    expect(describeOpenaiLadder(PAID)).toBe('GPT-6-Luna for routine work, GPT-6.2-Sol for judgement.')
    expect(describeOpenaiLadder(FREE)).toBe('GPT-6-Luna for every step, at the effort each needs.')
    expect(describeOpenaiLadder([])).toBe("Codex's own default for every step.")
  })
})
