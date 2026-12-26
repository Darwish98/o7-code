import { describe, expect, it } from 'vitest'
import { estimateLine, estimatePlan } from './estimate'
import { addTask, editTask, parsePlan, taskBrief } from './planGraph'
import { afterBuildOf, defaultAfterBuild, initialRun, lookRounds, parseAfterBuild, pickFixes, statusLine, wantsQa, type PlanRunState, type SuggestedFix } from './planRun'

const PLAN = '- [ ] 1. **Game.** Make it.\n      Needs: none\n'
const OPTS = { projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local' as const, parallel: 2, limitUsd: 0 }
const fix = (title: string): SuggestedFix => ({ title, detail: '', doneWhen: 'it shows', inApp: '', kind: 'ui', size: 'S' })
const landed = (r: PlanRunState): PlanRunState => ({ ...r, tasks: r.tasks.map((t) => ({ ...t, status: 'landed' as const })) })

describe('what happens after building', () => {
  it('a new plan suggests fixes, except at Fast, which stops', () => {
    expect(defaultAfterBuild('balanced')).toBe('suggest')
    expect(defaultAfterBuild('best')).toBe('suggest')
    expect(defaultAfterBuild('fast')).toBe('off')
    expect(parseAfterBuild('auto')).toBe('auto')
    expect(parseAfterBuild('sometimes', 'fast')).toBe('off')
    // A run from before the choice existed fixed things by itself, and still does.
    expect(afterBuildOf({})).toBe('auto')
  })

  it('looks: none when off; Suggest at least one; Auto at least two, since its last look only scores', () => {
    expect(lookRounds('best', 'off')).toBe(0)
    expect(lookRounds('fast', 'suggest')).toBe(1)
    expect(lookRounds('balanced', 'suggest')).toBe(2)
    expect(lookRounds('fast', 'auto')).toBe(2)
    expect(lookRounds('best', 'auto')).toBe(4)
  })

  it('Off never looks; Suggest looks once everything landed, and not while fixes wait for the person', () => {
    const tasks = parsePlan(PLAN)
    expect(wantsQa(landed(initialRun(tasks, { ...OPTS, quality: 'best', afterBuild: 'off' }, 1)))).toBe(false)
    const run = landed(initialRun(tasks, { ...OPTS, quality: 'balanced', afterBuild: 'suggest' }, 1))
    expect(wantsQa(run)).toBe(true)
    const waiting: PlanRunState = { ...run, status: 'finished', qa: { ...run.qa!, round: 1, status: 'review', scores: { works: 7, looks: 5, feels: 6 }, suggested: [fix('A'), fix('B')] } }
    expect(wantsQa(waiting)).toBe(false)
    expect(statusLine(waiting)).toBe('All 1 shipped. Rated works 7, looks 5, feels 6 of 10. 2 fixes suggested: pick which to build')
  })

  it('only the fixes picked, by their place in the list', () => {
    const list = [fix('A'), fix('B'), fix('C')]
    expect(pickFixes(list, [2, 0, 0, 9, -1, 1.5, '1']).map((f) => f.title)).toEqual(['A', 'C'])
    expect(pickFixes(undefined, [0])).toEqual([])
  })

  it('a fix keeps the mark of the try-out it came from, through edits, and builders never see it', () => {
    const { text, id } = addTask(PLAN, 'Phone layout', 'no sideways scroll', ['1'], { kind: 'ui', size: 'S', polishRound: 2 })
    expect(text).toContain('Kind: ui · Size: S · From: try-out 2')
    expect(parsePlan(text).find((t) => t.id === id)!.polishRound).toBe(2)
    expect(parsePlan(editTask(text, id, { title: 'Phone and tablet layout' })).find((t) => t.id === id)!.polishRound).toBe(2)
    expect(taskBrief(text, id)).not.toContain('try-out')
    expect(parsePlan(PLAN)[0].polishRound).toBeUndefined()
  })

  it('the estimate says what trying it out costs, and polish only when it is automatic', () => {
    const tasks = parsePlan(PLAN)
    expect(estimateLine(estimatePlan(tasks, 'balanced', null, 'suggest'))).toMatch(/^Likely \$[\d.]+ to \$[\d.]+, plus about \$[\d.]+ to try it out$/)
    expect(estimateLine(estimatePlan(tasks, 'balanced', null, 'auto'))).toMatch(/plus up to \$[\d.]+ of polish$/)
    expect(estimateLine(estimatePlan(tasks, 'balanced', null, 'off'))).toMatch(/^Likely \$[\d.]+ to \$[\d.]+$/)
    expect(estimatePlan(tasks, 'balanced', null, 'off').lookUsd).toBe(0)
  })
})
