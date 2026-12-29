import { describe, expect, it } from 'vitest'
import { askOrchestrator, orchestratorPrompt, parseMessages, type AtWork } from './orchestrator'

const at: AtWork[] = [
  { ids: '3', title: 'Cards', brief: 'Cards\nDone when: they show.', files: ['src/App.tsx'] },
  { ids: '4, 5', title: 'Filters', brief: '', files: [] }
]

describe('the orchestrator', () => {
  it('is shown who builds what, and what happened', () => {
    const p = orchestratorPrompt(at, ['Tasks 3 and 4, 5 are both changing src/App.tsx.'])
    expect(p).toContain('Task 3: Cards')
    expect(p).toContain('Files it has changed so far: src/App.tsx')
    expect(p).toContain('- Tasks 3 and 4, 5 are both changing')
    expect(p).not.toMatch(/\{\{/)
  })

  it('only reaches agents at work, one message each, on one line', () => {
    const m = parseMessages({ messages: [{ to: ['task 5'], text: 'Leave\nthe header.' }, { to: ['3', '4'], text: 'Second.' }, { to: ['9'], text: 'Nobody.' }, { to: '3', text: 'x' }, null] }, at)
    expect(m).toEqual([{ to: ['4, 5'], text: 'Leave the header.' }, { to: ['3'], text: 'Second.' }])
    expect(parseMessages('nonsense', at)).toEqual([])
  })

  it('has no tools, and an answer it could not give is told apart from silence', async () => {
    const reqs: { tools?: readonly string[]; access?: string }[] = []
    const run = (res: object) => askOrchestrator({ adapter: { run: async (r) => (reqs.push(r), { costUsd: 0.01, tokens: 5, ...res }) as never }, projectPath: '/p', builders: at, news: ['x'], signal: new AbortController().signal })
    expect(await run({ ok: true, structured: { messages: [] } })).toEqual({ messages: [], costUsd: 0.01, tokens: 5 })
    expect((await run({ ok: false })).messages).toBeNull()
    expect(reqs[0]).toMatchObject({ tools: [], access: 'read' })
  })
})
