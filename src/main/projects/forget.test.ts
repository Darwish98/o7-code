import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { forgetProject } from './forget'
import { RunStore } from '../engine/store'
import type { RunEvent } from '../../shared/flows/runs'

let root: string
let store: RunStore
const id = (n: number): string => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const started = (runId: string, projectId: string): RunEvent =>
  ({ type: 'run.started', at: 1, runId, projectId, projectName: projectId, projectPath: `/${projectId}`, flowSlug: 'f', blueprint: { nodes: [], edges: [] }, inputs: {}, ceilingUsd: 1 }) as unknown as RunEvent
const finished = (runId: string): RunEvent => ({ type: 'run.finished', at: 2, runId, status: 'failed', reason: 'x' }) as RunEvent

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'forget-test-'))
  store = new RunStore(path.join(root, 'runs'))
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('forgetting a project', () => {
  it("erases its runs, plan and scratch copies, stops what is running, and leaves other projects' alone", async () => {
    store.append(started(id(1), 'gone'))
    store.append(finished(id(1)))
    store.append(started(id(2), 'gone')) // still running
    store.append(started(id(3), 'kept'))
    // A scratch copy left by one of its runs, whose project folder no longer exists, and one of another project's.
    const wt = path.join(root, 'wt')
    fs.mkdirSync(path.join(wt, `${id(1).slice(0, 8)}-build`, 'src'), { recursive: true })
    fs.mkdirSync(path.join(wt, 'ffffffff-build'), { recursive: true })

    const cancelled: string[] = []
    const plans: string[] = []
    const done = await forgetProject('gone', {
      store,
      engine: { cancel: (r) => (cancelled.push(r), true), whenDone: async () => undefined },
      plans: { forget: (p) => void plans.push(p) },
      worktreeRoot: wt
    })

    expect(done.runs).toBe(2)
    expect(plans).toEqual(['gone'])
    expect(cancelled).toEqual([id(2)])
    expect(store.read(id(1))).toEqual([])
    expect(store.read(id(2))).toEqual([])
    expect(store.read(id(3))).toHaveLength(1)
    expect(fs.existsSync(path.join(wt, `${id(1).slice(0, 8)}-build`))).toBe(false)
    expect(fs.existsSync(path.join(wt, 'ffffffff-build'))).toBe(true)
  })
})
