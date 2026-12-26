import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { brief, CREW, fillIn, parseAgent } from './crew'
import { DESIGN_FILE, DIRECTION_FILE, OVERVIEW_FILE, PLAN_FILE, PLANNING_DIR } from './plan/planTemplate'
import type { Role } from './models/router'

const JOBS: readonly Role[] = ['interview', 'director', 'planner', 'build', 'review', 'qa', 'merge', 'classify']
const agentsDir = path.resolve(import.meta.dirname, '../../agents')

describe('the crew', () => {
  it('has one readable file per agent, each with a real model job', () => {
    const files = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md') && f !== 'README.md').map((f) => f.slice(0, -3))
    expect(Object.keys(CREW).sort()).toEqual(files.sort())
    for (const member of Object.values(CREW)) {
      expect(member.jobs.length).toBeGreaterThan(0)
      for (const job of member.jobs) expect(JOBS).toContain(job)
      expect(Object.keys(member.parts).length).toBeGreaterThan(0)
      for (const text of Object.values(member.parts)) expect(text.trim()).not.toBe('')
    }
  })

  it('is listed in agents/README.md, every one of it', () => {
    const readme = fs.readFileSync(path.join(agentsDir, 'README.md'), 'utf8')
    for (const name of Object.keys(CREW)) expect(readme).toContain(`[${name}](${name}.md)`)
  })

  it('names the planning files where the app keeps them', () => {
    // The agent files write these paths out, so they read plainly; this keeps them true.
    expect([PLANNING_DIR, OVERVIEW_FILE, DIRECTION_FILE, DESIGN_FILE, PLAN_FILE]).toEqual([
      'planning',
      'planning/OVERVIEW.md',
      'planning/DIRECTION.md',
      'planning/DESIGN.md',
      'planning/PLAN.md'
    ])
  })

  it('says which part is missing instead of sending an empty brief', () => {
    expect(() => brief('judge', 'nope')).toThrow('agents/judge.md has no part "nope"')
  })
})

describe('reading an agent file', () => {
  const file = '---\r\nname: x\r\ntitle: X\r\njob: build, review\r\naccess: edit\r\nruns: Now.\r\n---\r\n\r\n<!-- part: main -->\r\nHello {{who}}.\r\n\r\n<!-- part: tail -->\r\nBye.\r\n'

  it('takes the header and the parts, whatever the line endings', () => {
    const a = parseAgent('x', file)
    expect(a).toMatchObject({ name: 'x', title: 'X', jobs: ['build', 'review'], access: 'edit', runs: 'Now.' })
    expect(a.parts).toEqual({ main: 'Hello {{who}}.', tail: 'Bye.' })
  })

  it('refuses a file whose name, access or parts are wrong', () => {
    expect(() => parseAgent('y', file)).toThrow('its name is "x"')
    expect(() => parseAgent('x', file.replace('access: edit', 'access: all'))).toThrow('access is read or edit')
    expect(() => parseAgent('x', file.replace('<!-- part: tail -->', '<!-- part: main -->'))).toThrow('two parts')
    expect(() => parseAgent('x', 'Hello')).toThrow('--- header')
  })
})

describe('filling in', () => {
  it('fills what it is given and leaves the rest for the run engine', () => {
    expect(fillIn('Plan {{plan}}, task {{task}}.', { task: 'T' })).toBe('Plan {{plan}}, task T.')
  })

  it('never reads what it put in for more placeholders', () => {
    expect(fillIn('{{a}} {{b}}', { a: '{{b}}', b: 'x' })).toBe('{{b}} x')
  })

  it('leaves out an optional line with nothing to say, and keeps it otherwise', () => {
    expect(fillIn('one\n{{extra?}}\ntwo', { extra: '' })).toBe('one\ntwo')
    expect(fillIn('one\n{{extra?}}\ntwo', { extra: 'mid' })).toBe('one\nmid\ntwo')
    expect(fillIn('one\n{{extra?}}\ntwo')).toBe('one\n{{extra?}}\ntwo')
  })
})
