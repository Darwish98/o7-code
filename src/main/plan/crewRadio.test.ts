import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../shared/flows/runs'
import { LAND_FLOW, PLAN_TASK_FLOW } from '../../shared/flows/patterns'
import type { CrewNote } from '../../shared/plan/planRun'
import { CrewRadio, type CrewRadioDeps } from './crewRadio'

const wt = (n: string): string => path.resolve('/wt', n)

function crew(o: { deaf?: string[]; files?: string[]; decide?: CrewRadioDeps['decide'] } = {}) {
  const heard: Record<string, string[]> = {}
  const notes: CrewNote[] = []
  const radio = new CrewRadio({
    tell: (id, text) => void (heard[id] ??= []).push(text),
    untell: (id) => {
      const left = heard[id] ?? []
      delete heard[id]
      return left
    },
    hears: (id) => !o.deaf?.includes(id),
    filesOf: async () => o.files ?? [],
    taskOf: (_p, branch) => (branch === 'b9' ? { id: '9', title: 'Search', summary: 'Search lives in src/search.ts.' } : undefined),
    note: (_p, n) => void notes.push(n),
    now: () => 1,
    decide: o.decide,
    gatherMs: 5
  })
  const start = (runId: string, ids: string, title: string, projectId = 'p'): void => {
    void radio.onRun({ type: 'run.started', at: 1, runId, projectId, projectName: 'P', projectPath: '/repo', flowSlug: PLAN_TASK_FLOW, blueprint: {} as never, inputs: { ids, task: `${title}\nmore` }, ceilingUsd: 5 })
    void radio.onRun({ type: 'node.started', at: 1, runId, nodeId: 'build', attempt: 1, cwd: wt(runId), sessionId: `s-${runId}` } as RunEvent)
  }
  const tool = (runId: string, toolName: string, toolTarget: string): void => radio.onHook({ sessionId: `s-${runId}`, hookEvent: 'PreToolUse', toolName, toolTarget })
  const land = async (branch: string, status: 'passed' | 'failed' = 'passed'): Promise<void> => {
    await radio.onRun({ type: 'run.started', at: 1, runId: 'land', projectId: 'p', projectName: 'P', projectPath: '/repo', flowSlug: LAND_FLOW, blueprint: {} as never, inputs: { branch }, ceilingUsd: 5 })
    await radio.onRun({ type: 'run.finished', at: 2, runId: 'land', status, reason: '' })
  }
  return { radio, heard, notes, start, tool, land }
}

describe('agents building at the same time', () => {
  it('two changing the same file are each told once, whichever copy they work in', () => {
    const c = crew()
    c.start('a', '3', 'Cards')
    c.start('b', '4,5', 'Filters')
    c.tool('a', 'Edit', path.join(wt('a'), 'src/App.tsx'))
    expect(c.heard).toEqual({})
    c.tool('b', 'Write', path.join(wt('b'), 'src/App.tsx'))
    c.tool('a', 'Edit', path.join(wt('a'), 'src/App.tsx'))
    expect(c.heard['s-a']).toEqual([expect.stringMatching(/task 4, 5 \(Filters\) is also changing src\/App\.tsx/)])
    expect(c.heard['s-b']).toEqual([expect.stringMatching(/task 3 \(Cards\) is also changing src\/App\.tsx/)])
    expect(c.notes).toHaveLength(1)
  })

  it('says nothing when nothing is relevant: other files, the plan itself, reading, another project', () => {
    const c = crew()
    c.start('a', '3', 'Cards')
    c.start('b', '4', 'Filters')
    c.start('z', '1', 'Elsewhere', 'other')
    c.tool('a', 'Edit', path.join(wt('a'), 'src/a.ts'))
    c.tool('b', 'Edit', path.join(wt('b'), 'src/b.ts'))
    c.tool('b', 'Read', path.join(wt('b'), 'src/a.ts'))
    c.tool('z', 'Edit', path.join(wt('z'), 'src/a.ts'))
    for (const r of ['a', 'b']) c.tool(r, 'Edit', path.join(wt(r), 'planning/PLAN.md'))
    expect(c.heard).toEqual({})
    expect(c.notes).toEqual([])
  })

  it('a builder can tell the others something, on one line, a few times at most', () => {
    const c = crew()
    c.start('a', '3', 'Cards')
    c.start('b', '4', 'Filters')
    for (let i = 0; i < 9; i++) c.tool('a', 'Bash', `echo "CREW: renamed getUser to loadUser in src/api.ts (${i})"`)
    c.tool('a', 'Bash', 'echo "hello"')
    expect(c.heard['s-b']).toHaveLength(5)
    expect(c.heard['s-b'][0]).toMatch(/task 3 \(Cards\) says: "renamed getUser to loadUser in src\/api\.ts \(0\)"/)
    expect(c.heard['s-a']).toBeUndefined()
  })

  it('a landing tells the ones still building what is there now, and what of theirs it touches', async () => {
    const c = crew({ files: ['src/search.ts', 'src/App.tsx', 'planning/PLAN.md'] })
    c.start('a', '3', 'Cards')
    c.tool('a', 'Edit', path.join(wt('a'), 'src/App.tsx'))
    await c.land('b9', 'failed')
    expect(c.heard).toEqual({})
    await c.land('b9')
    expect(c.heard['s-a'][0]).toMatch(/task 9 \(Search\) has landed\. It changed src\/search\.ts, src\/App\.tsx\. Its builder said: "Search lives in src\/search\.ts\."/)
    expect(c.heard['s-a'][0]).toMatch(/You are changing src\/App\.tsx too/)
  })

  it('one that cannot hear while it works is told at its next prompt, once', async () => {
    const c = crew({ deaf: ['s-a'], files: ['x.ts'] })
    c.start('a', '3', 'Cards')
    await c.land('b9')
    expect(c.heard).toEqual({})
    expect(c.radio.take('a')).toMatch(/not a new task:\n- task 9 \(Search\) has landed/)
    expect(c.radio.take('a')).toBe('')
  })

  it('what a session never heard is kept for the next one of the same task', async () => {
    const c = crew({ files: ['x.ts'] })
    c.start('a', '3', 'Cards')
    await c.land('b9')
    await c.radio.onRun({ type: 'node.finished', at: 3, runId: 'a', nodeId: 'build', attempt: 1, status: 'passed', costUsd: 0, tokens: 0, summary: '' })
    expect(c.heard['s-a']).toBeUndefined()
    expect(c.radio.take('a')).toMatch(/task 9/)
  })

  it('one that starts beside another hears what that one already said', () => {
    const c = crew()
    c.start('a', '3', 'Cards')
    c.tool('a', 'Bash', 'echo "CREW: getUser is now loadUser"')
    c.start('b', '4', 'Filters')
    expect(c.radio.take('b')).toMatch(/task 3 \(Cards\) says: "getUser is now loadUser"/)
  })
})

describe('with the orchestrator', () => {
  const wait = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const three = (c: ReturnType<typeof crew>): void => {
    c.start('a', '3', 'Cards')
    c.start('b', '4', 'Filters')
    c.start('d', '6', 'Docs')
  }

  it('news that comes together is decided once, and only the ones it names hear it', async () => {
    const asked: string[][] = []
    const c = crew({ decide: async (_p, at, news) => (asked.push([...at.map((b) => b.ids), ...news]), [{ to: ['4'], text: 'loadUser replaces getUser in src/api.ts.' }]) })
    three(c)
    c.tool('a', 'Bash', 'echo "CREW: getUser is now loadUser"')
    c.tool('a', 'Bash', 'echo "CREW: added src/date.ts"')
    expect(c.heard).toEqual({})
    await wait()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toHaveLength(5)
    expect(c.heard).toEqual({ 's-b': ['loadUser replaces getUser in src/api.ts.'] })
    expect(c.notes).toEqual([{ at: 1, kind: 'guided', from: '', to: ['4'], text: 'loadUser replaces getUser in src/api.ts.' }])
  })

  it('cannot answer: the same news goes out by rule', async () => {
    const c = crew({ decide: async () => null })
    three(c)
    c.tool('a', 'Bash', 'echo "CREW: getUser is now loadUser"')
    await wait()
    expect(c.heard['s-b']).toHaveLength(1)
    expect(c.heard['s-d']).toHaveLength(1)
  })

  it('two in one file both know, even when it only speaks to one', async () => {
    const c = crew({ decide: async () => [{ to: ['3'], text: 'The header is yours.' }] })
    three(c)
    c.tool('a', 'Edit', path.join(wt('a'), 'src/App.tsx'))
    c.tool('b', 'Edit', path.join(wt('b'), 'src/App.tsx'))
    await wait()
    expect(c.heard['s-a']).toEqual(['The header is yours.'])
    expect(c.heard['s-b']).toEqual([expect.stringMatching(/task 3 \(Cards\) is also changing/)])
    expect(c.heard['s-d']).toBeUndefined()
  })

  it('is not asked where there is nothing to decide, and what comes while it thinks waits for the next time', async () => {
    let calls = 0
    const c = crew({ decide: async () => (calls++, await wait(30), []) })
    c.start('a', '3', 'Cards')
    c.start('b', '4', 'Filters')
    c.tool('a', 'Bash', 'echo "CREW: one"')
    expect(c.heard['s-b']).toHaveLength(1)
    await wait()
    expect(calls).toBe(0)
    c.start('d', '6', 'Docs')
    c.tool('a', 'Bash', 'echo "CREW: two"')
    await wait(20)
    c.tool('a', 'Bash', 'echo "CREW: three"')
    expect(calls).toBe(1)
    await wait(90)
    expect(calls).toBe(2)
  })
})
