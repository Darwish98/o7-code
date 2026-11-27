// Updating the installed app to the newest GitHub release. The newest version is read from GitHub's public
// releases API (it works in a development run too, so the panel can always say what is newest); downloading
// and installing are electron-updater's, from the same release, in an installed app on Windows and Linux.
// macOS will not let an app that is not code-signed replace itself, so there the release page is opened.
import fs from 'node:fs'
import { newer, RELEASE_REPO, RELEASES_URL, type UpdateState } from '../shared/release'

/** The part of electron-updater's autoUpdater this uses (a stand-in in tests). */
export interface Updater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(silent?: boolean, forceRunAfter?: boolean): void
  on(event: 'download-progress', fn: (p: { percent: number }) => void): unknown
  on(event: 'update-downloaded', fn: () => void): unknown
  on(event: 'error', fn: (err: Error) => void): unknown
}

export interface Release {
  version: string
  notes: string
  url: string
}

/** The newest published release, from GitHub's public API, or why it could not be read. */
export async function latestRelease(fetcher: typeof fetch = fetch): Promise<Release | { error: string }> {
  try {
    const res = await fetcher(`https://api.github.com/repos/${RELEASE_REPO.owner}/${RELEASE_REPO.repo}/releases/latest`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'Agent-Ship-Updater' }
    })
    if (res.status === 404) return { error: 'No release found. The repository has to be public, with at least one release.' }
    if (!res.ok) return { error: `GitHub answered ${res.status}. Try again later.` }
    const r = (await res.json()) as { tag_name?: string; name?: string; body?: string; html_url?: string }
    const version = String(r.tag_name ?? r.name ?? '').replace(/^v/i, '')
    if (!version) return { error: 'The newest release has no version.' }
    return { version, notes: String(r.body ?? '').trim().slice(0, 1200), url: String(r.html_url ?? RELEASES_URL) }
  } catch (err) {
    return { error: `Could not reach GitHub: ${(err as Error).message}` }
  }
}

/**
 * The newest release from an update server's own file (latest.yml), in place of GitHub: a test seam, so the
 * whole download can be tried against a local server.
 */
export async function latestFromFeed(url: string, fetcher: typeof fetch = fetch): Promise<Release | { error: string }> {
  try {
    const res = await fetcher(`${url.replace(/\/+$/, '')}/latest.yml`)
    if (!res.ok) return { error: `The update server answered ${res.status}.` }
    const version = /^version:\s*['"]?([^\s'"]+)/m.exec(await res.text())?.[1]
    return version ? { version, notes: '', url } : { error: 'The update file names no version.' }
  } catch (err) {
    return { error: `Could not reach the update server: ${(err as Error).message}` }
  }
}

export class UpdateManager {
  private state: UpdateState
  private wired = false

  constructor(
    private readonly d: {
      current: string
      /** An installed app (false in a development run). */
      packaged: boolean
      platform: NodeJS.Platform
      /** Where the auto-update choice is kept. */
      settingsFile: string
      emit: (s: UpdateState) => void
      fetchLatest?: () => Promise<Release | { error: string }>
      /** electron-updater's autoUpdater; loaded only where it is used. */
      updater?: () => Updater
      openUrl?: (url: string) => void
    }
  ) {
    const manual = !d.packaged ? 'This is a development run: updates install in the installed app.' : d.platform === 'darwin' ? 'macOS only lets a code-signed app update itself: download the new version from the release page.' : undefined
    this.state = { current: d.current, status: 'idle', auto: this.readAuto(), ...(manual ? { manual } : {}) }
  }

  get(): UpdateState {
    return this.state
  }

  private set(patch: Partial<UpdateState>): UpdateState {
    this.state = { ...this.state, ...patch }
    if (patch.status && patch.status !== 'error') delete this.state.error
    this.d.emit(this.state)
    return this.state
  }

  private readAuto(): boolean {
    try {
      return Boolean((JSON.parse(fs.readFileSync(this.d.settingsFile, 'utf8')) as { auto?: unknown }).auto)
    } catch {
      return false
    }
  }

  setAuto(auto: boolean): UpdateState {
    try {
      fs.writeFileSync(this.d.settingsFile, JSON.stringify({ auto }))
    } catch {
      // Kept for this run.
    }
    return this.set({ auto })
  }

  /** Asks GitHub for the newest release. */
  async check(): Promise<UpdateState> {
    if (this.state.status === 'downloading' || this.state.status === 'ready') return this.state
    this.set({ status: 'checking' })
    const r = await (this.d.fetchLatest ?? latestRelease)()
    if ('error' in r) return this.set({ status: 'error', error: r.error, checkedAt: Date.now() })
    return this.set({ latest: r.version, notes: r.notes, url: r.url, checkedAt: Date.now(), status: newer(r.version, this.d.current) ? 'available' : 'up-to-date' })
  }

  /** Downloads the newest release in the background; it installs when the app restarts or quits. */
  async download(): Promise<UpdateState> {
    if (this.state.status !== 'available') return this.state
    if (this.state.manual || !this.d.updater) {
      this.d.openUrl?.(this.state.url ?? RELEASES_URL)
      return this.state
    }
    const u = this.d.updater()
    if (!this.wired) {
      this.wired = true
      u.autoDownload = false
      u.autoInstallOnAppQuit = true
      u.on('download-progress', (p) => this.set({ status: 'downloading', progress: Math.max(0, Math.min(1, p.percent / 100)) }))
      u.on('update-downloaded', () => this.set({ status: 'ready', progress: 1 }))
      u.on('error', (err) => this.set({ status: 'error', error: plain(err.message) }))
    }
    this.set({ status: 'downloading', progress: 0 })
    try {
      // The updater reads the release's own update file first, then downloads what it names.
      await u.checkForUpdates()
      await u.downloadUpdate()
    } catch (err) {
      return this.set({ status: 'error', error: plain((err as Error).message) })
    }
    return this.state
  }

  /** Restarts into the downloaded version. */
  install(): void {
    if (this.state.status === 'ready' && this.d.updater) this.d.updater().quitAndInstall(false, true)
  }

  /** At start: when auto-update is on, check, and download a newer version to install on the next restart. */
  async onStart(): Promise<void> {
    if (!this.state.auto) return
    const s = await this.check()
    if (s.status === 'available' && !s.manual) await this.download()
  }
}

/** An updater error, said so a person knows what to do. */
function plain(message: string): string {
  if (/404|latest\.yml|latest-linux\.yml|cannot find/i.test(message)) return 'The release has no update files for this system yet. Download it from the release page instead.'
  if (/net::|ENOTFOUND|ECONNRESET|ETIMEDOUT/i.test(message)) return 'Could not reach GitHub. Check the connection and try again.'
  return message.split('\n')[0].slice(0, 200)
}
