import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { hookFile } from './electronHook'
import { openStage, type Stage } from './stage'

let stage: Stage | null = null
afterEach(() => stage?.close())

/** An app that connects, as the hook does. */
function join(s: Stage, token = s.key.split(' ')[1]): { socket: net.Socket; heard: () => string; say: (m: object) => void } {
  const socket = net.connect(Number(s.key.split(' ')[0]), '127.0.0.1')
  let heard = ''
  socket.on('data', (d) => (heard += d.toString()))
  socket.on('error', () => undefined)
  const say = (m: object): void => void socket.write(`${JSON.stringify(m)}\n`)
  say({ token })
  return { socket, heard: () => heard, say }
}
const until = async (test: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !test(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(test()).toBe(true)
}

describe('the stage a desktop app is shown on', () => {
  it('gives a page that opens later the window and picture as they are, and takes back what is done there', async () => {
    stage = await openStage()
    stage.send({ t: 'mute', on: true })
    const app = join(stage)
    app.say({ t: 'win', id: 1, title: 'Notes' })
    await stage.shown
    app.say({ t: 'frame', id: 1, data: 'x'.repeat(300_000) })
    app.say({ t: 'cursor', type: 'text' })
    await until(() => app.heard().includes('"mute"'))
    await new Promise((r) => setTimeout(r, 100))
    const reader = (await fetch(`${stage.url}live`)).body!.getReader()
    let text = ''
    while (!text.includes('xx"}\n')) text += Buffer.from((await reader.read()).value!).toString()
    expect(text).toContain('"title":"Notes"')
    await reader.cancel()
    await fetch(`${stage.url}do`, { method: 'POST', body: JSON.stringify([{ t: 'text', text: 'hej' }]) })
    await until(() => app.heard().includes('{"t":"text","text":"hej"}'))
  })

  it('lets in nobody without its key', async () => {
    stage = await openStage()
    const stranger = join(stage, 'x'.repeat(48))
    await until(() => stranger.socket.destroyed || stranger.socket.readyState !== 'open')
    expect((await fetch(new URL('/', stage.url))).status).toBe(404)
    expect((await fetch(new URL(`/${'0'.repeat(48)}/live`, stage.url))).status).toBe(404)
  })

  it('the file put before the app is whole on its own, and does nothing outside Electron', () => {
    const file = hookFile('if (window.parent === window) throw 1')
    expect(file).toContain('window.__agentshipParent === window')
    expect(() => new Function('require', file)(() => expect.unreachable())).not.toThrow()
  })
})
