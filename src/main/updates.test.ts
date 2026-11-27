import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { newer, type UpdateState } from '../shared/release'
import { latestRelease, UpdateManager, type Updater } from './updates'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentship-updates-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

/** A stand-in for electron-updater: downloads in three steps, or fails. */
function fakeUpdater(fail?: string): Updater & { installed: boolean } {
  const on: Record<string, ((x: never) => void)[]> = {}
  const fire = (e: string, x?: unknown): void => (on[e] ?? []).forEach((f) => f(x as never))
  return {
    autoDownload: true,
    autoInstallOnAppQuit: false,
    installed: false,
    on(event: string, fn: (x: never) => void) {
      ;(on[event] ??= []).push(fn)
      return this
    },
    async checkForUpdates() {
      if (fail) throw new Error(fail)
      return {}
    },
    async downloadUpdate() {
      for (const percent of [30, 70, 100]) fire('download-progress', { percent })
      fire('update-downloaded')
      return []
    },
    quitAndInstall() {
      this.installed = true
    }
  } as Updater & { installed: boolean }
}

const manager = (o: Partial<ConstructorParameters<typeof UpdateManager>[0]> = {}): { m: UpdateManager; seen: UpdateState[] } => {
  const seen: UpdateState[] = []
  const m = new UpdateManager({
    current: '0.2.0',
    packaged: true,
    platform: 'win32',
    settingsFile: path.join(dir, `updates-${Math.random()}.json`),
    emit: (s) => seen.push(s),
    fetchLatest: async () => ({ version: '0.3.0', notes: '- New things', url: 'https://github.com/Darwish98/Agent-ship/releases/tag/v0.3.0' }),
    ...o
  })
  return { m, seen }
}

describe('which version is newer', () => {
  it('compares versions as numbers, ignores a leading v, and puts a pre-release before its release', () => {
    expect(newer('0.3.0', '0.2.0')).toBe(true)
    expect(newer('v1.10.0', '1.9.2')).toBe(true)
    expect(newer('0.2.0', '0.2.0')).toBe(false)
    expect(newer('0.2.0', '0.10.0')).toBe(false)
    expect(newer('1.0.0', '1.0.0-beta.2')).toBe(true)
    expect(newer('1.0.0-beta.2', '1.0.0')).toBe(false)
  })
})

describe('updating the app', () => {
  it('finds a newer release, downloads it with progress, and restarts into it', async () => {
    const u = fakeUpdater()
    const { m, seen } = manager({ updater: () => u })
    expect((await m.check()).status).toBe('available')
    expect(m.get()).toMatchObject({ current: '0.2.0', latest: '0.3.0', notes: '- New things' })
    await m.download()
    expect(seen.filter((s) => s.status === 'downloading').map((s) => s.progress)).toEqual([0, 0.3, 0.7, 1])
    expect(m.get().status).toBe('ready')
    // Never downloads by itself on the updater's own say: Agent Ship asks.
    expect(u.autoDownload).toBe(false)
    expect(u.autoInstallOnAppQuit).toBe(true)
    m.install()
    expect(u.installed).toBe(true)
  })

  it('says when it is up to date, and plainly when there is no release to read', async () => {
    expect((await manager({ fetchLatest: async () => ({ version: '0.2.0', notes: '', url: '' }) }).m.check()).status).toBe('up-to-date')
    const none = await manager({ fetchLatest: () => latestRelease(async () => new Response('', { status: 404 })) }).m.check()
    expect(none).toMatchObject({ status: 'error', error: expect.stringMatching(/public/) })
  })

  it('reads the newest release from GitHub, without the v in its tag', async () => {
    const r = await latestRelease(async () => new Response(JSON.stringify({ tag_name: 'v0.4.1', body: 'Notes', html_url: 'https://github.com/Darwish98/Agent-ship/releases/tag/v0.4.1' }), { status: 200 }))
    expect(r).toEqual({ version: '0.4.1', notes: 'Notes', url: 'https://github.com/Darwish98/Agent-ship/releases/tag/v0.4.1' })
  })

  it('opens the release page where the app cannot replace itself: macOS unsigned, or a development run', async () => {
    for (const o of [{ platform: 'darwin' as const }, { packaged: false }]) {
      const opened: string[] = []
      const { m } = manager({ ...o, updater: () => fakeUpdater(), openUrl: (u) => opened.push(u) })
      expect(m.get().manual).toBeTruthy()
      await m.check()
      await m.download()
      expect(opened).toEqual(['https://github.com/Darwish98/Agent-ship/releases/tag/v0.3.0'])
      expect(m.get().status).toBe('available')
    }
  })

  it('says what to do when the download fails', async () => {
    const { m } = manager({ updater: () => fakeUpdater('Cannot find latest.yml in the latest release artifacts') })
    await m.check()
    expect(await m.download()).toMatchObject({ status: 'error', error: expect.stringMatching(/release page/) })
  })

  it('remembers the auto-update choice, and with it on downloads a new version at start', async () => {
    const file = path.join(dir, 'auto.json')
    const first = manager({ settingsFile: file })
    expect(first.m.get().auto).toBe(false)
    first.m.setAuto(true)
    const u = fakeUpdater()
    const again = manager({ settingsFile: file, updater: () => u })
    expect(again.m.get().auto).toBe(true)
    await again.m.onStart()
    expect(again.m.get().status).toBe('ready')
    // Off: starting does nothing at all.
    const off = manager({ updater: () => fakeUpdater() })
    await off.m.onStart()
    expect(off.m.get().status).toBe('idle')
  })
})
