// Which installed browser the agents' Playwright server drives. Playwright's own
// default is Chrome; a machine without it (common on Windows, which always has
// Edge) would otherwise give every agent a browser tool that cannot start.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CANDIDATES: Record<string, { channel: string; paths: string[] }[]> = {
  win32: [
    { channel: 'chrome', paths: ['C:\Program Files\Google\Chrome\Application\chrome.exe', 'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe', path.join(os.homedir(), 'AppData\Local\Google\Chrome\Application\chrome.exe')] },
    { channel: 'msedge', paths: ['C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe', 'C:\Program Files\Microsoft\Edge\Application\msedge.exe'] }
  ],
  darwin: [
    { channel: 'chrome', paths: ['/Applications/Google Chrome.app'] },
    { channel: 'msedge', paths: ['/Applications/Microsoft Edge.app'] }
  ],
  linux: [
    { channel: 'chrome', paths: ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'] },
    { channel: 'msedge', paths: ['/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge'] }
  ]
}

let cached: string | null | undefined

/** `chrome`, `msedge`, or null when neither is installed (Playwright then tries its own default). */
export function browserChannel(platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = fs.existsSync): string | null {
  if (cached !== undefined && exists === fs.existsSync && platform === process.platform) return cached
  const found = (CANDIDATES[platform] ?? []).find((c) => c.paths.some((p) => exists(p)))?.channel ?? null
  if (exists === fs.existsSync && platform === process.platform) cached = found
  return found
}
