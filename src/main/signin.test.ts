import { describe, expect, it } from 'vitest'
import { asksForCode, codeOk, parseAuthStatus, signInUrl } from './signin'

describe('signing in to Claude from the app', () => {
  it('reads only yes or no from claude auth status', () => {
    expect(parseAuthStatus('{"loggedIn": true, "authMethod": "claude.ai"}')).toBe('in')
    expect(parseAuthStatus('{\n  "loggedIn": false,\n  "authMethod": "none"\n}')).toBe('out')
    expect(parseAuthStatus('warning: something\n{"loggedIn": false}')).toBe('out')
    expect(parseAuthStatus('error: unknown command "auth"')).toBe('unknown')
    expect(parseAuthStatus('{"other": 1}')).toBe('unknown')
  })

  it('offers only Anthropic pages to open', () => {
    expect(signInUrl('Opening browser… If it did not open, visit: https://claude.ai/oauth/authorize?code=true&client_id=x\n')).toBe('https://claude.ai/oauth/authorize?code=true&client_id=x')
    expect(signInUrl('\x1b[1mhttps://console.anthropic.com/oauth/authorize?x=1\x1b[0m')).toBe('https://console.anthropic.com/oauth/authorize?x=1')
    expect(signInUrl('visit https://evil.example/claude.ai/login')).toBeNull()
    expect(signInUrl('visit https://claude.ai.evil.example/login')).toBeNull()
    expect(signInUrl('no address here')).toBeNull()
  })

  it('knows when the page hands out a code, and takes nothing else', () => {
    expect(asksForCode('Paste code here if prompted >')).toBe(true)
    expect(asksForCode('Waiting for the browser…')).toBe(false)
    expect(codeOk('  abcDEF123-_#state.xyz  ')).toBe(true)
    expect(codeOk('abc\nrm -rf /')).toBe(false)
    expect(codeOk('a b')).toBe(false)
    expect(codeOk('ab')).toBe(false)
  })
})
