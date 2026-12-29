import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react'
import { fitView, keepView, showSpot, zoomView, type View } from '../../../shared/plan/view'

interface Box {
  width: number
  height: number
}

/** How far a press may wander and still be a click. */
const DRAG_FROM = 4
/** One press of a zoom button or key. */
export const STEP = 1.3
/** The room the steps' names take at the top. */
const HEAD = 26

/**
 * Lets a person move about a drawing like a map: the wheel (or a pinch) goes in and out at the pointer, dragging
 * moves it, and + - 0 do the same from the keyboard. Until they do, the whole drawing is kept in the window.
 */
export function useMapView(
  box: RefObject<HTMLDivElement | null>,
  size: Box,
  drawing: Box
): {
  view: View
  /** True until the person moves it: the whole drawing is in the window. */
  whole: boolean
  /** Moves glide, but not while a hand is on it. */
  glide: boolean
  style: CSSProperties
  zoom: (by: number) => void
  fit: () => void
  show: (spot: { x: number; y: number }) => void
  /** Whether the press that just ended was a drag, so it is not also a click. */
  dragged: () => boolean
  hand: { onPointerDown: (e: PointerEvent) => void; onPointerMove: (e: PointerEvent) => void; onPointerUp: () => void; onPointerCancel: () => void }
  holding: boolean
} {
  const [moved, setMoved] = useState<View | null>(null)
  const [glide, setGlide] = useState(true)
  const [holding, setHolding] = useState(false)
  const whole = useMemo(() => fitView(size, drawing, HEAD), [size, drawing])
  const view = useMemo(() => (moved ? keepView(moved, size, drawing) : whole), [moved, size, drawing, whole])
  // What the listeners below read: always the view on screen, without adding them anew on every move.
  const now = useRef({ view, size, drawing })
  now.current = { view, size, drawing }

  const go = useCallback((next: (v: View) => View, gliding: boolean) => {
    setGlide(gliding)
    const { view, size, drawing } = now.current
    const to = keepView(next(view), size, drawing)
    // Kept at once too: several wheel ticks can come before the next drawing.
    now.current.view = to
    setMoved(to)
  }, [])
  const zoom = useCallback((by: number) => go((v) => zoomView(v, by, { x: now.current.size.width / 2, y: now.current.size.height / 2 }), true), [go])
  const fit = useCallback(() => {
    setGlide(true)
    setMoved(null)
  }, [])
  // With the whole drawing in the window everything is in view already; a large one may start with only its beginning.
  const show = useCallback((spot: { x: number; y: number }) => go((v) => showSpot(v, spot, now.current.size, 110), true), [go])

  // Not React's own handler: only this one may stop the page from zooming or scrolling as well.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const lines = e.deltaMode === 1 ? 16 : 1
      if (e.shiftKey) return go((v) => ({ ...v, x: v.x - (e.deltaX || e.deltaY) * lines }), false)
      const edge = el.getBoundingClientRect()
      // A pinch arrives as small steps with Ctrl held; a wheel as steps of about a hundred.
      go((v) => zoomView(v, Math.exp(-e.deltaY * lines * (e.ctrlKey && Math.abs(e.deltaY) < 50 ? 0.01 : 0.0015)), { x: e.clientX - edge.left, y: e.clientY - edge.top }), false)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [box, go])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const at = e.target instanceof Element ? e.target : null
      if (e.altKey || at?.closest('input, textarea, select, [contenteditable]')) return
      if (e.key === '+' || e.key === '=') zoom(STEP)
      else if (e.key === '-') zoom(1 / STEP)
      else if (e.key === '0') fit()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoom, fit])

  const press = useRef<{ id: number; x: number; y: number; from: View; drag: boolean } | null>(null)
  const wasDrag = useRef(false)
  const end = (): void => {
    wasDrag.current = press.current?.drag ?? false
    press.current = null
    setHolding(false)
  }
  return {
    view,
    whole: moved === null,
    glide,
    holding,
    style: { transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` },
    zoom,
    fit,
    show,
    dragged: () => wasDrag.current,
    hand: {
      onPointerDown: (e) => {
        wasDrag.current = false
        if (e.button === 0 || e.button === 1) press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: now.current.view, drag: false }
      },
      onPointerMove: (e) => {
        const p = press.current
        if (!p || p.id !== e.pointerId) return
        const [dx, dy] = [e.clientX - p.x, e.clientY - p.y]
        if (!p.drag) {
          if (Math.hypot(dx, dy) < DRAG_FROM) return
          p.drag = true
          setHolding(true)
          // From here on the press belongs to the map, even past its edge or over a task.
          e.currentTarget.setPointerCapture(e.pointerId)
        }
        go(() => ({ k: p.from.k, x: p.from.x + dx, y: p.from.y + dy }), false)
      },
      onPointerUp: end,
      onPointerCancel: end
    }
  }
}
