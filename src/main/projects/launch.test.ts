import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lookForLaunch, readHead } from './launch'

describe('looking at a project the way a stranger does', () => {
  let dir: string
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
  const put = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-launch-'))
    git('init', '-q')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('sees a starter project for what it is', async () => {
    put('index.html', '<head><link rel="icon" type="image/svg+xml" href="/vite.svg" /><title>Vite + React</title></head>')
    put('README.md', `# React + Vite\n\n${'word '.repeat(80)}`)
    git('add', '-A')
    expect(await lookForLaunch(dir)).toEqual({ web: true, title: 'Vite + React', description: '', picture: false, icon: false, readme: false, remote: false, link: '', keys: [] })
  })

  it('sees one that is ready', async () => {
    put('index.html', `<head><link rel="icon" href="/ink.svg"><title>Ink &amp; Notes</title><meta content="A calm place for notes" name="description"><meta property="og:image" content="/og.png"></head>`)
    put('README.md', `# Ink\n\n${'word '.repeat(80)}`)
    put('package.json', '{"homepage":"https://ink.example"}')
    git('add', '-A')
    git('remote', 'add', 'origin', 'https://example.com/ink.git')
    expect(await lookForLaunch(dir)).toEqual({ web: true, title: 'Ink & Notes', description: 'A calm place for notes', picture: true, icon: true, readme: true, remote: true, link: 'https://ink.example', keys: [] })
  })

  it('finds keys in the code, but not in files git leaves out', async () => {
    const key = `sk-ant-${'a1'.repeat(20)}`
    put('.gitignore', '.env.local\n')
    put('.env.local', `KEY=${key}`)
    put('src/api.js', `const key = '${key}'`)
    put('.env', 'A=1')
    put('ok.js', "const key = process.env.KEY // like sk-ant-...")
    git('add', '-A')
    expect((await lookForLaunch(dir)).keys.sort()).toEqual(['.env', 'src/api.js'])
  })

  it('has an answer for a folder with nothing in it', async () => {
    expect(await lookForLaunch(dir)).toMatchObject({ web: false, readme: false, keys: [] })
  })

  it('reads a Next.js page head', () => {
    const next = `export const metadata: Metadata = { title: 'Ink', description: "Notes, calmly", openGraph: { images: ['/og.png'] } }`
    expect(readHead(next)).toEqual({ title: 'Ink', description: 'Notes, calmly', picture: true, icon: false })
  })
})
