import { ipcMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { findPlan, savePlan } from '../plan/planFile'
import { inferNeeds } from '../plan/planDeps'
import { addToPlan } from '../plan/planAdd'
import { addMustHave, dropGoal, markKept } from '../../shared/plan/goals'
import { parseKnobs, setKnob } from '../../shared/plan/knobs'
import { flipKnob } from '../plan/knobFlip'
import { commitPaths } from '../projects/projectSetup'
import { DIRECTION_FILE, OVERVIEW_FILE, PLANNING_DIR } from '../../shared/plan/planTemplate'
import { addTask, parsePlan } from '../../shared/plan/planGraph'
import { settleOneGuess } from '../plan/settleGuess'
import type { AppContext } from '../appContext'

/** The plan and its documents: reading and writing them, and every change the person makes from the map or the goal board. */
export function registerPlan(ctx: AppContext): void {
  const { projectById, workAdapter, send } = ctx
  // The Board's Autopilot switch: whether the project already has a plan to
  // point Autopilot at, and the two ways to get one there.
  ipcMain.handle('plan:check', (_evt, projectId: string) => {
    const project = projectById(projectId)
    const file = project ? findPlan(project.path) : null
    return { exists: file !== null, file }
  })
  ipcMain.handle('plan:save', (_evt, a: { projectId: string; content: string }) => {
    const project = projectById(a.projectId)
    if (!project) return { ok: false, error: 'Unknown project.' }
    return savePlan(project.path, String(a.content ?? ''))
  })

  // The plan map: reading the plan, working out dependencies, and running it.
  ipcMain.handle('plan:read', (_evt, projectId: string) => {
    const project = projectById(projectId)
    const file = project ? findPlan(project.path) : null
    if (!project || !file) return null
    try {
      return { file, text: fs.readFileSync(path.join(project.path, file), 'utf8') }
    } catch {
      return null
    }
  })
  ipcMain.handle('plan:write', async (_evt, a: { projectId: string; file: string; text: string }) => {
    const project = projectById(a.projectId)
    // Only the file findPlan names: the path never comes from the renderer.
    const file = project ? findPlan(project.path) : null
    if (!project || !file) return { ok: false, error: 'This project has no plan.' }
    try {
      fs.writeFileSync(path.join(project.path, file), String(a.text ?? ''))
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    await ctx.planRunner?.planEdited(project.id)
    return { ok: true }
  })
  ipcMain.handle('plan:infer', async (_evt, a: { projectId: string; text: string; again?: boolean }) => {
    const project = projectById(a.projectId)
    if (!project) return null
    return inferNeeds(workAdapter(), project.path, parsePlan(String(a.text ?? '')), a.again === true)
  })
  // A task added on the board joins the plan: a planner places it, the plan documents are committed, and a running plan picks it up.
  ipcMain.handle('plan:addTask', async (_evt, a: { projectId: string; task: string; shot?: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    if (!project || !planFile) return { ok: false, error: 'This project has no plan yet.' }
    let task = String(a.task ?? '').trim().slice(0, 4000)
    if (!task) return { ok: false, error: 'Say what should get done.' }
    // A picture of the part to change goes with the plan, so the builder can look at it.
    const shot = typeof a.shot === 'string' ? /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(a.shot)?.[1] : undefined
    if (shot && shot.length < 4_000_000) {
      const name = `${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')}.png`
      fs.mkdirSync(path.join(project.path, PLANNING_DIR, 'shots'), { recursive: true })
      fs.writeFileSync(path.join(project.path, PLANNING_DIR, 'shots', name), Buffer.from(shot, 'base64'))
      task += `\nA screenshot of it: ${PLANNING_DIR}/shots/${name}`
    }
    const adapter = workAdapter()
    const r = await addToPlan({
      adapter,
      projectPath: project.path,
      planFile,
      task,
      quality: ctx.planRunner?.get(project.id)?.quality,
      signal: new AbortController().signal,
      onActivity: (line) => {
        send('plan-add-activity', { projectId: project.id, line })
      }
    })
    if (!r.ok) return r
    await commitPaths(project.path, [PLANNING_DIR], r.action === 'added' ? `Plan: add task ${r.id}. ${r.title}` : `Plan: extend task ${r.id}. ${r.title}`)
    if (ctx.planRunner?.get(project.id)) await ctx.planRunner.planEdited(project.id)
    return r
  })
  // The documents the plan rests on: OVERVIEW holds the knobs and the must-haves, DIRECTION the signature moments.
  ipcMain.handle('plan:docs', (_evt, projectId: string) => {
    const project = projectById(String(projectId))
    if (!project) return null
    const read = (rel: string): string => {
      try {
        return fs.readFileSync(path.join(project.path, rel), 'utf8')
      } catch {
        return ''
      }
    }
    return { overview: read(OVERVIEW_FILE), direction: read(DIRECTION_FILE) }
  })
  // A goal dropped on the goal board: struck through where it is written, and its own tasks that have not started leave the plan.
  ipcMain.handle('plan:dropGoal', async (_evt, a: { projectId: string; goal: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    const goal = String(a.goal ?? '')
    if (!project || !planFile) return { ok: false, error: 'This project has no plan.' }
    if (!/^[MD]\d{1,3}$/.test(goal)) return { ok: false, error: 'Unknown goal.' }
    const read = (rel: string): string => {
      try {
        return fs.readFileSync(path.join(project.path, rel), 'utf8')
      } catch {
        return ''
      }
    }
    const started = new Set((ctx.planRunner?.get(project.id)?.tasks ?? []).filter((t) => ['running', 'landing', 'landed'].includes(t.status)).map((t) => t.id))
    const before = { overview: read(OVERVIEW_FILE), direction: read(DIRECTION_FILE), plan: read(planFile) }
    const r = dropGoal(before, goal, started)
    try {
      if (r.overview !== before.overview) fs.writeFileSync(path.join(project.path, OVERVIEW_FILE), r.overview)
      if (r.direction !== before.direction) fs.writeFileSync(path.join(project.path, DIRECTION_FILE), r.direction)
      if (r.plan !== before.plan) fs.writeFileSync(path.join(project.path, planFile), r.plan)
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    await commitPaths(project.path, [PLANNING_DIR, planFile], `Plan: drop ${goal}`)
    if (ctx.planRunner?.get(project.id)) await ctx.planRunner.planEdited(project.id)
    return { ok: true, removed: r.removed }
  })
  // A builder's guess, settled by the person. Keep: written down as their decision, free. Another choice: written down
  // too, with one small fix task for the goal its task serves, built with the rest of the plan.
  ipcMain.handle('plan:settleGuess', (_evt, a: { projectId: string; key: string; index: number; choice: string }) => settleOneGuess(ctx, String(a.projectId), String(a.key), Number(a.index), String(a.choice ?? '')))
  // Every goal checked now, in the running app, against the person's words: one look, asked for by the person.
  ipcMain.handle('plan:checkGoalsNow', (_evt, projectId: string) => (ctx.planRunner ? ctx.planRunner.checkGoalsNow(String(projectId)) : { ok: false, error: 'Not ready yet.' }))
  // The person looked at a built taste goal: kept as it is (said so in the plan documents), or what to change, as a fix task for that goal.
  ipcMain.handle('plan:judgeGoal', async (_evt, a: { projectId: string; goal: string; keep: boolean; words?: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    const goal = String(a.goal ?? '')
    if (!project || !planFile) return { ok: false, error: 'This project has no plan.' }
    if (!/^[MD]\d{1,3}$/.test(goal)) return { ok: false, error: 'Unknown goal.' }
    const rel = goal.startsWith('D') ? DIRECTION_FILE : OVERVIEW_FILE
    try {
      if (a.keep === true) {
        const file = path.join(project.path, rel)
        const before = fs.readFileSync(file, 'utf8')
        const after = markKept(before, goal)
        if (after !== before) fs.writeFileSync(file, after)
        await commitPaths(project.path, [PLANNING_DIR], `Plan: ${goal} kept as built`)
        return { ok: true }
      }
      const words = String(a.words ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000)
      if (!words) return { ok: false, error: 'Say what should change.' }
      const file = path.join(project.path, planFile)
      const title = words.split(/(?<=[.!?])\s/)[0].replace(/[.!?]+$/, '').slice(0, 80)
      const plan = fs.readFileSync(file, 'utf8')
      // It changes what the goal's last built task made.
      const last = parsePlan(plan).filter((t) => t.done && t.covers?.includes(goal)).at(-1)
      const added = addTask(plan, title, `The person looks at it and it is what they asked for: ${words}`, last ? [last.id] : [], {
        detail: `The person looked at the built app and asked for this change: "${words}"`,
        inApp: words,
        kind: 'polish',
        size: 'S',
        covers: [goal]
      })
      fs.writeFileSync(file, added.text)
      await commitPaths(project.path, [PLANNING_DIR, planFile], `Plan: change ${goal}. ${title}`)
      if (ctx.planRunner?.get(project.id)) await ctx.planRunner.planEdited(project.id)
      return { ok: true, added: added.id }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })
  // Something new the person wants: it becomes the last must-have, and a planner adds the task that delivers it.
  ipcMain.handle('plan:addGoal', async (_evt, a: { projectId: string; text: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    if (!project || !planFile) return { ok: false, error: 'This project has no plan yet.' }
    const text = String(a.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
    if (!text) return { ok: false, error: 'Say what you want.' }
    const file = path.join(project.path, OVERVIEW_FILE)
    let overview = ''
    try {
      overview = fs.readFileSync(file, 'utf8')
    } catch {
      return { ok: false, error: `${OVERVIEW_FILE} could not be read.` }
    }
    const added = addMustHave(overview, text)
    fs.writeFileSync(file, added.text)
    const r = await addToPlan({
      adapter: workAdapter(),
      projectPath: project.path,
      planFile,
      task: `A new must-have, ${added.id} in ${OVERVIEW_FILE}: "${text}". Add the task that delivers it. Its Covers line is ${added.id} alone.`,
      quality: ctx.planRunner?.get(project.id)?.quality,
      signal: new AbortController().signal,
      onActivity: (line) => {
        send('plan-add-activity', { projectId: project.id, line })
      }
    })
    // Without a task for it, the goal is not written either: the person can try again.
    if (!r.ok) {
      fs.writeFileSync(file, overview)
      return r
    }
    await commitPaths(project.path, [PLANNING_DIR, planFile], `Plan: add ${added.id}. ${text.slice(0, 60)}`)
    if (ctx.planRunner?.get(project.id)) await ctx.planRunner.planEdited(project.id)
    return { ...r, goal: added.id }
  })
  // A guessed decision the person confirms as it is: marked theirs, free, and nothing in the plan changes.
  ipcMain.handle('plan:keepKnob', async (_evt, a: { projectId: string; knob: string }) => {
    const project = projectById(String(a.projectId))
    if (!project) return { ok: false, error: 'Unknown project.' }
    const file = path.join(project.path, OVERVIEW_FILE)
    if (!fs.existsSync(file)) return { ok: false, error: 'This project has no plan yet.' }
    const before = fs.readFileSync(file, 'utf8')
    const knob = parseKnobs(before).find((k) => k.id === String(a.knob ?? '').toUpperCase())
    if (!knob) return { ok: false, error: 'That decision is not in the plan.' }
    const after = setKnob(before, knob.id, knob.value, { settle: true }).text
    if (after === before) return { ok: true }
    fs.writeFileSync(file, after)
    // Before the plan is approved, approving commits it with the rest of the plan.
    if (ctx.planRunner?.get(project.id)) await commitPaths(project.path, [OVERVIEW_FILE], `Plan: ${knob.id} ${knob.name}: ${knob.value} (yours)`)
    return { ok: true }
  })
  // A knob flipped on the plan map: the choice is written, a planner makes the plan match, and the documents are committed.
  ipcMain.handle('plan:flipKnob', async (_evt, a: { projectId: string; knob: string; value: string }) => {
    const project = projectById(String(a.projectId))
    const planFile = project ? findPlan(project.path) : null
    if (!project || !planFile) return { ok: false, error: 'This project has no plan yet.' }
    const live = ctx.planRunner?.get(project.id)
    if (live && (live.status === 'running' || live.status === 'blocked')) return { ok: false, error: 'Stop the plan first: it is building.' }
    const adapter = workAdapter()
    const r = await flipKnob({
      adapter,
      projectPath: project.path,
      planFile,
      knob: String(a.knob ?? '').slice(0, 10),
      value: String(a.value ?? '').slice(0, 200),
      quality: live?.quality,
      signal: new AbortController().signal,
      onActivity: (line) => {
        send('plan-add-activity', { projectId: project.id, line })
      }
    })
    if (!r.ok) return r
    await commitPaths(project.path, [PLANNING_DIR], `Plan: ${r.changes.map((c) => `${c.name} is now ${c.to}`).join(', ')}`)
    if (live) await ctx.planRunner?.planEdited(project.id)
    return r
  })
}
