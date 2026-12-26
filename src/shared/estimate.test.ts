import { describe, expect, it } from 'vitest'
import { calibration, estimateLine, estimateShort, estimatePlan, limitTooLow, startCostUsd, suggestedLimit, typicalTaskUsd } from './estimate'
import { parsePlan } from './planGraph'
import { initialRun } from './planRun'

// The plan of the first real web run (3 Nov 2026): a first usable version, then juice.
const WEB = `- [ ] 1. **Playable reaction game.** A one-screen browser game.
      Done when: npm test passes.
      Kind: slice · Size: M
      Needs: none

- [ ] 2. **Juice.** Hit feedback that feels great.
      Done when: npm test passes.
      Kind: polish · Size: S
      Needs: 1
`
const tasks = parsePlan(WEB)
const OPTS = { projectId: 'p', planFile: 'planning/PLAN.md', base: 'main', test: 'npm test', landVia: 'local' as const, parallel: 2, limitUsd: 10, quality: 'balanced' as const }

describe('what a plan will probably cost', () => {
  it('brackets what the real run spent on the same two tasks', () => {
    // Spent for real at Balanced: $2.27 on the first version and $1.29 on the juice, $3.56 together.
    const e = estimatePlan(tasks, 'balanced')
    expect(e.tasks).toBe(2)
    expect(e.lowUsd).toBeLessThan(3.56)
    expect(e.highUsd).toBeGreaterThan(3.56)
    expect(e.calibrated).toBe(false)
  })

  it('costs less at Fast and more at Best, and only the settings that try the result out add polish', () => {
    const fast = estimatePlan(tasks, 'fast')
    const balanced = estimatePlan(tasks, 'balanced')
    const best = estimatePlan(tasks, 'best')
    expect(fast.highUsd).toBeLessThan(balanced.highUsd)
    expect(best.highUsd).toBeGreaterThan(balanced.highUsd)
    expect(fast.polishUsd).toBe(0)
    expect(balanced.polishUsd).toBeGreaterThan(0)
    expect(best.polishUsd).toBeGreaterThan(balanced.polishUsd)
  })

  it('counts only what is left to build', () => {
    const half = parsePlan(WEB.replace('- [ ] 1.', '- [x] 1.'))
    expect(estimatePlan(half, 'balanced').tasks).toBe(1)
    expect(estimatePlan(half, 'balanced').highUsd).toBeLessThan(estimatePlan(tasks, 'balanced').highUsd)
    expect(estimateLine(estimatePlan(parsePlan(WEB.replace(/- \[ \]/g, '- [x]')), 'balanced'))).toBe('')
  })

  it("corrects itself from this project's own landed tasks, within sane bounds", () => {
    const more = parsePlan(`${WEB}\n- [ ] 3. **Sound.** Synth sound.\n      Kind: polish · Size: S\n      Needs: 2\n`)
    const run = initialRun(more, OPTS, 1)
    const expected = typicalTaskUsd(more[0], 'balanced') + typicalTaskUsd(more[1], 'balanced')
    // The first two landed at twice the typical figure: the third is expected to cost twice as much too.
    const landed = { ...run, tasks: run.tasks.map((t, i) => (i < 2 ? { ...t, status: 'landed' as const, costUsd: i === 0 ? expected * 2 : 0.0001 } : t)) }
    expect(calibration(more, landed)).toBeCloseTo(2, 1)
    const plain = estimatePlan(more, 'balanced', run)
    const corrected = estimatePlan(more, 'balanced', landed)
    expect(corrected.calibrated).toBe(true)
    expect(corrected.tasks).toBe(1)
    expect(corrected.highUsd / plain.highUsd).toBeGreaterThan(0.5)
    // One landed task is not enough to trust, and a wild ratio is capped.
    expect(calibration(more, { ...run, tasks: run.tasks.map((t, i) => (i === 0 ? { ...t, status: 'landed' as const, costUsd: 99 } : t)) })).toBe(1)
    expect(calibration(more, { ...landed, tasks: landed.tasks.map((t) => ({ ...t, costUsd: t.costUsd * 100 })) })).toBe(3)
  })

  it('says it in one line, and warns when the limit would stop the plan early', () => {
    const e = estimatePlan(tasks, 'balanced')
    expect(estimateLine(e)).toMatch(/^Likely \$[\d.]+ to \$[\d.]+, plus up to \$[\d.]+ of polish$/)
    // One range in the plan's header: building only, the rest stays within the limit.
    expect(estimateShort(e)).toMatch(/^Likely \$[\d.]+ to \$[\d.]+$/)
    expect(estimateLine(e).startsWith(estimateShort(e))).toBe(true)
    expect(estimateLine(estimatePlan(tasks, 'fast'))).toMatch(/^Likely \$[\d.]+ to \$[\d.]+$/)
    expect(limitTooLow(e, 1)).toBe(true)
    expect(limitTooLow(e, 10)).toBe(false)
    expect(limitTooLow(e, 0)).toBe(false) // no limit set
  })

  // The two plans of the second benchmark pilot (12 Nov 2026), which both stopped at a $6 limit.
  const NOTES = parsePlan(`- [ ] 1. **One Box notes, end to end.** Everything asked for.
      Kind: slice · Size: L
      Needs: none

- [ ] 2. **Signature moments.** Tags, count, snippets and motion.
      Kind: polish · Size: M
      Needs: 1

- [ ] 3. **First minute.** Small screens and robustness.
      Kind: polish · Size: M
      Needs: 2
`)
  const EXPENSES = parsePlan(`- [ ] 1. **Log a line, see your month.** Everything asked for.
      Kind: slice · Size: L
      Needs: none

- [ ] 2. **Fix mistakes, keep data safe.** Edit, undo, export.
      Kind: feature · Size: M
      Needs: 1

- [ ] 3. **Any month, at a keystroke.** Month navigation.
      Kind: feature · Size: M
      Needs: 1, 2

- [ ] 4. **Make it feel alive.** Motion and finish.
      Kind: polish · Size: M
      Needs: 2, 3
`)

  it('proposes a limit the plan can finish inside, with a look at the result', () => {
    const notes = estimatePlan(NOTES, 'balanced')
    // Its first two tasks really cost $3.26 and $1.85: the typical figure for all three is about $7.
    expect(notes.typicalUsd).toBeGreaterThan(6)
    expect(notes.typicalUsd).toBeLessThan(8)
    expect(suggestedLimit(notes)).toBeGreaterThanOrEqual(Math.ceil(notes.typicalUsd + notes.lookUsd))
    expect(suggestedLimit(notes)).toBeLessThanOrEqual(12)
    // A larger plan is offered more, and a plan with nothing left to build is offered nothing.
    expect(suggestedLimit(estimatePlan(EXPENSES, 'balanced'))).toBeGreaterThan(suggestedLimit(notes))
    expect(suggestedLimit(estimatePlan(parsePlan(WEB.replace(/- \[ \]/g, '- [x]')), 'balanced'))).toBe(0)
    // Fast does not try the result out, so it keeps nothing back for a look.
    expect(estimatePlan(NOTES, 'fast').lookUsd).toBe(0)
  })

  it('warns at the limit the benchmark used, which stopped both plans', () => {
    expect(limitTooLow(estimatePlan(NOTES, 'balanced'), 6)).toBe(true)
    expect(limitTooLow(estimatePlan(EXPENSES, 'balanced'), 6)).toBe(true)
    expect(limitTooLow(estimatePlan(NOTES, 'balanced'), suggestedLimit(estimatePlan(NOTES, 'balanced')))).toBe(false)
  })

  it('says what a task needs before it is worth starting', () => {
    const run = initialRun(EXPENSES, { ...OPTS, limitUsd: 6 }, 1)
    // As it happened: $2.94 and $1.74 landed, $1.32 left, and task 3 was started, spent $0.69 and failed.
    const spent = { ...run, tasks: run.tasks.map((t, i) => (i < 2 ? { ...t, status: 'landed' as const, costUsd: i === 0 ? 2.94 : 1.74 } : t)) }
    expect(startCostUsd([EXPENSES[2]], EXPENSES, spent)).toBeGreaterThan(1.32)
    // The notes plan's second task had $2.74 left, was started, and landed for $1.85.
    const notes = initialRun(NOTES, { ...OPTS, limitUsd: 6 }, 1)
    const one = { ...notes, tasks: notes.tasks.map((t, i) => (i === 0 ? { ...t, status: 'landed' as const, costUsd: 3.26 } : t)) }
    expect(startCostUsd([NOTES[1]], NOTES, one)).toBeLessThan(2.74)
    // A chain built in one session needs what its tasks need together.
    expect(startCostUsd([NOTES[1], NOTES[2]], NOTES, one)).toBeCloseTo(2 * startCostUsd([NOTES[1]], NOTES, one), 5)
  })
})
