import { expect, it } from 'vitest'
import { toI420 } from './colour'

/** What a player does with it: BT.709, limited range. */
const shown = ([y, u, v]: number[]): number[] => {
  const l = 1.16438 * (y - 16)
  return [l + 1.79274 * (v - 128), l - 0.21325 * (u - 128) - 0.53291 * (v - 128), l + 2.1124 * (u - 128)].map((c) => Math.min(255, Math.max(0, Math.round(c))))
}

it('a colour comes back as it went in', () => {
  for (const [r, g, b] of [[228, 87, 46], [255, 255, 255], [0, 0, 0], [58, 132, 72], [20, 18, 16], [47, 109, 181], [0, 0, 255], [255, 0, 0]]) {
    const px = new Uint8Array(4 * 4 * 4)
    for (let i = 0; i < px.length; i += 4) px.set([b, g, r, 255], i)
    const f = toI420(px, 4, 4)
    expect(f.length).toBe(24)
    const back = shown([f[5], f[16], f[20]])
    ;[r, g, b].forEach((c, i) => expect(Math.abs(back[i] - c)).toBeLessThanOrEqual(3))
  }
})
