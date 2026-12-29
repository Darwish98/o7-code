import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, session: {}, app: { getPath: () => os.tmpdir() } }))

import { readAsk } from '../../shared/film/film'
import { mayLoad } from './camera'
import { briefFile, copyAssets, putShot } from './material'

let dir = ''
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = ''
})

it('the page has its own folder and nothing else', () => {
  const room = path.join(os.tmpdir(), 'films', 'p1')
  const url = (...p: string[]): string => pathToFileURL(path.join(room, ...p)).href
  expect(mayLoad(url('index.html'), room)).toBe(true)
  expect(mayLoad(url('assets', 'logo.svg'), room)).toBe(true)
  expect(mayLoad('data:image/png;base64,AA', room)).toBe(true)
  expect(mayLoad(url('..', 'p2', 'index.html'), room)).toBe(false)
  expect(mayLoad(pathToFileURL(path.join(os.homedir(), '.ssh', 'id_rsa')).href, room)).toBe(false)
  expect(mayLoad('https://example.com/a.js', room)).toBe(false)
  expect(mayLoad('wss://example.com', room)).toBe(false)
  expect(mayLoad('file://server/share/a.png', room)).toBe(false)
})

it('copies the fonts and pictures git knows, and nothing else', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-film-'))
  const project = path.join(dir, 'project')
  const put = (f: string, bytes: string | Buffer = 'x'): void => {
    fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true })
    fs.writeFileSync(path.join(project, f), bytes)
  }
  put('src/logo.svg')
  put('public/fonts/Inter.woff2')
  put('src/app.ts')
  put('dist/logo.png')
  put('public/huge.png', Buffer.alloc(2_100_000))
  execFileSync('git', ['init', '-q'], { cwd: project })
  execFileSync('git', ['add', '-A', '-f'], { cwd: project, stdio: 'ignore' })
  put('private-photo.jpg')
  const to = path.join(dir, 'assets')
  expect(await copyAssets(project, to)).toEqual(['fonts_Inter.woff2', 'logo.svg'])
  expect(fs.readdirSync(to).sort()).toEqual(['fonts_Inter.woff2', 'logo.svg'])
})

it('keeps one picture of the person’s own, the last one they took', () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-film-'))
  const shots = path.join(dir, 'shots')
  expect(putShot('', shots)).toBe('')
  expect(putShot('data:image/png;base64,AAAA', shots)).toBe('yours.png')
  expect(putShot('data:image/jpeg;base64,AAAA', shots)).toBe('yours.jpg')
  expect(fs.readdirSync(shots)).toEqual(['yours.jpg'])
})

it('the brief says what works, and claims nothing where nothing was checked', () => {
  const some = briefFile(readAsk({ projectId: 'p', name: 'Corner Shop', line: 'Bread, put by.', goals: ['Put one by'], link: 'https://shop.example', note: 'Show the bread' }), ['logo.svg'], ['app-wide.jpg'])
  for (const w of ['# Corner Shop', 'Bread, put by.', '- Put one by', 'https://shop.example', '- app-wide.jpg', '- logo.svg', 'Show the bread']) expect(some).toContain(w)
  const none = briefFile(readAsk({ projectId: 'p', name: 'X' }), [], [])
  expect(none).toContain('show only what the code clearly does')
  expect(none).not.toContain('What the person asked for')
})
