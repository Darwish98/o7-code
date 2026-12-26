import { describe, expect, it } from 'vitest'
import { journeyOf } from './journey'
import { parsePlan } from './planGraph'
import { initialRun, type PlanRunState } from './planRun'

const TEXT = `- [ ] 1. **Notebook.** A ruled page.
  - Done when: a task can be written.
- [ ] 2. **Pen stroke.** Cross it out.
  - Done when: a done task is struck through.
  - Needs: 1
`
const OPTS = { projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local' as const, parallel: 2, limitUsd: 10 }
const run = (): PlanRunState => initialRun(parsePlan(TEXT), OPTS, 1)
const shipped = (r: PlanRunState): PlanRunState => ({ ...r, tasks: r.tasks.map((t) => ({ ...t, status: 'landed' as const })) })

describe('journeyOf', () => {
  it('starts at Describe with no plan', () => {
    const j = journeyOf({ hasPlan: false, run: null })
    expect(j.at).toBe('describe')
    expect(j.steps.map((s) => s.state)).toEqual(['now', 'next', 'next', 'next', 'next', 'next'])
  })

  it('waits on Plan when a plan has no run', () => {
    expect(journeyOf({ hasPlan: true, run: null }).at).toBe('plan')
  })

  it('builds until every task has shipped, live while running', () => {
    const j = journeyOf({ hasPlan: true, run: run() })
    expect(j.at).toBe('build')
    expect(j.live).toBe(true)
    expect(j.steps.slice(0, 3).every((s) => s.state === 'done')).toBe(true)
  })

  it('checks once everything shipped, until each checked goal passes', () => {
    const done = shipped(run())
    expect(journeyOf({ hasPlan: true, run: done }).at).toBe('check')
    const failing = { ...done, qa: { ...done.qa!, checks: { M1: { verdict: 'pass' as const, saw: '' }, M2: { verdict: 'fail' as const, saw: '' } } } }
    expect(journeyOf({ hasPlan: true, run: failing }).at).toBe('check')
    const passing = { ...done, qa: { ...done.qa!, checks: { M1: { verdict: 'pass' as const, saw: '' } } } }
    expect(journeyOf({ hasPlan: true, run: passing }).at).toBe('preview')
  })

  it('lets a screen pin its own step', () => {
    expect(journeyOf({ hasPlan: false, run: null, at: 'pick' }).steps.map((s) => s.state)).toEqual(['done', 'now', 'next', 'next', 'next', 'next'])
  })
})
