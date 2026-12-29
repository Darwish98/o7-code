// The two things the studio makes, each by its own agent: how a page the agent wrote is looked at, what is shown back
// to the agent, and how the finished file comes out of it.
import type { NativeImage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { FILM, PICTURE } from '../../../config/limits'
import { PICTURE_SIZE, stillTimes, type Kind } from '../../shared/film/film'
import { film, photograph, Stage } from './camera'

/** One look at the page as it is now. */
export interface Take {
  /** What is broken, in words the agent can act on. */
  problems: readonly string[]
  /** Something can be made of it, broken or not. */
  whole: boolean
  /** The pictures the agent is shown, one a line. */
  stills: string
  /** The same for the person, small, or ''. */
  frame: string
  /** Makes the file. Gives back its length in seconds, 0 for a picture. */
  finish: (o: { signal: AbortSignal; onFrame: (done: number, frame: string) => void }) => Promise<number>
  close: () => void
}

export interface Craft {
  kind: Kind
  /** Its folder in Agent Ship's data. */
  folder: string
  /** The finished file, and what is known about it. */
  file: string
  facts: string
  agent: 'filmmaker' | 'poster'
  limits: { maxUsd: number; changeUsd: number; looks: number; stepMinutes: number }
  save: { folder: 'videos' | 'pictures'; ending: string; type: { name: string; extensions: string[] } }
  look: (dir: string) => Promise<Take>
}

const small = (img: NativeImage): string => `data:image/jpeg;base64,${img.resize({ width: 960 }).toJPEG(76).toString('base64')}`

export const CRAFTS: Readonly<Record<Kind, Craft>> = {
  film: {
    kind: 'film',
    folder: 'films',
    file: 'film.mp4',
    facts: 'film.json',
    agent: 'filmmaker',
    limits: FILM,
    save: { folder: 'videos', ending: '-demo.mp4', type: { name: 'Video', extensions: ['mp4'] } },
    async look(dir) {
      const stage = await Stage.open(dir)
      const stills = stage.length ? await stage.stills(stillTimes(stage.length, FILM.stills), path.join(dir, 'stills')) : []
      return {
        problems: stage.problems,
        whole: stage.length > 0 && stills.length > 0,
        stills: stills.map((s) => `- ${path.relative(dir, s.file).replace(/\\/g, '/')}${s.flat ? ' (one flat colour: is that meant?)' : ''}`).join('\n'),
        frame: '',
        finish: async ({ signal, onFrame }) => {
          let shown = 0
          await film(stage, path.join(dir, 'film.mp4'), {
            signal,
            onFrame: (done, img) => {
              if (Date.now() - shown < 400 && done < 1) return
              shown = Date.now()
              onFrame(done, small(img))
            }
          })
          return stage.length
        },
        close: () => stage.close()
      }
    }
  },
  picture: {
    kind: 'picture',
    folder: 'pictures',
    file: 'picture.png',
    facts: 'picture.json',
    agent: 'poster',
    limits: PICTURE,
    save: { folder: 'pictures', ending: '.png', type: { name: 'Picture', extensions: ['png'] } },
    async look(dir) {
      const shotsDir = path.join(dir, 'shots')
      const { picture, problems } = await photograph(dir, fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir) : [])
      const stills: string[] = []
      if (picture) {
        fs.mkdirSync(path.join(dir, 'stills'), { recursive: true })
        for (const [name, width, note] of [['whole.jpg', PICTURE_SIZE.width, ''], ['in-a-feed.jpg', 300, ' (as small as it is mostly seen)']] as const) {
          fs.writeFileSync(path.join(dir, 'stills', name), picture.resize({ width, quality: 'best' }).toJPEG(88))
          stills.push(`- stills/${name}${note}`)
        }
      }
      return {
        problems,
        whole: picture !== null,
        stills: stills.join('\n'),
        frame: picture ? small(picture) : '',
        finish: async () => {
          const file = path.join(dir, 'picture.png')
          // Whole, or not there: a half-written picture never replaces a good one.
          fs.writeFileSync(`${file}.part`, picture!.toPNG())
          fs.renameSync(`${file}.part`, file)
          return 0
        },
        close: () => undefined
      }
    }
  }
}
