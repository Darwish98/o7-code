// Where Agent Ship's releases are published, and what the updater says. The repository must be public for an
// installed app to read its releases (a private one would need a token shipped inside the app, which would
// expose the code). package.json's build.publish names the same repository: keep the two the same.

export const RELEASE_REPO = { owner: 'Darwish98', repo: 'Agent-ship' }
export const RELEASES_URL = `https://github.com/${RELEASE_REPO.owner}/${RELEASE_REPO.repo}/releases`

export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error'

export interface UpdateState {
  /** This app's version. */
  current: string
  /** The newest published release, once known. */
  latest?: string
  /** That release's notes, short. */
  notes?: string
  /** Its page on GitHub. */
  url?: string
  status: UpdateStatus
  /** 0 to 1 while downloading. */
  progress?: number
  error?: string
  /** Check, download and install by itself when the app starts. */
  auto: boolean
  /**
   * Why this app cannot replace itself, when it cannot: a development run, or macOS without code signing. The
   * update is then downloaded from the release page by hand.
   */
  manual?: string
  checkedAt?: number
}

/** True when version `a` is newer than `b` (1.10.0 > 1.9.2; a leading v is ignored; a pre-release is older). */
export function newer(a: string, b: string): boolean {
  const parse = (v: string): { nums: number[]; pre: string } => {
    const [core, pre = ''] = v.trim().replace(/^v/i, '').split('-', 2)
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length, 3); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0)
    if (d) return d > 0
  }
  if (x.pre === y.pre) return false
  if (!x.pre) return true
  if (!y.pre) return false
  return x.pre > y.pre
}
