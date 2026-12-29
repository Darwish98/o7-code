// The browser preview's demo video and picture: a few drawn frames, encoded for real, so there is a true MP4 to play.
import { mp4 } from '../../../shared/film/mp4'
import { PICTURE_SIZE, STUDIO_STEPS, type Kind, type StudioAsk, type StudioState } from '../../../shared/film/film'

const [W, H, FPS, FRAMES] = [1280, 720, 30, 150]

function paint(g: CanvasRenderingContext2D, i: number, name: string): void {
  const out = (from: number, length: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, (i / FPS - from) / length)), 4)
  g.fillStyle = '#e4572e'
  g.fillRect(0, 0, W, H)
  g.fillStyle = '#ffb84d'
  g.beginPath()
  g.arc(W - 160, H + 260 - 320 * out(0, 2.4), 330, 0, 7)
  g.fill()
  g.fillStyle = '#fff6ec'
  g.font = '700 104px Georgia, serif'
  g.globalAlpha = out(0.2, 0.6)
  g.fillText(name, 90, H / 2 + 60 * (1 - out(0.2, 0.8)))
  g.font = '400 34px system-ui'
  g.globalAlpha = out(1, 0.6)
  g.fillText('This is only a sample.', 96, H / 2 + 70)
  g.globalAlpha = 1
}

async function encode(name: string, onFrame: (done: number, frame: string) => void): Promise<Uint8Array<ArrayBuffer>> {
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d')!
  const frames: { data: Uint8Array; key: boolean }[] = []
  let avcC = new Uint8Array()
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description) avcC = new Uint8Array(meta.decoderConfig.description as ArrayBuffer)
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      frames.push({ data, key: chunk.type === 'key' })
    },
    error: () => undefined
  })
  enc.configure({ codec: 'avc1.42e028', width: W, height: H, framerate: FPS, bitrate: 4e6, avc: { format: 'avc' } })
  for (let i = 0; i < FRAMES; i++) {
    paint(g, i, name)
    const f = new VideoFrame(c, { timestamp: (i * 1e6) / FPS })
    enc.encode(f, { keyFrame: i % 30 === 0 })
    f.close()
    if (i % 6 === 0) {
      onFrame(i / FRAMES, c.toDataURL('image/jpeg', 0.7))
      await new Promise((r) => setTimeout(r, 90))
    }
  }
  await enc.flush()
  return mp4({ width: W, height: H, fps: FPS, avcC, frames })
}

async function picture(a: StudioAsk): Promise<HTMLCanvasElement> {
  const c = document.createElement('canvas')
  c.width = PICTURE_SIZE.width
  c.height = PICTURE_SIZE.height
  const g = c.getContext('2d')!
  g.fillStyle = '#e4572e'
  g.fillRect(0, 0, c.width, c.height)
  g.fillStyle = '#fff6ec'
  g.font = '700 92px Georgia, serif'
  g.fillText(a.change ? `${a.name}, again` : a.name, 72, 300)
  g.font = '400 32px system-ui'
  g.fillText('This is only a sample.', 76, 360)
  return c
}

const states = new Map<string, StudioState>()
const files = new Map<string, Uint8Array<ArrayBuffer>>()
const heard = new Set<(s: StudioState) => void>()
const stopped = new Set<string>()
const key = (kind: Kind, projectId: string): string => `${kind}:${projectId}`
const get = (kind: Kind, projectId: string): StudioState => states.get(key(kind, projectId)) ?? { kind, projectId, made: null, busy: null, error: '' }

async function make(a: StudioAsk): Promise<void> {
  const id = key(a.kind, a.projectId)
  const set = (part: Partial<StudioState>): void => {
    const s = { ...get(a.kind, a.projectId), ...part }
    states.set(id, s)
    heard.forEach((f) => f(s))
  }
  stopped.delete(id)
  const lines: Record<string, string[]> = {
    gather: ['Collecting its fonts and pictures', 'Opening your app for a picture'],
    write: ['Reading DIRECTION.md', 'Writing index.html'],
    look: ['Looking at it', 'Writing index.html']
  }
  const drawn = await picture(a)
  for (const s of STUDIO_STEPS[a.kind]) {
    if (a.change && s.id === 'gather') continue
    for (const line of lines[s.id] ?? []) {
      if (stopped.has(id)) return set({ busy: null })
      set({ error: '', busy: { step: s.id, line, done: 0, frame: a.kind === 'picture' && s.id === 'look' ? drawn.toDataURL('image/jpeg', 0.7) : '' } })
      await new Promise((r) => setTimeout(r, 1100))
    }
  }
  const undo = get(a.kind, a.projectId).made !== null
  if (a.kind === 'film') files.set(id, await encode(a.change ? `${a.name}, again` : a.name, (done, frame) => set({ busy: { step: 'film', line: 'Filming it', done, frame } })))
  else files.set(id, new Uint8Array(await (await new Promise<Blob>((r) => drawn.toBlob((b) => r(b!), 'image/png'))).arrayBuffer()))
  set({ busy: null, made: { length: a.kind === 'film' ? FRAMES / FPS : 0, madeAt: Date.now(), costUsd: a.kind === 'film' ? 1.84 : 0.61, undo } })
}

export const mockStudio = {
  studioState: async (kind: Kind, projectId: string) => get(kind, projectId),
  studioMake: async (a: StudioAsk) => {
    void make(a)
    return true
  },
  studioStop: async (kind: Kind, projectId: string) => void stopped.add(key(kind, projectId)),
  studioUndo: async () => true,
  studioBytes: async (kind: Kind, projectId: string) => files.get(key(kind, projectId)) ?? null,
  studioSave: async (kind: Kind, _projectId: string, name: string) => (kind === 'film' ? `C:\\Videos\\${name}-demo.mp4` : `C:\\Pictures\\${name}.png`),
  onStudioState: (cb: (s: StudioState) => void) => {
    heard.add(cb)
    return () => void heard.delete(cb)
  }
}
