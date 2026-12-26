import { describe, expect, it } from 'vitest'
import { blueprintSchema } from './schema'
import { PATTERNS } from './patterns'

type AgentNode = { id: string; kind: string; config: { model: string; route?: { floor?: { model: string } } } }

describe('a flow saved before Fable was taken out', () => {
  it('still loads, with Opus wherever it named Fable', () => {
    const flow = JSON.parse(JSON.stringify(PATTERNS[0]))
    const agent = flow.nodes.find((n: AgentNode) => n.kind === 'agent')
    agent.config.model = 'fable'
    agent.config.route = { role: 'build', kind: 'core', floor: { model: 'fable', effort: 'high' } }
    const back = blueprintSchema.parse(flow).nodes.find((n) => n.id === agent.id) as unknown as AgentNode
    expect(back.config.model).toBe('opus')
    expect(back.config.route?.floor?.model).toBe('opus')
  })

  it('still refuses a model that never existed', () => {
    const flow = JSON.parse(JSON.stringify(PATTERNS[0]))
    flow.nodes.find((n: AgentNode) => n.kind === 'agent').config.model = 'gpt-9-nova'
    expect(blueprintSchema.safeParse(flow).success).toBe(false)
  })
})
