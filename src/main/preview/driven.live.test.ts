// A desktop app used the way the tester uses it: started by startPreview, driven through the same browser tools
// (Playwright MCP) an agent gets. Opens real windows off the screen, so it runs only when asked. No agent, no usage.
//   npm run smoke:tester
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mcpConfigJson } from '../../shared/toolkit'
import { mcpLaunch } from '../engine/which'
import { startPreview, stopPreview } from './preview'

const MAIN = `const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Notification } = require('electron')
const fs = require('fs')
const log = (l) => fs.appendFileSync(__dirname + '/seen.txt', l + '\\n')
Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: '&File', submenu: [{ label: 'New note', click: () => log('menu new') }, { type: 'separator' }, { role: 'quit' }] }]))
app.whenReady().then(async () => {
  log('data ' + app.getPath('userData'))
  const first = await dialog.showMessageBox({ message: 'Start fresh?', buttons: ['Yes', 'No'] })
  log('first ' + first.response)
  const w = new BrowserWindow({ width: 640, height: 460, webPreferences: { preload: __dirname + '/preload.js' } })
  w.loadFile('index.html')
  const does = {
    ask: async () => (await dialog.showMessageBox(w, { message: 'Delete it?', detail: 'It cannot be undone.', buttons: ['Cancel', 'Delete'], checkboxLabel: 'Do not ask again' })),
    sync: () => dialog.showMessageBoxSync(w, { message: 'Really?', buttons: ['Go on', 'Cancel'] }),
    file: () => dialog.showOpenDialog(w, { properties: ['openFile'] }),
    link: () => shell.openExternal('https://example.com/help'),
    tell: () => new Notification({ title: 'Saved', body: 'All good' }).show(),
    second: () => void new BrowserWindow({ width: 300, height: 200 }).loadFile('second.html'),
    right: () => Menu.buildFromTemplate([{ label: 'Rename', click: () => log('renamed') }]).popup({ window: w }),
    keep: () => fs.writeFileSync(app.getPath('userData') + '/kept.txt', 'bread'),
    kept: () => fs.readFileSync(app.getPath('userData') + '/kept.txt', 'utf8'),
    windows: () => BrowserWindow.getAllWindows().length
  }
  ipcMain.handle('do', async (_e, what) => { const r = await does[what](); log(what + ' ' + JSON.stringify(r ?? null)) })
})
app.on('window-all-closed', () => (log('quit'), app.quit()))
`
const DOES = ['ask', 'sync', 'file', 'link', 'tell', 'second', 'right', 'keep', 'kept', 'windows']

/** Playwright's MCP server, started as a step's agent would start it. */
class Tools {
  private child: ChildProcess
  private n = 0
  private waiting = new Map<number, (r: { content: { type: string; text?: string; data?: string }[] }) => void>()
  constructor(drive: string, cwd: string) {
    const s = JSON.parse(mcpConfigJson(['browser'], process.platform, null, mcpLaunch(), drive)).mcpServers.playwright
    this.child = spawn(s.command, s.args, { cwd, env: { ...process.env, ...s.env }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    let rest = ''
    this.child.stdout!.on('data', (d: Buffer) => {
      const lines = (rest + d.toString()).split('\n')
      rest = lines.pop()!
      for (const l of lines) {
        const m = JSON.parse(l)
        this.waiting.get(m.id)?.(m.result ?? { content: [{ type: 'text', text: JSON.stringify(m.error) }] })
      }
    })
  }
  private ask(method: string, params: object): Promise<{ content: { type: string; text?: string; data?: string }[] }> {
    const id = ++this.n
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    return new Promise((r) => this.waiting.set(id, r))
  }
  async open(): Promise<void> {
    await this.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } })
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
  }
  async use(tool: string, args: object = {}): Promise<string> {
    const r = await this.ask('tools/call', { name: `browser_${tool}`, arguments: args })
    const text = r.content.map((c) => c.text ?? `[${c.type} ${c.data?.length}]`).join('\n')
    if (process.env.SAY) console.log(`--- ${tool} ${JSON.stringify(args)}\n${text}`)
    return text
  }
  /** Goes to the tab with this name, once there is one, and gives what is on it. */
  async tab(name: string): Promise<string> {
    for (let i = 0; i < 100; i++) {
      const at = new RegExp(`- (\\d+):[^\\n]*\\[${name}\\]`).exec(await this.use('tabs', { action: 'list' }))?.[1]
      if (at) {
        await this.use('tabs', { action: 'select', index: Number(at) })
        return this.use('snapshot')
      }
      await new Promise((r) => setTimeout(r, 200))
    }
    throw new Error(`no tab "${name}"`)
  }
  /** Closes the window whose tab is in front. */
  async shut(): Promise<string> {
    return this.use('tabs', { action: 'close' })
  }
  async press(name: string): Promise<string> {
    const ref = new RegExp(`button "${name}"[^\\n]*\\[ref=(\\w+)\\]`).exec(await this.use('snapshot'))?.[1]
    if (!ref) throw new Error(`no button "${name}"`)
    return this.use('click', { element: name, target: ref })
  }
  close(): void {
    this.child.stdin!.end()
    this.child.kill()
  }
}

describe.skipIf(!process.env.AGENT_SHIP_DESKTOP)('a desktop app in the hands of an agent', () => {
  let dir = ''
  let link = ''
  const seen = (): string => fs.readFileSync(path.join(dir, 'seen.txt'), 'utf8')
  const until = async (re: RegExp): Promise<void> => {
    for (let i = 0; i < 150 && !re.test(seen()); i++) await new Promise((r) => setTimeout(r, 100))
    expect(seen()).toMatch(re)
  }
  let tools: Tools

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-driven-'))
    link = path.join(dir, 'node_modules', 'electron')
    const put = (n: string, t: string): void => fs.writeFileSync(path.join(dir, n), t)
    put('package.json', JSON.stringify({ name: 'notes', main: 'main.js', scripts: { start: 'node start.cjs electron' }, devDependencies: { electron: '*' } }))
    put('start.cjs', `process.exitCode = require('child_process').spawnSync(require('electron'), ['.'], { stdio: 'inherit' }).status`)
    put('main.js', MAIN)
    put('preload.js', `const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('api', { run: (l) => ipcRenderer.invoke('do', l) })`)
    put('second.html', '<!doctype html><title>Second</title><h2>Second window</h2>')
    put('index.html', `<!doctype html><title>Notes</title><h1>My notes</h1><input aria-label="Name">${DOES.map((d) => `<button onclick="api.run('${d}')">${d}</button>`).join('')}<button onclick="this.textContent=confirm('Sure?')?'yes':'no'">confirm</button><script>console.log('hello from the app')</script>`)
    fs.mkdirSync(path.dirname(link))
    fs.symlinkSync(path.resolve('node_modules/electron'), link, 'junction')
    const r = await startPreview('driven', dir, { alone: true })
    if (!r.ok || !r.drive) throw new Error(JSON.stringify(r))
    tools = new Tools(r.drive, dir)
    await tools.open()
  }, 60_000)

  afterAll(async () => {
    tools?.close()
    stopPreview('driven', 0)
    await new Promise((r) => setTimeout(r, 1500))
    // The link first: only it goes, never what it points at.
    fs.rmdirSync(link)
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  })

  it('answers a question asked before there is a window, and the app goes on', async () => {
    expect(seen()).toContain(path.join('.agentship-xray', 'data'))
    expect(await tools.tab('Message')).toContain('Start fresh?')
    await tools.press('Yes')
    await until(/first 0/)
    expect(await tools.tab('Notes')).toContain('My notes')
    expect(seen()).not.toContain('quit')
  }, 60_000)

  it('reads, types, takes a picture and reads the console', async () => {
    const page = await tools.tab('Notes')
    const ref = /textbox "Name"[^\n]*\[ref=(\w+)\]/.exec(page)![1]
    await tools.use('type', { element: 'Name', target: ref, text: 'Milk' })
    expect(await tools.use('snapshot')).toContain('Milk')
    expect(await tools.use('take_screenshot')).toMatch(/\[image \d{4,}\]/)
    expect(await tools.use('console_messages', { level: 'info', all: true })).toContain('hello from the app')
  }, 60_000)

  it('answers messages, files, menus and the page’s own questions', async () => {
    await tools.tab('Notes')
    await tools.press('ask')
    expect(await tools.tab('Message')).toContain('It cannot be undone.')
    await tools.press('Delete')
    await until(/ask \{"response":1,"checkboxChecked":false\}/)

    await tools.tab('Notes')
    await tools.press('file')
    const ref = /textbox[^\n]*\[ref=(\w+)\]/.exec(await tools.tab('Open a file'))![1]
    await tools.use('type', { element: 'path', target: ref, text: 'C:/a b.txt' })
    await tools.press('Open')
    await until(/file \{"canceled":false,"filePaths":\["C:\/a b.txt"\]\}/)

    await tools.tab('Notes')
    await tools.press('right')
    await tools.tab('Right-click menu')
    await tools.press('Rename')
    await until(/renamed/)

    if (process.platform !== 'darwin') {
      await tools.tab('Menu')
      await tools.press('File > New note')
      await until(/menu new/)
    }

    await tools.tab('Notes')
    await tools.press('confirm')
    await tools.use('handle_dialog', { accept: true })
    expect(await tools.use('snapshot')).toContain('button "yes"')
  }, 90_000)

  it('opens nothing on the screen, says so in the console, and hides its own tabs from the app', async () => {
    await tools.tab('Notes')
    for (const b of ['sync', 'link', 'tell', 'windows']) await tools.press(b)
    await until(/windows 1\n/)
    expect(seen()).toMatch(/sync 1\n/)
    const said = await tools.use('console_messages', { level: 'info', all: true })
    expect(said).toContain('https://example.com/help')
    expect(said).toContain('Saved. All good')
    expect(said).toContain('Answered for you: Cancel')
    await tools.press('second')
    expect(await tools.tab('Second')).toContain('Second window')
    await tools.shut()
    expect(await tools.tab('Notes')).toContain('My notes')
    expect(seen()).not.toContain('quit')
  }, 60_000)

  it('opens again when it is closed or quit, with its data, and the same tools reach it', async () => {
    await tools.tab('Notes')
    await tools.press('keep')
    await tools.shut()
    await until(/quit/)
    // The question it asks at every start is there again.
    expect(await tools.tab('Message')).toContain('Start fresh?')
    await tools.press('No')
    expect(await tools.tab('Notes')).toContain('My notes')
    await tools.press('kept')
    await until(/kept "bread"/)
    expect(await tools.use('console_messages', { level: 'info', all: true })).toContain('The app was closed. Agent Ship opened it again')
    if (process.platform === 'darwin') return
    await tools.tab('Menu')
    await tools.press('File > (?:Quit|Exit)')
    await until(/(data [^]*){3}/)
    expect(await tools.tab('Message')).toContain('Start fresh?')
  }, 90_000)
})
