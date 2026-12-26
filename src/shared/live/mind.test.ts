import { describe, expect, it } from 'vitest'
import { MIND_MAX_STEPS, parseMind, toolTarget } from './mind'

const at = (s: number): string => new Date(Date.UTC(2026, 9, 24, 12, 0, s)).toISOString()
const line = (o: Record<string, unknown>): string => JSON.stringify(o)
const assistant = (uuid: string, s: number, content: unknown[], extra: Record<string, unknown> = {}): string =>
  line({ type: 'assistant', uuid, timestamp: at(s), message: { model: 'claude-opus-5', role: 'assistant', content, usage: { input_tokens: 10, cache_read_input_tokens: 5000, output_tokens: 90 } }, ...extra })
const result = (uuid: string, s: number, toolUseId: string, opts: { error?: string; patch?: string[] } = {}): string =>
  line({
    type: 'user',
    uuid,
    timestamp: at(s),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: Boolean(opts.error), content: opts.error ?? 'ok' }] },
    toolUseResult: opts.patch ? { structuredPatch: [{ lines: opts.patch }] } : {}
  })

describe('parseMind: a transcript read as a live stream', () => {
  const transcript = [
    line({ type: 'user', uuid: 'p', timestamp: at(0), message: { role: 'user', content: 'Fix the login bug' } }),
    assistant('a1', 1, [{ type: 'thinking', thinking: '' }]),
    assistant('a2', 2, [{ type: 'text', text: 'Reading the login handler first.' }]),
    assistant('a3', 3, [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/repo/src/login.ts' } }]),
    result('r1', 4, 't1'),
    assistant('a4', 5, [{ type: 'tool_use', id: 't2', name: 'TodoWrite', input: { todos: [{ content: 'Find the bug', status: 'completed' }, { content: 'Fix it', status: 'in_progress' }, { content: 'Odd', status: 'weird' }] } }]),
    assistant('a5', 6, [{ type: 'thinking', thinking: 'The token is compared before trimming.' }]),
    assistant('a6', 7, [{ type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: '/repo/src/login.ts', old_string: 'secret', new_string: 'also secret' } }]),
    result('r3', 8, 't3', { patch: [' keep', '-old', '+new', '+newer'] }),
    assistant('a7', 9, [{ type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'npm   test\n --run' } }]),
    result('r4', 10, 't4', { error: '\nFAIL login.test.ts: expected 401\nmore' }),
    assistant('a8', 11, [{ type: 'tool_use', id: 't5', name: 'Bash', input: { command: 'npm test' } }])
  ]

  it('reads the prompt, what it said, its thoughts and its actions, in order', () => {
    const v = parseMind(transcript, 's1')
    expect(v.found).toBe(true)
    expect(v.steps.map((s) => s.kind)).toEqual(['prompt', 'thought', 'say', 'tool', 'tool', 'thought', 'tool', 'tool', 'tool'])
    expect(v.steps[0].text).toBe('Fix the login bug')
    expect(v.model).toBe('claude-opus-5')
    expect(v.contextTokens).toBe(5100)
    expect(v.updatedAt).toBe(Date.parse(at(11)))
  })

  it('never invents a thought: one stored without its text stays empty', () => {
    const [first, second] = parseMind(transcript, 's1').steps.filter((s) => s.kind === 'thought')
    expect(first.text).toBe('')
    expect(second.text).toBe('The token is compared before trimming.')
  })

  it('pairs each call with its result: ok, failed with its first line, or still running', () => {
    const tools = parseMind(transcript, 's1').steps.filter((s) => s.kind === 'tool')
    expect(tools.map((t) => [t.tool, t.ok])).toEqual([
      ['Read', true],
      ['TodoWrite', undefined],
      ['Edit', true],
      ['Bash', false],
      ['Bash', undefined]
    ])
    expect(tools[3].error).toBe('FAIL login.test.ts: expected 401')
    expect(tools[3].target).toBe('npm test --run')
  })

  it('counts an edit’s lines, and never carries the text it wrote', () => {
    const edit = parseMind(transcript, 's1').steps.find((s) => s.tool === 'Edit')!
    expect(edit.diff).toEqual({ added: 2, removed: 1 })
    expect(JSON.stringify(edit)).not.toContain('secret')
  })

  it('keeps its latest todo list, and the files it read and edited', () => {
    const v = parseMind(transcript, 's1')
    expect(v.todos).toEqual([
      { content: 'Find the bug', status: 'completed' },
      { content: 'Fix it', status: 'in_progress' },
      { content: 'Odd', status: 'pending' }
    ])
    expect(v.files).toEqual([{ path: '/repo/src/login.ts', reads: 1, edits: 1 }])
  })

  it('skips subagents’ lines, Claude Code’s own machinery and broken lines', () => {
    const v = parseMind(
      [
        '{ not json',
        line({ type: 'user', uuid: 'x', timestamp: at(0), message: { role: 'user', content: '<command-name>/model</command-name>' } }),
        assistant('s', 1, [{ type: 'text', text: 'from a subagent' }], { isSidechain: true }),
        line({ type: 'custom-title', customTitle: 'Login' })
      ],
      's2'
    )
    expect(v.steps).toEqual([])
  })

  it('keeps only the latest steps of a long session', () => {
    const many = Array.from({ length: MIND_MAX_STEPS + 40 }, (_, i) => assistant(`m${i}`, i % 59, [{ type: 'text', text: `step ${i}` }]))
    const v = parseMind(many, 's3')
    expect(v.steps).toHaveLength(MIND_MAX_STEPS)
    expect(v.steps.at(-1)!.text).toBe(`step ${MIND_MAX_STEPS + 39}`)
  })

  it('an empty transcript is "not found", not an error', () => {
    expect(parseMind([], 's4')).toMatchObject({ found: false, steps: [], todos: [], files: [] })
  })

  it('names what a tool acted on, in one short line', () => {
    expect(toolTarget('Grep', { pattern: 'TODO', path: '/x' })).toBe('TODO')
    expect(toolTarget('Task', { description: 'Explore the repo', prompt: 'long…' })).toBe('Explore the repo')
    expect(toolTarget('Write', { file_path: '/a.ts', content: 'SECRET' })).toBe('/a.ts')
    expect(toolTarget('TodoWrite', { todos: [] })).toBe('updated its plan')
    expect(toolTarget('X', null)).toBe('')
  })
})
