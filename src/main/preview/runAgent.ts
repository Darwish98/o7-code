// When o7 Code cannot tell how to start an app, an agent reads the project and writes the recipe, once.
// It reads only: it starts nothing and installs nothing. o7 Code then tries the recipe itself, and a recipe
// that fails can be worked out again with what went wrong.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentAdapter } from '../engine/adapter'
import { parseRecipe, recipeFile, type RunRecipe } from '../../shared/preview/runRecipe'
import { route } from '../../shared/models/router'
import { brief } from '../../shared/crew'

const SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    name: { type: 'string', description: 'What the app is made with, in two or three words: "Django", "Go server", "Static site".' },
    command: { type: 'string', description: 'The shell command that starts it for local development. Empty for a site with no server.' },
    port: { type: 'number', description: 'The port it always uses, only when the command cannot be told one.' },
    cwd: { type: 'string', description: 'Folder to run it in, relative to the project, when not the project itself.' },
    env: { type: 'object', additionalProperties: { type: 'string' } },
    static: { type: 'string', description: 'For a site with no server: the folder holding its index.html.' }
  },
  required: ['name', 'command']
})

export const recipePrompt = (windows: boolean, failure: string, tried: string): string =>
  [
    brief('launcher', 'main', { shell: brief('launcher', windows ? 'windows' : 'unix') }),
    ...(tried ? ['', brief('launcher', 'tried', { tried })] : []),
    ...(failure ? ['', brief('launcher', 'failed', { failure })] : [])
  ].join('\n')

export async function workOutRecipe(o: {
  adapter: AgentAdapter
  projectPath: string
  /** What the last try said when it failed, and the recipe it tried. */
  failure?: string
  tried?: RunRecipe
  signal: AbortSignal
}): Promise<{ ok: true; recipe: RunRecipe; costUsd: number } | { ok: false; error: string }> {
  const pick = route({ role: 'planner', quality: 'fast' })
  const res = await o.adapter.run({
    role: 'planner',
    prompt: recipePrompt(process.platform === 'win32', (o.failure ?? '').slice(0, 1500), o.tried ? JSON.stringify(o.tried) : ''),
    cwd: o.projectPath,
    sessionId: crypto.randomUUID(),
    resume: false,
    model: pick.model,
    effort: pick.effort,
    fallbackModels: pick.fallback,
    access: 'read',
    tools: ['Read', 'Glob', 'Grep'],
    leanTools: true,
    maxUsd: 0.6,
    jsonSchema: SCHEMA,
    env: {},
    timeoutMs: 5 * 60_000,
    signal: o.signal
  })
  if (!res.ok) return { ok: false, error: res.cancelled ? 'Stopped.' : `Could not work it out: ${res.error ?? 'unknown error'}` }
  const recipe = parseRecipe(JSON.stringify(res.structured ?? {}))
  if ('error' in recipe) return { ok: false, error: `The recipe it wrote cannot be used: ${recipe.error}` }
  const rel = recipeFile((r) => fs.existsSync(path.join(o.projectPath, r)))
  const file = path.join(o.projectPath, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(recipe, null, 2)}\n`)
  return { ok: true, recipe, costUsd: res.costUsd }
}
