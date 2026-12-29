import { useEffect, useLayoutEffect, useRef, type JSX, type ReactNode, type RefObject } from 'react'

const EDGE = 12

/**
 * A panel beside something on the rail, above everything else in the window. It lives in the browser's top layer,
 * so no screen, dialog or z-index can cover it. With `onClose` it is a dialog: a click anywhere else closes it (the
 * app inside Preview included), and so does Escape, without also closing the screen underneath.
 */
export function Above({ anchor, onClose, label, className, children }: { anchor: RefObject<HTMLElement | null>; onClose?: () => void; label?: string; className: string; children: ReactNode }): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const dialog = Boolean(onClose)

  useLayoutEffect(() => {
    const el = box.current
    const a = anchor.current
    if (!el || !a) return
    if (!el.matches(':popover-open')) el.showPopover()
    const place = (): void => {
      const at = a.getBoundingClientRect()
      const rail = a.closest('.rail')?.getBoundingClientRect() ?? at
      // A dialog rises from its button; a tag sits level with it. Neither leaves the window.
      const want = dialog ? at.bottom - el.offsetHeight : at.top + at.height / 2 - el.offsetHeight / 2
      el.style.left = `${rail.right + 8}px`
      el.style.top = `${Math.max(EDGE, Math.min(want, window.innerHeight - EDGE - el.offsetHeight))}px`
    }
    place()
    const sized = new ResizeObserver(place)
    sized.observe(el)
    window.addEventListener('resize', place)
    return () => {
      sized.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [anchor, dialog])

  useEffect(() => {
    if (!dialog) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!box.current?.contains(t) && !anchor.current?.contains(t)) close.current?.()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close.current?.()
    }
    // A click inside the previewed app never reaches this window; it only takes the focus with it.
    const onBlur = (): void => void window.setTimeout(() => document.activeElement?.tagName === 'IFRAME' && close.current?.())
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [anchor, dialog])

  return (
    <div ref={box} popover="manual" className={`above ${className}`} role={dialog ? 'dialog' : 'tooltip'} aria-label={label}>
      {children}
    </div>
  )
}
