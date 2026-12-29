import { describe, expect, it } from 'vitest'
import { mergeJson, retick, untick } from './mergeRules'

const j = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`

describe('merging JSON key by key', () => {
  it('keeps what each side added, in place', () => {
    const base = { app: { title: 'A', save: 'Save' }, z: 1 }
    const ours = { app: { title: 'A', open: 'Open', save: 'Save' }, z: 1 }
    const theirs = { app: { title: 'A', close: 'Close', save: 'Keep' }, z: 1 }
    expect(mergeJson('src/i18n/en.json', j(base), j(ours), j(theirs))).toBe(j({ app: { title: 'A', close: 'Close', open: 'Open', save: 'Keep' }, z: 1 }))
  })

  it('leaves a real disagreement, a list both changed, and a file in a style it cannot reproduce', () => {
    expect(mergeJson('a.json', j({ t: 1 }), j({ t: 2 }), j({ t: 3 }))).toBeNull()
    expect(mergeJson('a.json', j({ t: [1] }), j({ t: [1, 2] }), j({ t: [1, 3] }))).toBeNull()
    expect(mergeJson('a.json', j({ t: 1, u: 1 }), j({ u: 1 }), j({ t: 2, u: 1 }))).toBeNull() // removed here, changed there
    expect(mergeJson('a.json', '{"a":1}', '{ "a": 2 }', '{"a":1,"b":2}')).toBeNull()
  })

  it('takes the higher version of a package both sides moved', () => {
    const p = (v: string, more = {}): string => j({ name: 'x', dependencies: { react: v, ...more } })
    expect(mergeJson('package.json', p('^18.0.0'), p('^19.1.0', { zod: '^4.0.0' }), p('^19.0.0', { idb: '^8.0.0' }))).toBe(p('^19.1.0', { idb: '^8.0.0', zod: '^4.0.0' }))
    expect(mergeJson('package.json', p('^18.0.0'), p('github:a/b'), p('^19.0.0'))).toBeNull()
  })

  it('takes a locked package whole, never half of each', () => {
    const l = (v: string, sum: string): string => j({ packages: { '': { dependencies: { a: '^1.0.0' } }, 'node_modules/a': { version: v, integrity: sum } } })
    expect(mergeJson('package-lock.json', l('1.0.0', 'x'), l('1.1.0', 'y'), l('1.2.0', 'z'))).toBe(l('1.2.0', 'z'))
  })
})

describe('the plan checklist', () => {
  it('ticks what either side finished, and leaves what one unticked on purpose', () => {
    const plan = (a: string, b: string, c: string): string => `- [${a}] 1. One\n- [${b}] 2. Two\n- [${c}] 3. Three\n`
    const [base, ours, theirs] = [plan(' ', ' ', 'x'), plan('x', ' ', ' '), plan(' ', 'x', 'x')]
    expect(untick(ours)).toBe(plan(' ', ' ', ' '))
    expect(retick(untick(base), base, ours, theirs)).toBe(plan('x', 'x', ' '))
  })
})
