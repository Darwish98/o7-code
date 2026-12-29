/**
 * A picture's pixels (BGRA) as HD video keeps them: one brightness a pixel, one pair of colours for every four, by
 * the BT.709 formula. The browser's own conversion uses the older BT.601 one and labels it HD, so every player
 * shows its colours a little wrong: a brand's orange comes out as another orange.
 */
export function toI420(px: Uint8Array, w: number, h: number): Uint8Array<ArrayBuffer> {
  const cw = w >> 1
  const out = new Uint8Array(w * h + 2 * cw * (h >> 1))
  const uAt = w * h
  const vAt = uAt + cw * (h >> 1)
  // Fixed-point (16 bits), the half added so it rounds to nearest.
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const a = (y * w + x) * 4
      const c = a + w * 4
      const [b0, g0, r0] = [px[a], px[a + 1], px[a + 2]]
      const [b1, g1, r1] = [px[a + 4], px[a + 5], px[a + 6]]
      const [b2, g2, r2] = [px[c], px[c + 1], px[c + 2]]
      const [b3, g3, r3] = [px[c + 4], px[c + 5], px[c + 6]]
      const i = y * w + x
      out[i] = (11966 * r0 + 40254 * g0 + 4064 * b0 + 1081344) >> 16
      out[i + 1] = (11966 * r1 + 40254 * g1 + 4064 * b1 + 1081344) >> 16
      out[i + w] = (11966 * r2 + 40254 * g2 + 4064 * b2 + 1081344) >> 16
      out[i + w + 1] = (11966 * r3 + 40254 * g3 + 4064 * b3 + 1081344) >> 16
      const r = r0 + r1 + r2 + r3
      const g = g0 + g1 + g2 + g3
      const b = b0 + b1 + b2 + b3
      const k = (y >> 1) * cw + (x >> 1)
      out[uAt + k] = (-6596 * r - 22189 * g + 28785 * b + 33685504) >> 18
      out[vAt + k] = (28785 * r - 26145 * g - 2640 * b + 33685504) >> 18
    }
  }
  return out
}
