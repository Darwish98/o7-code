// Puts encoded H.264 frames into an MP4 file: one video track, a fixed frame rate, the index before the pictures so
// it plays while it loads. Written here because a demo video needs nothing more, and nothing has to be installed.

export interface Mp4Track {
  width: number
  height: number
  fps: number
  /** The decoder's setup record, as WebCodecs hands it over (avcC). */
  avcC: Uint8Array
  frames: readonly { data: Uint8Array; key: boolean }[]
}

const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const u16 = (n: number): number[] => [(n >>> 8) & 255, n & 255]
const zeros = (n: number): number[] => new Array<number>(n).fill(0)
const text = (s: string): number[] => [...s].map((c) => c.charCodeAt(0))

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function box(type: string, ...body: (Uint8Array | number[])[]): Uint8Array {
  const parts = body.map((b) => (b instanceof Uint8Array ? b : Uint8Array.from(b)))
  const size = 8 + parts.reduce((n, p) => n + p.length, 0)
  return joined([Uint8Array.from([...u32(size), ...text(type)]), ...parts])
}
const full = (type: string, flags: number, ...body: (Uint8Array | number[])[]): Uint8Array => box(type, u32(flags), ...body)

/** No turning, no scaling: the matrix every track and movie header carries. */
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32)

export function mp4(t: Mp4Track): Uint8Array<ArrayBuffer> {
  if (!t.frames.length) throw new Error('There are no frames to save.')
  // 1000 ticks a frame: whole numbers at any frame rate, 29.97 included.
  const scale = Math.round(t.fps * 1000)
  const length = t.frames.length * 1000
  const { width: w, height: h } = t

  const ftyp = box('ftyp', text('isom'), u32(512), text('isomiso2avc1mp41'))
  const table = (offset: number): Uint8Array => {
    const entry = box(
      'avc1',
      zeros(6), u16(1), zeros(16), u16(w), u16(h), u32(0x480000), u32(0x480000), u32(0), u16(1), zeros(32), u16(24), u16(0xffff),
      box('avcC', t.avcC),
      // BT.709, the colours every screen and site expects of HD video.
      box('colr', text('nclx'), u16(1), u16(1), u16(1), [0])
    )
    return box(
      'stbl',
      full('stsd', 0, u32(1), entry),
      full('stts', 0, u32(1), u32(t.frames.length), u32(1000)),
      full('stss', 0, u32(t.frames.filter((f) => f.key).length), t.frames.flatMap((f, i) => (f.key ? u32(i + 1) : []))),
      // Every frame sits in one chunk, one after the other.
      full('stsc', 0, u32(1), u32(1), u32(t.frames.length), u32(1)),
      full('stsz', 0, u32(0), u32(t.frames.length), t.frames.flatMap((f) => u32(f.data.length))),
      full('stco', 0, u32(1), u32(offset))
    )
  }
  const moov = (offset: number): Uint8Array =>
    box(
      'moov',
      full('mvhd', 0, zeros(8), u32(scale), u32(length), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2)),
      box(
        'trak',
        full('tkhd', 3, zeros(8), u32(1), zeros(4), u32(length), zeros(16), MATRIX, u32(w << 16), u32(h << 16)),
        box(
          'mdia',
          full('mdhd', 0, zeros(8), u32(scale), u32(length), u16(0x55c4), u16(0)),
          full('hdlr', 0, zeros(4), text('vide'), zeros(12), text('Video'), [0]),
          box('minf', full('vmhd', 1, zeros(8)), box('dinf', full('dref', 0, u32(1), full('url ', 1))), table(offset))
        )
      )
    )
  // The index says where the pictures start, and its own size decides that: the size does not depend on the number in it.
  const head = moov(0)
  const start = ftyp.length + head.length + 8
  const bytes = t.frames.reduce((n, f) => n + f.data.length, 0)
  return joined([ftyp, moov(start), Uint8Array.from([...u32(bytes + 8), ...text('mdat')]), ...t.frames.map((f) => f.data)]) as Uint8Array<ArrayBuffer>
}
