import { describe, expect, it } from 'vitest'
import { fitView, keepView, showSpot, zoomView } from './view'

const WINDOW = { width: 1000, height: 600 }

describe('the view of a plan', () => {
  it('opens with the whole drawing in the window, never larger than life', () => {
    expect(fitView(WINDOW, { width: 800, height: 300 })).toEqual({ k: 1, x: 100, y: 150 })
    const v = fitView(WINDOW, { width: 2000, height: 800 })
    expect(v).toEqual({ k: 0.5, x: 0, y: 100 })
  })

  it('starts a plan too large to read whole at its beginning', () => {
    const v = fitView(WINDOW, { width: 9000, height: 600 })
    expect(v.k).toBe(0.4)
    expect(v.x).toBe(0)
  })

  it('keeps the top free for the step names once it has to shrink', () => {
    expect(fitView(WINDOW, { width: 800, height: 300 }, 30).y).toBe(150)
    const v = fitView(WINDOW, { width: 1000, height: 1140 }, 30)
    expect(v).toEqual({ k: 0.5, x: 250, y: 30 })
  })

  it('zooms to what is under the pointer', () => {
    const v = { k: 0.8, x: -40, y: 25 }
    const at = { x: 610, y: 220 }
    const z = zoomView(v, 1.7, at)
    expect((at.x - z.x) / z.k).toBeCloseTo((at.x - v.x) / v.k)
    expect((at.y - z.y) / z.k).toBeCloseTo((at.y - v.y) / v.k)
  })

  it('stops at the ends without sliding away', () => {
    const v = { k: 2.5, x: 10, y: 10 }
    expect(zoomView(v, 3, { x: 500, y: 300 })).toEqual(v)
    expect(zoomView({ k: 1, x: 0, y: 0 }, 0.01, { x: 0, y: 0 }).k).toBe(0.3)
  })

  it('never lets the drawing leave the window', () => {
    const drawing = { width: 1200, height: 700 }
    for (const x of [-9000, 0, 9000])
      for (const y of [-9000, 0, 9000]) {
        const v = keepView({ k: 1, x, y }, WINDOW, drawing)
        expect(Math.min(v.x + drawing.width, WINDOW.width) - Math.max(v.x, 0)).toBeGreaterThanOrEqual(140)
        expect(Math.min(v.y + drawing.height, WINDOW.height) - Math.max(v.y, 0)).toBeGreaterThanOrEqual(140)
      }
  })

  it('brings a stop into the window with the least movement, and leaves one already there', () => {
    const v = { k: 1, x: 0, y: 0 }
    expect(showSpot(v, { x: 500, y: 300 }, WINDOW, 120)).toEqual(v)
    expect(showSpot(v, { x: 1400, y: 300 }, WINDOW, 120)).toEqual({ k: 1, x: -520, y: 0 })
  })
})
