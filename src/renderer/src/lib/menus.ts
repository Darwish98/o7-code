/** Escape with a menu open closes the menu, and only the menu: the screen or window under it stays. */
export function startMenus(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      // The browser closes the menu by itself; the key just must not reach the screens' own Escape.
      if (e.key === 'Escape' && document.querySelector('select:open')) e.stopImmediatePropagation()
    },
    true
  )
}
