// The notes under the pointer. Every `title` in the app is shown as the app's own note instead of the computer's:
// it comes sooner, matches the theme, and once one has shown the next one along is there at once.

const WAIT = 420
/** How long after one note closes the next still opens at once. */
const WARM = 320
const GAP = 8
const EDGE = 10
/** A key at the end of a title, "(Ctrl+1)", is drawn as a key. */
const KEY = /\s*\(((?:Ctrl\+)?(?:[A-Z0-9/]|Enter|Esc|Space))\)$/

let note: HTMLDivElement | null = null
let over: Element | null = null
let words = ''
let timer = 0
let closedAt = 0

function hide(): void {
  window.clearTimeout(timer)
  if (over) {
    // React may have written a newer title meanwhile: that one stays.
    if (over.isConnected && !over.hasAttribute('title')) over.setAttribute('title', words)
    over = null
  }
  if (note?.matches(':popover-open')) {
    note.hidePopover()
    closedAt = Date.now()
  }
}

function show(el: Element): void {
  if (!note) {
    note = document.createElement('div')
    note.className = 'tip'
    note.popover = 'manual'
    note.setAttribute('role', 'tooltip')
    document.body.append(note)
  }
  const key = KEY.exec(words)
  note.textContent = key ? words.slice(0, key.index) : words
  if (key) {
    const k = document.createElement('kbd')
    k.textContent = key[1]
    note.append(k)
  }
  note.showPopover()
  const at = el.getBoundingClientRect()
  const { offsetWidth: w, offsetHeight: h } = note
  const beside = el.closest('.rail')
  const below = at.bottom + GAP + h < window.innerHeight - EDGE
  const left = beside ? beside.getBoundingClientRect().right + GAP : at.left + at.width / 2 - w / 2
  const top = beside ? at.top + at.height / 2 - h / 2 : below ? at.bottom + GAP : at.top - GAP - h
  note.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - w))}px`
  note.style.top = `${Math.max(EDGE, Math.min(top, window.innerHeight - EDGE - h))}px`
}

export function startTips(): void {
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse' || !(e.target instanceof Element)) return
    const el = e.target.closest('[title]')
    if (over?.contains(e.target) && (!el || !over.contains(el) || el === over)) return
    hide()
    if (!el || !el.getAttribute('title')) return
    over = el
    words = el.getAttribute('title')!
    // Without its title the computer has nothing to show; it goes back when the pointer leaves.
    el.removeAttribute('title')
    timer = window.setTimeout(() => el.isConnected && show(el), Date.now() - closedAt < WARM ? 0 : WAIT)
  })
  for (const gone of ['pointerdown', 'wheel', 'keydown'] as const) document.addEventListener(gone, hide, { capture: true, passive: true })
  document.documentElement.addEventListener('pointerleave', hide)
  window.addEventListener('blur', hide)
}
