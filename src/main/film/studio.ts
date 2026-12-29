// Makes what Launch shows a product with: gathers what the product looks like, has an agent write it as a page, shows
// the agent pictures of its own work until nothing is broken, and turns the page into the finished file. What differs
// between the demo video and the picture to share is in crafts.ts.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { brief } from '../../shared/crew'
import type { Made, StudioAsk, StudioState, StudioStep } from '../../shared/film/film'
import { route } from '../../shared/models/router'
import type { AgentAdapter } from '../engine/adapter'
import { log } from '../log'
import type { Craft, Take } from './crafts'
import { gather, putShot } from './material'

export class Studio {
  private readonly states = new Map<string, StudioState>()
  private readonly jobs = new Map<string, AbortController>()

  /** What makes up one version: the page, the file, and what is known about it. */
  private readonly parts: readonly string[]

  constructor(
    private readonly craft: Craft,
    private readonly o: { root: string; adapter: () => AgentAdapter; send: (s: StudioState) => void }
  ) {
    this.parts = ['index.html', craft.file, craft.facts]
  }

  private dir(projectId: string): string {
    return path.join(this.o.root, projectId.replace(/[^\w-]/g, '_'))
  }

  file(projectId: string): string {
    return path.join(this.dir(projectId), this.craft.file)
  }

  /** Puts back the version that was set aside, when its successor was never finished (a failure, a stop, a crash). */
  private recover(dir: string): void {
    const hold = path.join(dir, 'hold')
    if (!fs.existsSync(hold)) return
    for (const f of this.parts) if (fs.existsSync(path.join(hold, f))) fs.copyFileSync(path.join(hold, f), path.join(dir, f))
    fs.rmSync(hold, { recursive: true, force: true })
  }

  private saved(projectId: string): Made | null {
    const dir = this.dir(projectId)
    if (!this.jobs.has(projectId)) this.recover(dir)
    try {
      if (!fs.existsSync(path.join(dir, this.craft.file))) return null
      const f = JSON.parse(fs.readFileSync(path.join(dir, this.craft.facts), 'utf8')) as Made
      return { length: Number(f.length) || 0, madeAt: Number(f.madeAt) || 0, costUsd: Number(f.costUsd) || 0, undo: fs.existsSync(path.join(dir, 'before', this.craft.file)) }
    } catch {
      return null
    }
  }

  state(projectId: string): StudioState {
    return this.states.get(projectId) ?? { kind: this.craft.kind, projectId, made: this.saved(projectId), busy: null, error: '' }
  }

  private set(projectId: string, part: Partial<StudioState>): void {
    const next = { ...this.state(projectId), ...part }
    this.states.set(projectId, next)
    this.o.send(next)
  }

  stop(projectId: string): void {
    this.jobs.get(projectId)?.abort()
  }

  stopAll(): void {
    for (const j of this.jobs.values()) j.abort()
  }

  /** The version before the last change comes back, and the changed one is kept in its place. */
  undo(projectId: string): boolean {
    const dir = this.dir(projectId)
    if (this.jobs.has(projectId) || !fs.existsSync(path.join(dir, 'before', this.craft.file))) return false
    for (const f of this.parts) {
      const [now, before, hold] = [path.join(dir, f), path.join(dir, 'before', f), path.join(dir, `${f}.swap`)]
      if (fs.existsSync(now)) fs.renameSync(now, hold)
      if (fs.existsSync(before)) fs.renameSync(before, now)
      if (fs.existsSync(hold)) fs.renameSync(hold, before)
    }
    this.set(projectId, { made: this.saved(projectId), error: '' })
    return true
  }

  async make(ask: StudioAsk, project: { id: string; path: string }): Promise<void> {
    const id = project.id
    const { craft } = this
    if (this.jobs.has(id)) return
    const had = this.saved(id)
    const job = new AbortController()
    this.jobs.set(id, job)
    const dir = this.dir(id)
    const page = path.join(dir, 'index.html')
    const hold = path.join(dir, 'hold')
    const change = ask.change && had !== null && fs.existsSync(page)
    let step: StudioStep = change ? 'write' : 'gather'
    const say = (line: string, more: Partial<NonNullable<StudioState['busy']>> = {}): void => this.set(id, { error: '', busy: { step, line, done: 0, frame: '', ...more } })
    let spent = 0
    let error = ''
    try {
      fs.mkdirSync(dir, { recursive: true })
      // What there is now is kept aside until its successor is whole.
      if (had) {
        fs.mkdirSync(hold, { recursive: true })
        for (const f of this.parts) if (fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(dir, f), path.join(hold, f))
      }
      say('Getting ready')
      if (!change) await gather({ ask, project, dir, signal: job.signal, say })
      // Taken since: a change may be about it.
      else putShot(ask.shot, path.join(dir, 'shots'))
      job.signal.throwIfAborted()

      let session: string = crypto.randomUUID()
      const pick = route({ role: 'director', quality: 'balanced' })
      const limit = change ? craft.limits.changeUsd : craft.limits.maxUsd
      const agent = async (prompt: string, resume: boolean): Promise<string> => {
        const res = await this.o.adapter().run({
          role: 'director',
          prompt,
          cwd: dir,
          sessionId: session,
          resume,
          model: pick.model,
          effort: pick.effort,
          fallbackModels: pick.fallback,
          access: 'edit',
          tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
          leanTools: true,
          maxUsd: limit - spent,
          jsonSchema: '',
          env: {},
          timeoutMs: craft.limits.stepMinutes * 60_000,
          signal: job.signal,
          onActivity: (line) => say(line)
        })
        spent += res.costUsd
        session = res.sessionId || session
        job.signal.throwIfAborted()
        return res.ok ? '' : (res.error ?? 'unknown error')
      }

      step = 'write'
      say(change ? 'Reading what you asked for' : 'Getting to know your product')
      const filled = { project: project.path.replace(/\\/g, '/'), note: ask.note }
      const failed = await agent(
        change ? brief(craft.agent, 'change', filled) : brief(craft.agent, 'main', { ...filled, link: ask.link && craft.kind === 'film' ? ` ${brief('filmmaker', 'link').trim()}` : '' }) + (ask.note ? `\n${brief(craft.agent, 'note', filled)}` : ''),
        false
      )
      // Out of money with the page written still gives something; with nothing written it does not.
      if (failed && (change || !fs.existsSync(page))) throw new Error(`The agent could not finish: ${failed}`)

      let take: Take | null = null
      try {
        let seen = ''
        for (let look = 0; ; look++) {
          step = 'look'
          say(look ? 'Checking it again' : craft.kind === 'film' ? 'Looking at every scene' : 'Looking at it', { frame: seen })
          take = await craft.look(dir)
          job.signal.throwIfAborted()
          seen = take.frame
          if (seen) say('Looking at it', { frame: seen })
          const { problems } = take
          log.info(craft.kind, `look ${look + 1}: ${take.whole ? 'whole' : 'not whole'}, ${problems.length} problems`)
          // A new one is always looked at once. After that, and after a small change, only what is broken goes back.
          const enough = !problems.length && (change || look > 0)
          if (enough) break
          if (look >= craft.limits.looks || limit - spent < 0.3) {
            if (take.whole) break
            throw new Error(`It cannot be shown: ${problems[0] ?? 'it shows nothing'}`)
          }
          take.close()
          const { stills } = take
          take = null
          const said = await agent(
            brief(craft.agent, 'look', {
              stills: stills || '- none: it could not be drawn',
              problems: problems.length ? brief(craft.agent, 'problems', { problems: problems.map((p) => `- ${p}`).join('\n') }) : ''
            }),
            true
          )
          if (said) log.info(craft.kind, `the look ended early: ${said}`)
        }

        if (craft.kind === 'film') {
          step = 'film'
          say('Filming it')
        }
        const length = await take.finish({ signal: job.signal, onFrame: (done, frame) => say('Filming it', { done, frame }) })
        const made = { length, madeAt: Date.now(), costUsd: (change ? had!.costUsd : 0) + spent }
        fs.writeFileSync(path.join(dir, craft.facts), JSON.stringify(made))
        if (had) {
          // The one before it can be gone back to, until the next.
          fs.rmSync(path.join(dir, 'before'), { recursive: true, force: true })
          fs.renameSync(hold, path.join(dir, 'before'))
        }
      } finally {
        take?.close()
      }
    } catch (e) {
      if (!job.signal.aborted) {
        error = (e as Error).message
        log.info(craft.kind, `failed: ${error}`)
      }
    }
    fs.rmSync(path.join(dir, 'stills'), { recursive: true, force: true })
    this.jobs.delete(id)
    this.set(id, { made: this.saved(id), busy: null, error })
  }
}
