// Moving about a drawing that may be larger than its window: how far in, and what stands at the window's corner.
// Pure sums, so zooming to the pointer and never losing the drawing can be tested.

export interface View {
  /** 1 is life size. */
  k: number
  /** Where the drawing's top left corner stands in the window. */
  x: number
  y: number
}

interface Box {
  width: number
  height: number
}

/** Never smaller than this on opening: below it, names cannot be read, so a very large plan starts at its beginning. */
const FIT_LEAST = 0.4
const LEAST = 0.3
const MOST = 2.5
/** How much of the drawing always stays in the window. */
const KEEP = 140

/**
 * The whole drawing in the window, in the middle, never larger than life. Once it has to shrink, `head` is kept free
 * at the top: what stands there stays life size, so its room does not shrink with the drawing.
 */
export function fitView(window: Box, drawing: Box, head = 0): View {
  const over = drawing.width > window.width || drawing.height > window.height
  const top = over ? head : 0
  const k = Math.max(FIT_LEAST, Math.min(1, window.width / drawing.width, (window.height - top) / drawing.height))
  const at = (room: number, size: number): number => (size * k > room ? 0 : (room - size * k) / 2)
  return { k, x: at(window.width, drawing.width), y: top + at(window.height - top, drawing.height) }
}

/** The same view with the drawing brought back if it was about to leave the window. */
export function keepView(v: View, window: Box, drawing: Box): View {
  const hold = (at: number, room: number, size: number): number => {
    const keep = Math.min(KEEP, size / 2, room / 2)
    return Math.min(room - keep, Math.max(keep - size, at))
  }
  return { k: v.k, x: hold(v.x, window.width, drawing.width * v.k), y: hold(v.y, window.height, drawing.height * v.k) }
}

/** In or out by a factor, with whatever is under `at` staying under it. */
export function zoomView(v: View, by: number, at: { x: number; y: number }): View {
  const k = Math.min(MOST, Math.max(LEAST, v.k * by))
  return { k, x: at.x - ((at.x - v.x) * k) / v.k, y: at.y - ((at.y - v.y) * k) / v.k }
}

/** The least movement that brings a spot of the drawing, and `room` around it, into the window. */
export function showSpot(v: View, spot: { x: number; y: number }, window: Box, room: number): View {
  const into = (at: number, size: number): number => {
    const pad = Math.min(room, size / 2)
    return at < pad ? pad - at : at > size - pad ? size - pad - at : 0
  }
  return { k: v.k, x: v.x + into(spot.x * v.k + v.x, window.width), y: v.y + into(spot.y * v.k + v.y, window.height) }
}
