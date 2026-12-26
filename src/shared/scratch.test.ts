import { describe, expect, it } from 'vitest'
import { isScratchCheckout } from './board'
import { isBuiltInFlow, LAND_FLOW, PLAN_QA_FLOW, PLAN_TASK_FLOW } from './flows/patterns'

describe('what is not a project, and what has no flow file', () => {
  it('knows an agent scratch copy, and a folder inside one, from a real project', () => {
    expect(isScratchCheckout(String.raw`C:\Users\me\AppData\Roaming\Agent Ship\worktrees\6a2a9da5-build`)).toBe(true)
    expect(isScratchCheckout('C:/Users/me/AppData/Roaming/Agent Ship/worktrees/418bef97-merge/src')).toBe(true)
    expect(isScratchCheckout('/tmp/agentship-e2e-2HnC9W/userdata/worktrees/f397e526-build-c1-a1')).toBe(true)
    expect(isScratchCheckout(String.raw`C:\Users\me\Documents\World Simulator`)).toBe(false)
    // A project that happens to have a folder called worktrees is still a project.
    expect(isScratchCheckout(String.raw`C:\code\worktrees\my-app`)).toBe(false)
  })

  it('knows the flows Agent Ship runs itself, which have no file to open in the editor', () => {
    for (const slug of [LAND_FLOW, PLAN_TASK_FLOW, PLAN_QA_FLOW]) expect(isBuiltInFlow(slug)).toBe(true)
    expect(isBuiltInFlow('autopilot')).toBe(false)
  })
})
