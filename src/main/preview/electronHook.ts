/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Runs inside the project's own Electron app, before its code (NODE_OPTIONS --require). It keeps the app's windows
// off the screen, sends what they show to Agent Ship, and does there what the person does here. Nothing in the
// project changes. Self-contained: it is written to a file as text, so it may use nothing from this module.
/* eslint-disable @typescript-eslint/no-explicit-any */

/** Added to the app's page: talks for X-ray, which expects a parent window, and hands over what is drawn outside the page. */
export function pageBridge(): void {
  const w = window as any
  if (w.__agentshipParent) return
  const tell = (m: unknown): void => w.__agentship?.(JSON.stringify(m))
  // X-ray listens only to its parent: a port of our own stands for it.
  const parent = new MessageChannel().port1 as any
  parent.postMessage = (d: unknown): void => tell({ t: 'xray', d })
  w.__agentshipParent = parent
  let picking = false
  w.__agentshipHear = (d: any): void => {
    if (d?.type === 'agentship:xray') picking = d.on === true
    window.dispatchEvent(new MessageEvent('message', { data: d, source: parent }))
  }
  // A list opens as a window of its own, which the picture of the page does not have: Agent Ship draws it.
  let list: HTMLSelectElement | null = null
  const open = (e: Event): void => {
    const s = e.target instanceof Element ? e.target.closest('select') : null
    if (!s || s.disabled || s.multiple || s.size > 1 || picking) return
    if (e instanceof KeyboardEvent && e.key !== ' ' && e.key !== 'Enter') return
    e.preventDefault()
    s.focus()
    list = s
    const r = s.getBoundingClientRect()
    tell({ t: 'list', rect: { x: r.x, y: r.y, width: r.width, height: r.height }, at: s.selectedIndex, items: [...s.options].map((o) => ({ text: o.text, off: o.disabled })) })
  }
  window.addEventListener('mousedown', open, true)
  window.addEventListener('keydown', open, true)
  w.__agentshipPick = (i: number): void => {
    if (!list || !list.options[i]) return
    list.selectedIndex = i
    list.dispatchEvent(new Event('input', { bubbles: true }))
    list.dispatchEvent(new Event('change', { bubbles: true }))
  }
  // Where the app leaves room for the window's own buttons in a title bar it draws itself.
  const o = (navigator as any).windowControlsOverlay
  const room = (): void => {
    const r = o?.visible ? o.getTitlebarAreaRect() : null
    tell({ t: 'room', room: r ? { x: r.x, width: r.width, height: r.height, page: innerWidth } : null })
  }
  // Its place and the page's width change one after the other: asked once both have.
  const later = (): void => void setTimeout(room, 60)
  o?.addEventListener('geometrychange', later)
  if (o) window.addEventListener('resize', later)
  room()
}

/** What the app would ask outside its pages (a message, a file, a menu), as a page: answers with the button pressed. */
export function cardPage(spec: { title: string; lines: string[]; buttons: string[]; field?: string; check?: string }): Promise<{ at: number; text: string; checked: boolean }> {
  document.title = spec.title
  document.body.replaceChildren()
  const add = (tag: string, text: string): any => {
    const el = document.createElement(tag)
    el.textContent = text
    document.body.append(el)
    return el
  }
  add('h1', spec.title)
  for (const l of spec.lines) add('p', l)
  let field: HTMLTextAreaElement | null = null
  let box: HTMLInputElement | null = null
  if (spec.field !== undefined) {
    field = document.createElement('textarea')
    field.value = spec.field
    field.cols = 70
    add('label', 'Full path, one on each line ').append(field)
  }
  if (spec.check) {
    box = document.createElement('input')
    box.type = 'checkbox'
    add('label', spec.check).prepend(box)
  }
  return new Promise((resolve) => {
    const answer = (at: number): void => {
      resolve({ at, text: field?.value ?? '', checked: box?.checked === true })
      document.body.textContent = 'Answered.'
    }
    spec.buttons.forEach((b, at) => (add('button', b).onclick = () => answer(at)))
  })
}

export function electronHook(req: (id: string) => any, script: string, card = ''): void {
  if ((process as any).type !== 'browser' || !process.env.AGENT_SHIP_STAGE) return
  const [port, token] = process.env.AGENT_SHIP_STAGE.split(' ')
  // What the app starts itself (a server, an agent) is not to be held.
  delete process.env.AGENT_SHIP_STAGE
  // An agent uses the app and nobody is at the screen: { folder for its data, port to reach it by (0: any), why it was opened again }.
  const alone = process.env.AGENT_SHIP_ALONE ? JSON.parse(process.env.AGENT_SHIP_ALONE) : null
  delete process.env.AGENT_SHIP_ALONE
  const left = (process.env.NODE_OPTIONS ?? '').replace(/--require "[^"]*agentship-electron\.cjs"/, '').trim()
  if (left) process.env.NODE_OPTIONS = left
  else delete process.env.NODE_OPTIONS

  const FAR = -20000
  const socket = req('node:net').connect(Number(port), '127.0.0.1')
  const say = (m: unknown, sent?: () => void): void => void (socket.destroyed ? sent?.() : socket.write(`${JSON.stringify(m)}\n`, sent))
  socket.on('error', () => undefined)
  say({ token })

  process.nextTick(() => {
    const { app, dialog, Menu, Notification, screen, shell, BrowserWindow } = req('electron')
    // Windows stops drawing a window nobody can see.
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
    if (alone) {
      app.commandLine.appendSwitch('remote-debugging-port', String(alone.port))
      app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1')
      // Never the person's own data, and never in the way of the app they may have open.
      app.setPath('userData', alone.data)
    }
    // Agent Ship is gone: so is its copy of the app.
    socket.on('close', () => app.exit(0))

    /** The windows the app shows, the one in front last. */
    let shown: any[] = []
    const held = new WeakMap<any, any>()
    let own = false
    let muted = false
    const front = (): any => shown[shown.length - 1]
    const menuOf = (w: any): any => {
      const framed = held.get(w).bounds().height - w.getContentSize()[1] > 20
      return framed && process.platform !== 'darwin' && w.isMenuBarVisible() ? Menu.getApplicationMenu() : null
    }
    const state = (): void => {
      const w = front()
      if (!w || w.isDestroyed()) return
      const h = held.get(w)
      const [width, height] = w.getContentSize()
      const framed = h.bounds().height - height > 20
      const menu = menuOf(w)
      say({
        t: 'win',
        id: w.id,
        title: w.getTitle(),
        width,
        height,
        min: w.getMinimumSize(),
        framed,
        room: h.room,
        big: h.big,
        small: h.small,
        can: { close: w.isClosable(), big: w.isMaximizable() && w.isResizable(), small: w.isMinimizable(), size: w.isResizable() },
        menu: menu ? menu.items.filter((i: any) => i.visible).map((i: any) => i.label.replace(/&(?=\w)/g, '')) : [],
        all: shown.map((x) => ({ id: x.id, title: x.getTitle() }))
      })
    }
    const bring = (w: any): void => {
      const was = front()
      shown = [...shown.filter((x) => x !== w), w]
      if (was === w) return state()
      if (was && !was.isDestroyed()) held.get(was).stop()
      held.get(w).start()
      state()
    }
    const drop = (w: any): void => {
      if (!shown.includes(w)) return
      const top = front() === w
      shown = shown.filter((x) => x !== w)
      if (!shown.length) {
        menu?.destroy?.()
        return say({ t: 'none' })
      }
      if (top) held.get(front()).start()
      state()
    }

    const hold = (w: any): void => {
      const wc = w.webContents
      const real = { show: w.showInactive.bind(w), bounds: w.getBounds.bind(w), setBounds: w.setBounds.bind(w), setPosition: w.setPosition.bind(w), visible: w.isVisible.bind(w) }
      const away = (): void => real.setPosition(FAR, 0)
      const h: any = { bounds: real.bounds, big: false, small: false, room: null, before: null }
      held.set(w, h)
      away()
      // Its place and size are given to it after this, and it may show at once: not seen until it is away for good.
      w.setOpacity(0)
      w.setSkipTaskbar(true)
      wc.setBackgroundThrottling(false)
      if (muted) wc.setAudioMuted(true)
      if (alone && wc.listenerCount('-run-dialog')) {
        // A page's own alert or confirm: the agent's tools answer it, so Electron does not ask it too. One nobody
        // could answer (asked before the tools were there) does not hold the app for good.
        wc.removeAllListeners('-run-dialog')
        wc.on('-run-dialog', (_i: unknown, answer: any) => void setTimeout(() => answer?.(true, ''), 60_000))
      }

      const send = (method: string, params?: unknown): Promise<any> => wc.debugger.sendCommand(method, params).catch(() => undefined)
      h.send = send
      const run = (expression: string): Promise<any> => send('Runtime.evaluate', { expression })
      h.run = run
      const attach = (): void => {
        if (wc.isDestroyed() || wc.debugger.isAttached()) return
        try {
          wc.debugger.attach()
        } catch {
          return
        }
        void send('Page.enable')
        void send('Runtime.enable')
        void send('Runtime.addBinding', { name: '__agentship' })
        void send('Emulation.setFocusEmulationEnabled', { enabled: true })
        if (h.on) h.start()
      }
      h.start = (): void => {
        h.on = true
        // Nobody watches: the agent takes its own pictures.
        if (!alone) void send('Page.startScreencast', { format: 'jpeg', quality: 92 })
      }
      h.stop = (): void => {
        h.on = false
        void send('Page.stopScreencast')
      }
      wc.debugger.on('message', (_e: unknown, method: string, p: any) => {
        if (method === 'Page.screencastFrame') {
          const next = (): void => void send('Page.screencastFrameAck', { sessionId: p.sessionId })
          if (front() === w) say({ t: 'frame', id: w.id, data: p.data }, next)
          else next()
        } else if (method === 'Runtime.bindingCalled' && p.name === '__agentship') {
          const m = JSON.parse(p.payload)
          if (m.t === 'room') {
            h.room = m.room
            state()
          } else if (front() === w) say(m)
        }
      })
      wc.debugger.on('detach', () => setTimeout(attach, 200))
      wc.on('dom-ready', () => void run(script))
      wc.on('cursor-changed', (_e: unknown, type: string) => front() === w && say({ t: 'cursor', type }))
      wc.on('audio-state-changed', (e: any) => say({ t: 'sound', on: e.audible }))
      wc.on('page-title-updated', () => setImmediate(state))
      attach()

      const show = (): void => {
        h.small = false
        real.show()
        away()
        bring(w)
        if (!alone) return
        void menuTab()
        if (!alone.why) return
        const why = `${alone.why} Agent Ship opened it again, with the same data.`
        alone.why = ''
        if (wc.isLoading()) wc.once('dom-ready', () => instead(why))
        else instead(why)
      }
      const big = (on: boolean): void => {
        if (h.big === on) return
        h.big = on
        if (on) h.before = w.getContentSize()
        else if (h.before) w.setContentSize(h.before[0], h.before[1])
        w.emit(on ? 'maximize' : 'unmaximize')
        state()
      }
      const small = (on: boolean): void => {
        if (h.small === on) return
        h.small = on
        w.emit(on ? 'minimize' : 'restore')
        state()
      }
      h.set = { big, small }
      // What the app asks of its window happens in Agent Ship, and it is told so. It is never told the window is
      // far away: an app that remembers its place would open there the next time, on its own.
      const place: { x?: number; y?: number } = {}
      Object.assign(w, {
        show,
        showInactive: show,
        focus: () => shown.includes(w) && bring(w),
        moveTop: () => shown.includes(w) && bring(w),
        hide: () => (drop(w), w.emit('hide')),
        isVisible: () => shown.includes(w),
        isFocused: () => front() === w,
        center: () => undefined,
        maximize: () => (shown.includes(w) || show(), big(true)),
        unmaximize: () => big(false),
        isMaximized: () => h.big,
        setFullScreen: (on: boolean) => big(on),
        minimize: () => small(true),
        restore: () => (small(false), big(false)),
        isMinimized: () => h.small,
        setPosition: (x: number, y: number) => void Object.assign(place, { x, y }),
        getPosition: () => [place.x ?? real.bounds().x, place.y ?? real.bounds().y],
        getBounds: () => ({ ...real.bounds(), ...place }),
        getNormalBounds: () => ({ ...real.bounds(), ...place }),
        setBounds: (b: any) => {
          Object.assign(place, { x: b.x ?? place.x, y: b.y ?? place.y })
          const now = real.bounds()
          real.setBounds({ x: FAR, y: 0, width: b.width ?? now.width, height: b.height ?? now.height })
        }
      })
      w.on('resize', state)
      w.on('closed', () => drop(w))
      // Shown by being made, not by show().
      setImmediate(() => {
        if (w.isDestroyed()) return
        const { x, y } = real.bounds()
        place.x ??= x
        place.y ??= y
        away()
        if (process.platform === 'win32') w.setOpacity(1)
        if (real.visible() && !shown.includes(w)) show()
      })
    }

    app.on('browser-window-created', (_e: unknown, w: any) => own || hold(w))
    // Developer tools would open as a window of their own.
    app.on('web-contents-created', (_e: unknown, wc: any) => Object.assign(wc, { openDevTools: () => undefined, toggleDevTools: () => undefined }))

    // --- nobody at the screen: what would open there is a window of the app's own, which the agent finds as a tab ---
    const cards = new Set<any>()
    const allWindows = BrowserWindow.getAllWindows.bind(BrowserWindow)
    const appWindows = (): any[] => allWindows().filter((w: any) => !cards.has(w))
    let menu: any = null
    let quiet = false
    const newCard = async (title: string): Promise<any> => {
      own = true
      // A session of its own: what the app does to its pages' requests does not reach it.
      const w = new BrowserWindow({ x: FAR, y: 0, width: 640, height: 480, show: false, frame: false, skipTaskbar: true, webPreferences: { partition: 'agentship', backgroundThrottling: false } })
      own = false
      cards.add(w)
      w.on('closed', () => cards.delete(w))
      w.showInactive()
      await w.loadURL(`data:text/html;charset=utf-8,<title>${encodeURIComponent(title)}</title>`)
      return w
    }
    const fill = (w: any, spec: unknown): Promise<any> =>
      Promise.race([w.webContents.executeJavaScript(`(${card})(${JSON.stringify(spec)})`), new Promise((r) => w.once('closed', () => r(null)))]).catch(() => null)
    /** Asks, and gives the answer: null when the agent closed the question. */
    const question = async (spec: any): Promise<any> => {
      const early = !appWindows().length
      const w = await newCard(spec.title)
      // An app may ask before it has a window: it is up all the same.
      say({ t: 'win', title: spec.title })
      const answer = await fill(w, spec)
      // A moment later: the press that answered it is still being finished on this page.
      setTimeout(() => {
        if (w.isDestroyed()) return
        // One asked before the app had a window is not its last window closing.
        quiet = early && !appWindows().length
        w.destroy()
        setImmediate(() => (quiet = false))
      }, 1200)
      return answer
    }
    /** What happens outside the app is not done, and said in its console. */
    const instead = (what: string): void => {
      const w = front()
      if (w && !w.isDestroyed()) void held.get(w).run(`console.info(${JSON.stringify(`[Agent Ship] ${what}`)})`)
    }
    const choices = (m: any, before = ''): { name: string; item: any }[] =>
      m.items.flatMap((item: any) => {
        if (!item.visible || item.type === 'separator') return []
        const name = before + (item.label || item.role || '').replace(/&(?=\w)/g, '')
        if (item.submenu) return choices(item.submenu, `${name} > `)
        return item.enabled ? [{ name: item.checked ? `${name} (on)` : name, item }] : []
      })
    const press = (item: any): void => {
      const w = front()
      item.click({}, w, w?.webContents)
    }
    /** The menu bar, for as long as the app has a window. */
    const menuTab = async (): Promise<void> => {
      if (menu || !front() || !menuOf(front())) return
      menu = {}
      const w = (menu = await newCard('Menu'))
      while (!w.isDestroyed()) {
        const m = Menu.getApplicationMenu()
        const all = m ? choices(m) : []
        const changed = new Promise((r) => (w.again = r))
        const a = await Promise.race([fill(w, { title: 'Menu', lines: ["The menu bar of the app's window."], buttons: all.map((c) => c.name) }), changed])
        if (a?.at >= 0) press(all[a.at].item)
      }
      menu = null
    }
    if (alone) {
      BrowserWindow.getAllWindows = appWindows
      const emit = app.emit
      app.emit = function (name: string, ...a: any[]) {
        if (name === 'window-all-closed' && quiet) return true
        return emit.call(this, name, ...a)
      }
      const setMenu = Menu.setApplicationMenu
      Menu.setApplicationMenu = (m: any) => {
        setMenu.call(Menu, m)
        menu?.again?.()
      }
      Menu.prototype.popup = function (o: any) {
        const all = choices(this)
        void question({ title: 'Right-click menu', lines: [], buttons: [...all.map((c) => c.name), 'Close this menu'] }).then((a) => {
          if (all[a?.at]) press(all[a.at].item)
          this.emit('menu-will-close')
          o?.callback?.()
        })
      }
      const opts = (a: any[]): any => a[a.length - 1] ?? {}
      const file = async (title: string, o: any, ok: string): Promise<string[]> => {
        const a = await question({ title: o.title || title, lines: [o.message, ...(o.filters ?? []).map((f: any) => `${f.name}: ${f.extensions.join(', ')}`)].filter(Boolean), field: o.defaultPath ?? '', buttons: [o.buttonLabel || ok, 'Cancel'] })
        return a?.at === 0 ? a.text.split('\n').map((l: string) => l.trim()).filter(Boolean) : []
      }
      const no = (o: any): number => o.cancelId ?? Math.max(0, (o.buttons ?? []).findIndex((b: string) => /^(&?cancel|&?no)$/i.test(b)))
      Object.assign(dialog, {
        showMessageBox: async (...a: any[]) => {
          const o = opts(a)
          const r = await question({ title: o.title || 'Message', lines: [o.message, o.detail].filter(Boolean), check: o.checkboxLabel, buttons: o.buttons?.length ? o.buttons.map((b: string) => b.replace(/&(?=\w)/g, '')) : ['OK'] })
          return { response: r?.at ?? no(o), checkboxChecked: r?.checked ?? false }
        },
        showErrorBox: (title: string, text: string) => void question({ title: title || 'Error', lines: [text], buttons: ['OK'] }),
        showOpenDialog: async (...a: any[]) => {
          const filePaths = await file('Open a file', opts(a), 'Open')
          return { canceled: !filePaths.length, filePaths }
        },
        showSaveDialog: async (...a: any[]) => {
          const [filePath] = await file('Save a file', opts(a), 'Save')
          return { canceled: !filePath, filePath: filePath ?? '' }
        },
        // The app stands still until these are answered, so nobody could.
        showMessageBoxSync: (...a: any[]) => {
          const o = opts(a)
          instead(`The app asked "${o.message}" (${(o.buttons ?? ['OK']).join(' / ')}). Answered for you: ${o.buttons?.[no(o)] ?? 'OK'}`)
          return no(o)
        },
        showOpenDialogSync: () => void instead('The app asked for a file to open. Answered for you: Cancel'),
        showSaveDialogSync: () => void instead('The app asked where to save a file. Answered for you: Cancel')
      })
      Object.assign(shell, {
        openExternal: async (url: string) => instead(`The app would open this in the browser: ${url}`),
        openPath: async (p: string) => (instead(`The app would open this file: ${p}`), ''),
        showItemInFolder: (p: string) => instead(`The app would show this file in its folder: ${p}`),
        beep: () => undefined
      })
      Notification.prototype.show = function () {
        instead(`The app would show a notification: ${this.title}. ${this.body}`)
        this.emit('show', {})
      }
    }

    // A question opens over the window it belongs to, which is far away: it gets one in the middle of the screen.
    const host = (): any => {
      own = true
      const { x, y, width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      const w = new BrowserWindow({ x: x + (width >> 1), y: y + (height >> 1), width: 1, height: 1, frame: false, transparent: true, skipTaskbar: true, alwaysOnTop: true })
      own = false
      return w
    }
    for (const name of alone ? [] : ['showMessageBox', 'showMessageBoxSync', 'showOpenDialog', 'showOpenDialogSync', 'showSaveDialog', 'showSaveDialogSync']) {
      const ask = dialog[name].bind(dialog)
      dialog[name] = (...a: any[]) => {
        const over = host()
        const done = (): void => void (over.isDestroyed() || over.destroy())
        try {
          const r = ask(over, a[a.length - 1])
          if (typeof r?.then !== 'function') return done(), r
          return r.finally(done)
        } catch (err) {
          done()
          throw err
        }
      }
    }
    const popup = Menu.prototype.popup
    // At the pointer, wherever in Agent Ship that is.
    if (!alone)
      Menu.prototype.popup = function (o: any) {
        return popup.call(this, { ...o, x: undefined, y: undefined })
      }

    let rest = ''
    socket.setEncoding('utf8')
    socket.on('data', (d: string) => {
      const lines = (rest + d).split('\n')
      rest = lines.pop() ?? ''
      for (const l of lines) hear(JSON.parse(l))
    })
    const hear = (m: any): void => {
      if (m.t === 'mute') {
        muted = m.on
        for (const w of BrowserWindow.getAllWindows()) w.webContents.setAudioMuted(muted)
        return
      }
      const w = m.id ? shown.find((x) => x.id === m.id) : front()
      if (!w || w.isDestroyed()) return
      const h = held.get(w)
      if (m.t === 'mouse') void h.send('Input.dispatchMouseEvent', m.p)
      else if (m.t === 'key') void h.send('Input.dispatchKeyEvent', m.p)
      else if (m.t === 'text') void h.send('Input.insertText', { text: String(m.text) })
      else if (m.t === 'xray') void h.run(`window.__agentshipHear?.(${JSON.stringify(m.d)})`)
      else if (m.t === 'pick') void h.run(`window.__agentshipPick?.(${Number(m.i)})`)
      else if (m.t === 'size') w.setContentSize(Math.round(m.width), Math.round(m.height))
      else if (m.t === 'menu') Menu.getApplicationMenu()?.items.filter((i: any) => i.visible)[m.i]?.submenu?.popup({ window: w })
      else if (m.t === 'front') bring(w)
      else if (m.t === 'big') h.set.big(!h.big)
      else if (m.t === 'small') h.set.small(!h.small)
      else if (m.t === 'close') w.close()
      else if (m.t === 'reload') w.webContents.reloadIgnoringCache()
    }
  })
}

/** The hook as a file: X-ray's own script goes in with it, speaking to the bridge in place of a parent window. */
export const hookFile = (xray: string): string => {
  const page = `(${pageBridge.toString()})();\n${xray.replace(/\bwindow\.parent\b/g, 'window.__agentshipParent')}`
  return `;(${electronHook.toString()})(require, ${JSON.stringify(page)}, ${JSON.stringify(cardPage.toString())})\n`
}
