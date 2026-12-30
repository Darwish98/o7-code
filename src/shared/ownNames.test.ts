import { describe, expect, it } from 'vitest'
import { isOwnBranch, OWN_MERGE, ownBranch, ownFile, TASK_TRAILER, TASK_TRAILER_LINE } from './ownNames'

const having = (...files: string[]) => (rel: string): boolean => files.includes(rel)

describe('names from before the rename', () => {
  it('makes new branches under the new name, and knows the old ones as its own', () => {
    expect(ownBranch('ab12-build')).toBe('o7/ab12-build')
    expect(isOwnBranch(ownBranch('ab12-build'))).toBe(true)
    expect(isOwnBranch('agentship/ab12-build')).toBe(true)
    for (const theirs of ['main', 'o7', 'o7-ideas', 'agentship', 'feature/o7/x', '']) expect(isOwnBranch(theirs)).toBe(false)
  })

  it('reads the task a landing names, under either name', () => {
    for (const name of [TASK_TRAILER, 'Agent-Ship-Task']) expect(TASK_TRAILER_LINE.exec(`Land task 2: x\n\n${name}: 2, 3`)?.[1]).toBe('2, 3')
    expect(TASK_TRAILER_LINE.test('Some-Task: 2')).toBe(false)
    expect(OWN_MERGE.test("Merge branch 'agentship/a-build'")).toBe(true)
    expect(OWN_MERGE.test("Merge branch 'o7/a-build'")).toBe(true)
    expect(OWN_MERGE.test("Merge branch 'o7-ideas'")).toBe(false)
  })

  it('keeps using a file where the project already has it, and puts new ones in the new folder', () => {
    expect(ownFile('run.json', having())).toBe('.o7/run.json')
    expect(ownFile('run.json', having('.agentship/run.json'))).toBe('.agentship/run.json')
    expect(ownFile('run.json', having('.agentship/run.json', '.o7/run.json'))).toBe('.o7/run.json')
    expect(ownFile('flows', having('.agentship/run.json'))).toBe('.o7/flows')
  })
})
