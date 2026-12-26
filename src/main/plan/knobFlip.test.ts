import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentAdapter, StepRequest, StepResult } from '../engine/adapter'
import { flipKnob } from './knobFlip'
import { parseKnobs } from '../../shared/plan/knobs'
import { parsePlan } from '../../shared/plan/planGraph'

const OVERVIEW = `# Overview

## Assumptions

- A1 Currency: € | $
- A2 Data: this browser | synced
`

const PLAN = `# Plan

- [x] 1. **Log a line.** Amount, category, date.
      Covers: M1
      Rests on: A1
      Needs: none

- [ ] 2. **Charts.** By category.
      Covers: M2
      Rests on: A1
      Needs: 1

- [ ] 3. **Export.** A CSV file.
      Covers: M3
      Rests on: A2
      Needs: 1
`

let dir: string
const read = (f: string): string => fs.readFileSync(path.join(dir, 'planning', f), 'utf8')
const ok = (over: Partial<StepResult> = {}): StepResult => ({ ok: true, result: '', costUsd: 0.3, tokens: 10, sessionId: 's', budgetExhausted: false, timedOut: false, cancelled: false, ...over })
/** A planner that writes the given plan text and answers as told. */
const planner = (text: string, answer: object): AgentAdapter & { reqs: StepRequest[] } => {
  const reqs: StepRequest[] = []
  return {
    reqs,
    run: async (r) => {
      reqs.push(r)
      fs.writeFileSync(path.join(r.cwd, 'planning', 'PLAN.md'), text)
      return ok({ structured: answer })
    }
  }
}
const flip = (adapter: AgentAdapter, knob = 'A1', value = '$') => flipKnob({ adapter, projectPath: dir, planFile: 'planning/PLAN.md', knob, value, signal: new AbortController().signal })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knob-flip-'))
  fs.mkdirSync(path.join(dir, 'planning'))
  fs.writeFileSync(path.join(dir, 'planning', 'PLAN.md'), PLAN)
  fs.writeFileSync(path.join(dir, 'planning', 'OVERVIEW.md'), OVERVIEW)
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('flipping a knob', () => {
  it('writes the choice, rewrites what is not built, and adds one item to change what is', async () => {
    const changed = PLAN.replace('By category.', 'By category, in dollars.') +
      '\n- [ ] 4. **Switch to dollars.** Amounts and totals in $.\n      Covers: M1\n      Rests on: A1\n      Needs: none\n'
    const p = planner(changed, { added: '4', changed: ['2'], summary: 'Amounts are now in dollars.' })
    const r = await flip(p)
    expect(r).toMatchObject({ ok: true, added: '4', changed: ['2'], changes: [{ id: 'A1', from: '€', to: '$' }] })
    expect(parseKnobs(read('OVERVIEW.md'))[0].value).toBe('$')
    // The planner is told what rests on the knob, and which of it is already built.
    expect(p.reqs[0].prompt).toContain('from "€" to "$"')
    expect(p.reqs[0].prompt).toContain('1 (Log a line, built), 2 (Charts)')
    expect(p.reqs[0].prompt).toContain('Add ONE new item')
    // Export does not rest on currency, but it builds on item 1, so it is only named as possibly touched.
    expect(p.reqs[0].prompt).toContain('Items that rest on it: 1 (Log a line, built), 2 (Charts).')
    expect(p.reqs[0].prompt).toContain('may need a word changed: 3 (Export).')
  })

  it('adds no item when nothing built rests on the knob', async () => {
    const p = planner(PLAN.replace('A CSV file.', 'A CSV file, from the synced copy.'), { added: '', changed: ['3'], summary: 'Export reads the synced copy.' })
    const r = await flip(p, 'A2', 'synced')
    expect(r).toMatchObject({ ok: true, added: '', changed: ['3'] })
    expect(p.reqs[0].prompt).toContain('Nothing built rests on it, so add no item.')
  })

  it('puts everything back when the planner breaks the plan or unticks built work', async () => {
    const r = await flip(planner(PLAN.replace('- [x] 1.', '- [ ] 1.'), { added: '', changed: ['1'], summary: '' }))
    expect(r.ok).toBe(false)
    expect(read('PLAN.md')).toBe(PLAN)
    expect(read('OVERVIEW.md')).toBe(OVERVIEW)
    expect(parsePlan(read('PLAN.md'))[0].done).toBe(true)
  })

  it('refuses an option the knob does not have, without calling a planner', async () => {
    const p = planner(PLAN, {})
    expect(await flip(p, 'A1', 'yen')).toMatchObject({ ok: false })
    expect(p.reqs).toHaveLength(0)
  })
})
