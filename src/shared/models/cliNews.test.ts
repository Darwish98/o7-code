import { describe, expect, it } from 'vitest'
import { claudeModel, cliNews, versionIn } from './cliNews'

describe('which models this computer can run', () => {
  it('reads a model id as a person says it', () => {
    expect(claudeModel('claude-opus-5-6')).toEqual({ tier: 'opus', name: 'Opus 5.6' })
    expect(claudeModel('claude-haiku-4-5-20251001')?.name).toBe('Haiku 4.5')
    expect(claudeModel('claude-sonnet-5')?.name).toBe('Sonnet 5')
    expect(claudeModel('claude-sonnet-4-20250514')?.name).toBe('Sonnet 4')
    expect(claudeModel('<synthetic>')).toBeNull()
  })

  it('finds the version in what each CLI prints', () => {
    expect(versionIn('2.1.310 (Claude Code)')).toBe('2.1.310')
    expect(versionIn('codex-cli 0.172.0\n')).toBe('0.172.0')
    expect(versionIn('command not found')).toBe('')
  })

  it('an old Claude Code: says which models an update brings, and which run now', () => {
    const n = cliNews('anthropic', '2.1.310', '2.1.358', { opus: { id: 'claude-opus-5-5', version: '2.1.310' }, sonnet: { id: 'claude-sonnet-5-5', version: '2.1.310' } })
    expect(n.brings).toEqual(['Opus 5.6', 'Sonnet 5.6'])
    expect(n.runs).toEqual(['Opus 5.5', 'Sonnet 5.5'])
    expect(n.behind).toBe(true)
    // The models are known to need it, even when the newest version could not be asked for.
    expect(cliNews('anthropic', '2.1.310', undefined).behind).toBe(true)
  })

  it('after an update: the new models, not what the old version answered with', () => {
    const n = cliNews('anthropic', '2.1.358', '2.1.358', { opus: { id: 'claude-opus-5-5', version: '2.1.310' } })
    expect(n).toMatchObject({ behind: false, brings: [], runs: ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'] })
  })

  it('a model newer than this Agent Ship knows is shown by what it answered with', () => {
    expect(cliNews('anthropic', '2.2.0', undefined, { opus: { id: 'claude-opus-6', version: '2.2.0' } }).runs[0]).toBe('Opus 6')
  })

  it('Codex: behind or not, with no claim about models', () => {
    expect(cliNews('openai', '0.172.0', '0.180.0')).toMatchObject({ behind: true, brings: [], runs: [] })
    expect(cliNews('openai', '0.180.0', '0.180.0').behind).toBe(false)
    expect(cliNews('openai', '0.180.0', undefined).behind).toBe(false)
  })
})
