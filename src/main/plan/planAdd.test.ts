import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentAdapter, StepRequest, StepResult } from '../engine/adapter'
import { addToPlan } from './planAdd'
import { parsePlan } from '../../shared/plan/planGraph'

const PLAN = `# Plan

- [x] 1. **Scaffold.** Set it up.
      Done when: npm test passes.
      Needs: none

- [ ] 2. **Weather.** Rain and wind.
      Done when: rain falls.
      Needs: 1
`

let dir: string
const plan = (): string => fs.readFileSync(path.join(dir, 'planning', 'PLAN.md'), 'utf8')
const ok = (over: Partial<StepResult> = {}): StepResult => ({ ok: true, result: '', costUsd: 0.2, tokens: 10, sessionId: 's', budgetExhausted: false, timedOut: false, cancelled: false, ...over })
/** A planner that writes the given plan text and answers as told. */
const planner = (text: string, answer: object): AgentAdapter & { reqs: StepRequest[] } => {
  const reqs: StepRequest[] = []
  return {
    reqs,
    run: async (r) => {
      reqs.push(r)
      r.onActivity?.('Reading PLAN.md')
      fs.writeFileSync(path.join(r.cwd, 'planning', 'PLAN.md'), text)
      return ok({ structured: answer })
    }
  }
}
const add = (adapter: AgentAdapter, activity: string[] = []) =>
  addToPlan({ adapter, projectPath: dir, planFile: 'planning/PLAN.md', task: 'Add a kite on the hill', signal: new AbortController().signal, onActivity: (l) => activity.push(l) })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-add-'))
  fs.mkdirSync(path.join(dir, 'planning'))
  fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), PLAN)
  fs.writeFileSync(path.join(dir, 'planning', 'OVERVIEW.md'), '# Overview\n')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('a task from the board, into the plan', () => {
  it('is placed after what it needs, and says where it went', async () => {
    const placed = `${PLAN}\n- [ ] 3. **Kite on the hill.** A kite that flies with the wind.\n      Done when: it rises in wind.\n      Needs: 2\n`
    const p = planner(placed, { action: 'added', id: '3', title: 'Kite on the hill', summary: 'After the weather, which moves it.' })
    const activity: string[] = []
    const r = await add(p, activity)
    expect(r).toMatchObject({ ok: true, action: 'added', id: '3', title: 'Kite on the hill' })
    expect(parsePlan(plan()).find((t) => t.id === '3')?.needs).toEqual(['2'])
    expect(activity).toEqual(['Reading PLAN.md'])
    // A planner's judgement, with the task and the plan's own format in front of it.
    expect(p.reqs[0].prompt).toContain('Add a kite on the hill')
    expect(p.reqs[0].prompt).toContain('Needs:')
    expect(p.reqs[0].access).toBe('edit')
  })

  it('may fold it into an open task that already covers it', async () => {
    const r = await add(planner(PLAN.replace('Rain and wind.', 'Rain and wind, and a kite on the hill.'), { action: 'extended', id: '2', title: 'Weather', summary: 'The weather task now includes it.' }))
    expect(r).toMatchObject({ ok: true, action: 'extended', id: '2' })
  })

  it('puts the plan back when the result would make tasks wait for each other', async () => {
    const loop = PLAN.replace('Needs: none', 'Needs: 2')
    const r = await add(planner(loop, { action: 'extended', id: '1', title: 'x', summary: '' }))
    expect(r.ok).toBe(false)
    expect(plan()).toBe(PLAN)
  })

  it('puts the plan back when it drops a task or adds more than one', async () => {
    const two = `${PLAN}\n- [ ] 3. **A.**\n      Needs: 2\n\n- [ ] 4. **B.**\n      Needs: 3\n`
    expect((await add(planner(two, { action: 'added', id: '3', title: 'A', summary: '' }))).ok).toBe(false)
    expect(plan()).toBe(PLAN)
    expect((await add(planner('# Plan\n\n- [ ] 1. **Only.**\n', { action: 'extended', id: '1', title: 'x', summary: '' }))).ok).toBe(false)
    expect(plan()).toBe(PLAN)
  })
})
