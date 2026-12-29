// The window's own look: Agent Ship draws the title bar (renderer, TitleBar.tsx) and Windows draws only the three
// buttons over it, in the app's colours, so snapping, dragging and double-click stay as in any other window.
import { app, ipcMain, Menu, nativeTheme, shell, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import { logPath } from './log'

/** As --bar-h, --bg and --text-muted in the renderer's styles. */
const BAR = 40
const LOOK = {
  light: { color: '#f5f4f2', symbolColor: '#1d1c1a' },
  dark: { color: '#101010', symbolColor: '#f5f3ef' }
} as const
type Theme = keyof typeof LOOK

/** What a new window starts with, before the page has said which theme the person chose. */
export function windowLook(): BrowserWindowConstructorOptions {
  const look = LOOK[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']
  return {
    backgroundColor: look.color,
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 13 } } : { titleBarOverlay: { ...look, height: BAR } })
  }
}

const ZOOM = { min: -3, max: 4, step: 0.5 }

/** What the bar's menu, and its keys, can do to the window. */
function act(win: BrowserWindow, what: string): void {
  const wc = win.webContents
  const zoom = (to: number): void => wc.setZoomLevel(Math.min(ZOOM.max, Math.max(ZOOM.min, to)))
  switch (what) {
    case 'zoom-in':
      return zoom(wc.getZoomLevel() + ZOOM.step)
    case 'zoom-out':
      return zoom(wc.getZoomLevel() - ZOOM.step)
    case 'zoom-reset':
      return zoom(0)
    case 'full-screen':
      return win.setFullScreen(!win.isFullScreen())
    case 'log':
      return shell.showItemInFolder(logPath())
    case 'quit':
      return app.quit()
  }
}

export function registerWindow(current: () => BrowserWindow | null): void {
  const win = (): BrowserWindow | null => {
    const w = current()
    return w && !w.isDestroyed() ? w : null
  }
  ipcMain.handle('window:act', (_evt, what: unknown) => {
    const w = win()
    if (w) act(w, String(what))
  })
  ipcMain.handle('window:theme', (_evt, theme: unknown) => {
    const w = win()
    const look = LOOK[theme as Theme]
    if (!w || !look) return
    w.setBackgroundColor(look.color)
    if (process.platform !== 'darwin') w.setTitleBarOverlay({ ...look, height: BAR })
  })

  // Never seen on Windows (the bar has its own menu), but it is where the keys live.
  const item = (label: string, accelerator: string, what: string): Electron.MenuItemConstructorOptions => ({ label, accelerator, click: () => win() && act(win()!, what) })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          item('Zoom in', 'CmdOrCtrl+Plus', 'zoom-in'),
          { ...item('Zoom in', 'CmdOrCtrl+=', 'zoom-in'), visible: false, acceleratorWorksWhenHidden: true },
          item('Zoom out', 'CmdOrCtrl+-', 'zoom-out'),
          item('Actual size', 'CmdOrCtrl+0', 'zoom-reset'),
          item('Full screen', process.platform === 'darwin' ? 'Ctrl+Cmd+F' : 'F11', 'full-screen'),
          { type: 'separator' },
          { role: 'toggleDevTools' },
          // Reloading by accident drops what is typed: only while Agent Ship itself is being worked on.
          ...(app.isPackaged ? [] : [{ role: 'reload' as const }])
        ]
      },
      { role: 'windowMenu' }
    ])
  )
}
