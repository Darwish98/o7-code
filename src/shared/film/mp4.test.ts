import { describe, expect, it } from 'vitest'
import { mp4 } from './mp4'

/** Walks the boxes of a file: name, where its contents begin, and where it ends. */
function boxes(b: Uint8Array, from = 0, to = b.length): { type: string; at: number; end: number }[] {
  const v = new DataView(b.buffer, b.byteOffset)
  const out: { type: string; at: number; end: number }[] = []
  for (let i = from; i < to; ) {
    const size = v.getUint32(i)
    out.push({ type: String.fromCharCode(...b.subarray(i + 4, i + 8)), at: i + 8, end: i + size })
    i += size
  }
  return out
}
const find = (b: Uint8Array, ...path: string[]): { at: number; end: number } => {
  let here = { at: 0, end: b.length }
  for (const p of path) here = boxes(b, here.at, here.end).find((x) => x.type === p)!
  return here
}

describe('the video file', () => {
  const frames = [
    { data: Uint8Array.from([1, 2, 3, 4, 5]), key: true },
    { data: Uint8Array.from([6, 7]), key: false },
    { data: Uint8Array.from([8, 9, 10]), key: true }
  ]
  const file = mp4({ width: 1920, height: 1080, fps: 30, avcC: Uint8Array.from([1, 100, 0, 40]), frames })
  const v = new DataView(file.buffer)
  const stbl = ['moov', 'trak', 'mdia', 'minf', 'stbl']

  it('is whole, with the index before the pictures', () => {
    expect(boxes(file).map((b) => b.type)).toEqual(['ftyp', 'moov', 'mdat'])
    expect(boxes(file).at(-1)!.end).toBe(file.length)
  })

  it('points at the first picture, and lists the size of each', () => {
    const at = v.getUint32(find(file, ...stbl, 'stco').at + 8)
    expect([...file.subarray(at)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const sizes = find(file, ...stbl, 'stsz').at + 12
    expect([0, 1, 2].map((i) => v.getUint32(sizes + i * 4))).toEqual([5, 2, 3])
  })

  it('says how long it is, and which frames stand on their own', () => {
    const head = find(file, 'moov', 'mvhd').at
    expect(v.getUint32(head + 16) / v.getUint32(head + 12)).toBeCloseTo(0.1)
    const keys = find(file, ...stbl, 'stss').at
    expect([v.getUint32(keys + 4), v.getUint32(keys + 8), v.getUint32(keys + 12)]).toEqual([2, 1, 3])
  })

  it('is never made from nothing', () => {
    expect(() => mp4({ width: 2, height: 2, fps: 30, avcC: new Uint8Array(), frames: [] })).toThrow('no frames')
  })
})
