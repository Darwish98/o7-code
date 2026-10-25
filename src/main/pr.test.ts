import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPrs, openPullRequest, prReadiness, recordPr, type Exec } from './pr'

/** A fake git + gh: each call is answered from a table and recorded. */
function fake(answers: Record<string, { code?: number; stdout?: string; stderr?: string }>): { exec: Exec; calls: { cmd: string; input?: string }[] } {
  const calls: { cmd: string; input?: string }[] = []
  const exec: Exec = async (cmd, args, _cwd, input) => {
    const key = [cmd, ...args].join(' ')
    calls.push({ cmd: key, input })
    const hit = Object.entries(answers).find(([k]) => key.startsWith(k))?.[1] ?? {}
    return { code: hit.code ?? 0, stdout: hit.stdout ?? '', stderr: hit.stderr ?? '' }
  }
  return { exec, calls }
}

const ready = { 'git remote get-url origin': { stdout: 'git@github.com:me/app.git\n' }, 'gh --version': {}, 'gh auth status': {} }

describe('landing through a pull request', () => {
  it('says the one thing to fix when it cannot open one', async () => {
    expect(await prReadiness('/r', fake({ 'git remote': { code: 2 } }).exec)).toEqual({ ok: false, reason: expect.stringMatching(/no "origin" remote/) })
    expect(await prReadiness('/r', fake({ ...ready, 'gh --version': { code: 1 } }).exec)).toEqual({ ok: false, reason: expect.stringMatching(/not installed/) })
    expect(await prReadiness('/r', fake({ ...ready, 'gh auth status': { code: 1 } }).exec)).toEqual({ ok: false, reason: expect.stringMatching(/gh auth login/) })
    expect(await prReadiness('/r', fake(ready).exec)).toEqual({ ok: true, remote: 'git@github.com:me/app.git' })
  })

  it('pushes the branch and opens the PR with the body over stdin, never on the command line', async () => {
    const f = fake({ ...ready, 'gh pr view': { code: 1 }, 'gh pr create': { stdout: 'Creating pull request…\nhttps://github.com/me/app/pull/42\n' } })
    const r = await openPullRequest({ cwd: '/r', branch: 'agentship/ab12-build', base: 'main', title: 'Add rate limiting', body: '## Receipt\nCost $0.92' }, f.exec)
    expect(r).toEqual({ ok: true, url: 'https://github.com/me/app/pull/42', number: 42, existed: false })
    expect(f.calls.map((c) => c.cmd)).toContain('git push --set-upstream origin refs/heads/agentship/ab12-build:refs/heads/agentship/ab12-build')
    const create = f.calls.find((c) => c.cmd.startsWith('gh pr create'))!
    expect(create.cmd).toBe('gh pr create --base main --head agentship/ab12-build --title Add rate limiting --body-file -')
    expect(create.input).toBe('## Receipt\nCost $0.92')
  })

  it('returns the PR already open for the branch instead of opening a second', async () => {
    const f = fake({ ...ready, 'gh pr view': { stdout: JSON.stringify({ url: 'https://github.com/me/app/pull/7', state: 'OPEN' }) } })
    expect(await openPullRequest({ cwd: '/r', branch: 'b', base: 'main', title: 't', body: 'b' }, f.exec)).toEqual({ ok: true, url: 'https://github.com/me/app/pull/7', number: 7, existed: true })
    expect(f.calls.some((c) => c.cmd.startsWith('git push'))).toBe(false)
  })

  it('a closed PR does not count; a failed push or a refusal is reported with what git or GitHub said', async () => {
    const closed = fake({ ...ready, 'gh pr view': { stdout: JSON.stringify({ url: 'https://github.com/me/app/pull/7', state: 'MERGED' }) }, 'git push': { code: 1, stderr: 'rejected: non-fast-forward' } })
    expect(await openPullRequest({ cwd: '/r', branch: 'b', base: 'main', title: 't', body: 'b' }, closed.exec)).toEqual({ ok: false, error: expect.stringContaining('non-fast-forward') })
    const refused = fake({ ...ready, 'gh pr view': { code: 1 }, 'gh pr create': { code: 1, stderr: 'base branch does not exist' } })
    expect(await openPullRequest({ cwd: '/r', branch: 'b', base: 'nope', title: 't', body: 'b' }, refused.exec)).toEqual({ ok: false, error: expect.stringContaining('base branch does not exist') })
  })

  it('remembers one PR per branch, newest wins', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-'))
    try {
      expect(loadPrs(dir)).toEqual([])
      recordPr(dir, { projectId: 'p', branch: 'b', url: 'u1', number: 1, at: 1 })
      recordPr(dir, { projectId: 'p', branch: 'b', url: 'u2', number: 2, at: 2 })
      recordPr(dir, { projectId: 'p', branch: 'c', url: 'u3', number: 3, at: 3 })
      expect(loadPrs(dir).map((r) => r.url)).toEqual(['u2', 'u3'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
