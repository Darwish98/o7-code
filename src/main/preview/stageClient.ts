/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// The page Agent Ship shows for an Electron app: its window, title bar and all, drawn from the pictures the app
// sends, with the person's pointer and keys sent back. Self-contained: it goes to the browser as text.
/* eslint-disable @typescript-eslint/no-explicit-any */

export function stageClient(): void {
  const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
  const [win, bar, ctl, menu, tabs, list, away, grip] = ['win', 'bar', 'ctl', 'menu', 'tabs', 'list', 'away', 'grip'].map((id) => el(id))
  const view = el<HTMLCanvasElement>('view')
  const keys = el<HTMLTextAreaElement>('keys')
  const BAR = 32
  const EDGE = 24
  let now: any = null
  let scale = 1

  // One call at a time, in order; what happens meanwhile goes together in the next.
  let out: any[] = []
  let busy = false
  const flush = (): void => {
    if (busy || !out.length) return
    busy = true
    const body = JSON.stringify(out)
    out = []
    void fetch('do', { method: 'POST', body })
      .catch(() => undefined)
      .then(() => {
        busy = false
        flush()
      })
  }
  const say = (m: any): void => {
    const last = out[out.length - 1]
    // Only the newest place of the pointer matters.
    if (last && m.t === 'mouse' && m.p.type === 'mouseMoved' && last.p?.type === 'mouseMoved') out.pop()
    if (last && m.t === 'size' && last.t === 'size') out.pop()
    out.push(m)
    flush()
  }

  const room = (): { w: number; h: number } => ({ w: innerWidth, h: innerHeight - (now?.framed ? BAR : 0) - (tabs.hidden ? 0 : 34) })
  let asked = ''
  function lay(): void {
    if (!now) return
    const { w, h } = room()
    const edge = now.big ? 0 : EDGE * 2
    if (now.big) {
      // As large as the space, unless the app needs more: then it is shown smaller.
      const want = { t: 'size', width: Math.max(w, now.min[0]), height: Math.max(h, now.min[1]) }
      const key = `${want.width} ${want.height}`
      if (key !== asked) say(want)
      asked = key
    } else asked = ''
    scale = Math.min(1, (w - edge) / now.width, (h - edge) / now.height)
    win.style.width = `${now.width * scale}px`
    view.style.height = `${now.height * scale}px`
    win.className = `${now.framed ? 'framed' : ''}${now.big ? ' big' : ''}`
    win.hidden = now.small
    away.hidden = !now.small
    away.textContent = now.title
    grip.hidden = now.big || !now.can.size
    bar.hidden = !now.framed
    el('name').textContent = now.title
    menu.replaceChildren(
      ...now.menu.map((label: string, i: number) => {
        const b = document.createElement('button')
        b.textContent = label
        b.onclick = () => say({ t: 'menu', i })
        return b
      })
    )
    // The window's buttons: in our bar, over the app's own bar where it leaves room for them, or not at all.
    const r = now.room
    ctl.hidden = !now.framed && !r
    ctl.style.height = `${now.framed ? BAR : (r?.height ?? 0) * scale}px`
    ctl.style.width = !now.framed && r ? `${(r.page - r.x - r.width) * scale}px` : ''
    el('small').hidden = !now.can.small
    el('large').hidden = !now.can.big
    el('large').className = now.big ? 'is-big' : ''
    ;(el('close') as HTMLButtonElement).disabled = !now.can.close
    tabs.hidden = now.all.length < 2
    tabs.replaceChildren(
      ...now.all.map((x: any) => {
        const b = document.createElement('button')
        b.textContent = x.title || 'Window'
        b.className = x.id === now.id ? 'on' : ''
        b.onclick = () => say({ t: 'front', id: x.id })
        return b
      })
    )
  }
  addEventListener('resize', lay)
  el('small').onclick = () => say({ t: 'small' })
  away.onclick = () => say({ t: 'small' })
  el('large').onclick = () => say({ t: 'big' })
  bar.ondblclick = () => now?.can.big && say({ t: 'big' })
  el('close').onclick = () => say({ t: 'close' })
  grip.onpointerdown = (e) => {
    grip.setPointerCapture(e.pointerId)
    const from = { x: e.clientX, y: e.clientY, w: now.width, h: now.height, scale }
    grip.onpointermove = (m) => {
      // Twice the pointer's way: the window stays in the middle, so both its sides move.
      const width = Math.max(now.min[0], 200, from.w + ((m.clientX - from.x) * 2) / from.scale)
      const height = Math.max(now.min[1], 150, from.h + ((m.clientY - from.y) * 2) / from.scale)
      say({ t: 'size', width, height })
    }
    grip.onpointerup = () => (grip.onpointermove = null)
  }

  const ink = view.getContext('2d')!
  let next: string | null = null
  let drawing = false
  async function draw(): Promise<void> {
    if (drawing) return
    drawing = true
    while (next) {
      const data = next
      next = null
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const pic = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })).catch(() => null)
      if (!pic) continue
      if (view.width !== pic.width || view.height !== pic.height) {
        view.width = pic.width
        view.height = pic.height
      }
      ink.drawImage(pic, 0, 0)
      // The app's own bar is under the buttons: dark on light, light on dark.
      if (!ctl.hidden && !now?.framed) {
        const [r, g, b] = ink.getImageData(Math.max(0, pic.width - 6), Math.min(6, pic.height - 1), 1, 1).data
        ctl.dataset.on = r * 0.3 + g * 0.6 + b * 0.1 > 140 ? 'light' : 'dark'
      }
      document.body.dataset.ready = '1'
      pic.close()
    }
    drawing = false
  }

  const closeList = (): void => {
    list.hidden = true
  }
  function openList(m: any): void {
    list.replaceChildren(
      ...m.items.map((o: any, i: number) => {
        const b = document.createElement('button')
        b.textContent = o.text || ' '
        b.disabled = o.off
        b.className = i === m.at ? 'on' : ''
        b.onclick = () => (say({ t: 'pick', i }), closeList(), keys.focus())
        return b
      })
    )
    const box = view.getBoundingClientRect()
    list.hidden = false
    list.style.minWidth = `${m.rect.width * scale}px`
    list.style.left = `${box.left + m.rect.x * scale}px`
    const below = box.top + (m.rect.y + m.rect.height) * scale + 2
    list.style.top = `${Math.max(4, Math.min(below, innerHeight - list.offsetHeight - 4))}px`
    list.querySelector<HTMLElement>('.on')?.scrollIntoView({ block: 'nearest' })
  }

  const live = new EventSource('live')
  live.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.t === 'frame') {
      next = m.data
      void draw()
    } else if (m.t === 'win') {
      now = m
      lay()
    } else if (m.t === 'none') {
      win.hidden = true
      away.hidden = true
    } else if (m.t === 'cursor') view.style.cursor = m.type === 'hand' || m.type === 'pointer' ? (m.type === 'hand' ? 'pointer' : 'default') : m.type
    else if (m.t === 'list') openList(m)
    else if (m.t === 'xray' && parent !== window) {
      const box = view.getBoundingClientRect()
      const r = m.d.rect
      parent.postMessage(r ? { ...m.d, rect: { x: box.left + r.x * scale, y: box.top + r.y * scale, width: r.width * scale, height: r.height * scale } } : m.d, '*')
    }
  }
  addEventListener('message', (e) => {
    if (e.source === parent && parent !== window && String(e.data?.type).startsWith('agentship:')) say(e.data.type === 'agentship:reload' ? { t: 'reload' } : { t: 'xray', d: e.data })
  })

  const mods = (e: MouseEvent | KeyboardEvent): number => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)
  const NAMES = ['left', 'middle', 'right', 'back', 'forward']
  const mouse = (type: string, e: MouseEvent, more: object = {}): void => {
    const box = view.getBoundingClientRect()
    say({ t: 'mouse', p: { type, x: (e.clientX - box.left) / scale, y: (e.clientY - box.top) / scale, modifiers: mods(e), buttons: e.buttons, ...more } })
  }
  let clicks = 0
  let clicked = { at: 0, x: 0, y: 0, b: -1 }
  view.onpointerdown = (e) => {
    e.preventDefault()
    closeList()
    keys.focus()
    view.setPointerCapture(e.pointerId)
    const again = e.timeStamp - clicked.at < 500 && Math.abs(e.clientX - clicked.x) < 5 && Math.abs(e.clientY - clicked.y) < 5 && e.button === clicked.b
    clicks = again ? clicks + 1 : 1
    clicked = { at: e.timeStamp, x: e.clientX, y: e.clientY, b: e.button }
    mouse('mousePressed', e, { button: NAMES[e.button] ?? 'none', clickCount: clicks })
  }
  view.onpointerup = (e) => mouse('mouseReleased', e, { button: NAMES[e.button] ?? 'none', clickCount: clicks })
  view.onpointermove = (e) => mouse('mouseMoved', e, { button: e.buttons & 1 ? 'left' : e.buttons & 2 ? 'right' : 'none' })
  view.onpointerleave = (e) => mouse('mouseMoved', e, { x: -1, y: -1 })
  view.oncontextmenu = (e) => e.preventDefault()
  view.addEventListener('wheel', (e) => (e.preventDefault(), closeList(), mouse('mouseWheel', e, { deltaX: e.deltaX, deltaY: e.deltaY, button: 'none' })), { passive: false })

  let composing = false
  keys.addEventListener('compositionstart', () => void (composing = true))
  keys.addEventListener('compositionend', (e) => {
    composing = false
    if (e.data) say({ t: 'text', text: e.data })
    keys.value = ''
  })
  const key = (type: string, e: KeyboardEvent): void => {
    if (composing || e.isComposing || e.key === 'Process' || e.key === 'Dead') return
    e.preventDefault()
    if (type === 'keyDown' && e.key === 'Escape' && !list.hidden) return closeList()
    // AltGr types a character, though it says Ctrl and Alt.
    const graph = e.getModifierState('AltGraph')
    const text = e.key === 'Enter' ? '\r' : e.key.length === 1 && (graph || (!e.ctrlKey && !e.metaKey && !e.altKey)) ? e.key : undefined
    const p: any = { type: type === 'keyDown' && !text ? 'rawKeyDown' : type, key: e.key, code: e.code, windowsVirtualKeyCode: e.keyCode, nativeVirtualKeyCode: e.keyCode, location: e.location, autoRepeat: e.repeat, modifiers: graph ? 0 : mods(e) }
    if (type === 'keyDown' && text) p.text = text
    say({ t: 'key', p })
  }
  keys.onkeydown = (e) => key('keyDown', e)
  keys.onkeyup = (e) => key('keyUp', e)
  // Text put in without keys: the emoji panel, voice typing.
  keys.oninput = () => {
    if (composing || !keys.value) return
    say({ t: 'text', text: keys.value })
    keys.value = ''
  }
}

const icon = (d: string): string => `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" aria-hidden="true">${d}</svg>`

export const stagePage = (): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Your app</title><style>
:root{--back:#e9e7e3;--bar:#f3f3f3;--ink:#1d1c1a;--dim:#6b6862;--card:#fff;--hover:rgb(0 0 0/7%)}
html.dark{--back:#171717;--bar:#202020;--ink:#f5f3ef;--dim:#a5a29b;--card:#2a2a2a;--hover:rgb(255 255 255/9%)}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;overflow:hidden;font:12px "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;color:var(--ink);background:var(--back);user-select:none}
button{font:inherit;color:inherit;background:none;border:0;cursor:default}
#win{position:relative;border-radius:8px;overflow:hidden;background:var(--bar);box-shadow:0 0 0 1px rgb(0 0 0/14%),0 18px 50px rgb(0 0 0/28%);visibility:hidden}
body[data-ready] #win{visibility:visible}
#win.big{border-radius:0;box-shadow:none}
#bar{display:flex;align-items:center;height:32px;padding-left:12px;gap:8px}
#name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#menu{display:flex}#menu button{height:24px;padding:0 8px;border-radius:4px;color:var(--dim)}#menu button:hover{background:var(--hover)}
#ctl{position:absolute;top:0;right:0;display:flex;z-index:1}
#ctl button{flex:1 1 46px;min-width:0;width:46px;display:grid;place-items:center}
#ctl[data-on=light]{color:#1d1c1a}#ctl[data-on=dark]{color:#f5f3ef}.framed #ctl{color:inherit}
#ctl button:hover{background:rgb(128 128 128/22%)}#ctl #close:hover{color:#fff;background:#c42b1c}#ctl button:disabled{opacity:.35}
#large .two{display:none}#large.is-big .one{display:none}#large.is-big .two{display:block}
#view{display:block;width:100%;touch-action:none}
#grip{position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize}
#keys{position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;border:0;padding:0;resize:none}
#tabs{display:flex;gap:4px;height:34px;align-items:start}#tabs button{height:26px;max-width:200px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:0 12px;border-radius:13px;color:var(--dim)}#tabs button.on{color:var(--ink);background:var(--card)}
#away{padding:10px 18px;border-radius:10px;background:var(--card);box-shadow:0 4px 16px rgb(0 0 0/18%)}
#list{position:fixed;max-height:50vh;overflow:auto;padding:4px;border-radius:8px;background:var(--card);box-shadow:0 0 0 1px rgb(0 0 0/14%),0 8px 24px rgb(0 0 0/25%);z-index:2}
#list button{display:block;width:100%;padding:6px 10px;border-radius:5px;text-align:start;white-space:nowrap}#list button:hover,#list button.on{background:var(--hover)}#list button:disabled{opacity:.4}
</style></head><body>
<div id="tabs" hidden></div>
<div id="win" role="application" aria-label="Your app’s window"><div id="bar" hidden><span id="name"></span><div id="menu"></div></div>
<div id="ctl" hidden><button id="small" aria-label="Minimize">${icon('<path d="M0 5h10"/>')}</button><button id="large" aria-label="Maximize"><span class="one">${icon('<rect x=".5" y=".5" width="9" height="9" rx="1"/>')}</span><span class="two">${icon('<rect x=".5" y="2.5" width="7" height="7" rx="1"/><path d="M2.5 2.500v-1a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1"/>')}</span></button><button id="close" aria-label="Close">${icon('<path d="m0 0 10 10M10 0 0 10"/>')}</button></div>
<canvas id="view" width="1" height="1"></canvas><div id="grip"></div></div>
<button id="away" hidden></button><div id="list" hidden></div><textarea id="keys" aria-label="Typing goes to your app" autocapitalize="off" spellcheck="false"></textarea>
<script>document.documentElement.className=location.hash.slice(1)||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');(${stageClient.toString()})()</script></body></html>`
