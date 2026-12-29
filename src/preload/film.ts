// The filming window's only code: takes finished frames from the main process, encodes them with the browser's own
// H.264 encoder, and gives back one MP4. It shows nothing and loads nothing.
import { ipcRenderer } from 'electron'
import { toI420 } from '../shared/film/colour'
import { mp4 } from '../shared/film/mp4'

interface Setup {
  width: number
  height: number
  fps: number
  bitrate: number
}

let setup: Setup
let encoder: VideoEncoder
let avcC: Uint8Array | undefined
let done = 0
const frames: { data: Uint8Array; key: boolean }[] = []

const fail = (e: unknown): void => ipcRenderer.send('film:failed', e instanceof Error ? e.message : String(e))

/** The best profile this computer can encode, hardware or not. */
async function pick(s: Setup): Promise<VideoEncoderConfig> {
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) {
    const config: VideoEncoderConfig = { codec, width: s.width, height: s.height, framerate: s.fps, bitrate: s.bitrate, avc: { format: 'avc' }, latencyMode: 'quality' }
    if ((await VideoEncoder.isConfigSupported(config)).supported) return config
  }
  throw new Error('This computer has no H.264 encoder.')
}

ipcRenderer.on('film:start', (_e, s: Setup) => {
  setup = s
  void (async () => {
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const d = meta?.decoderConfig?.description
        if (d) avcC = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array((d as ArrayBufferView).buffer.slice((d as ArrayBufferView).byteOffset, (d as ArrayBufferView).byteOffset + (d as ArrayBufferView).byteLength) as ArrayBuffer)
        const data = new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        frames.push({ data, key: chunk.type === 'key' })
        // One frame out, room for one more in.
        ipcRenderer.send('film:encoded', ++done)
      },
      error: fail
    })
    encoder.configure(await pick(s))
    ipcRenderer.send('film:ready')
  })().catch(fail)
})

ipcRenderer.on('film:frame', (_e, i: number, pixels: Uint8Array) => {
  try {
    const frame = new VideoFrame(toI420(pixels, setup.width, setup.height), {
      format: 'I420',
      codedWidth: setup.width,
      codedHeight: setup.height,
      timestamp: Math.round((i * 1e6) / setup.fps),
      duration: Math.round(1e6 / setup.fps),
      colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false }
    })
    // A whole picture every two seconds, so a viewer can jump around in it.
    encoder.encode(frame, { keyFrame: i % (setup.fps * 2) === 0 })
    frame.close()
  } catch (e) {
    fail(e)
  }
})

ipcRenderer.on('film:end', () => {
  void encoder
    .flush()
    .then(() => {
      if (!avcC) throw new Error('The encoder gave no setup record.')
      ipcRenderer.send('film:done', mp4({ ...setup, avcC, frames }))
    })
    .catch(fail)
})
