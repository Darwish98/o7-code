// When Agent Ship cannot tell how to start an app, an agent reads the project and writes the recipe, once.
// It reads only: it starts nothing and installs nothing. Agent Ship then tries the recipe itself, and a recipe
// that fails can be worked out again with what went wrong.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentAdapter } from './engine/adapter'
import { parseRecipe, RECIPE_FILE, type RunRecipe } from '../shared/runRecipe'
import { route } from '../shared/router'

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

const prompt = (windows: boolean, failure: string, tried: string): string =>
  [
    "Work out how to start this project's app on this computer for local development, so a person can look at it in a browser.",
    '',
    'Read what the project says about itself: the README, package or build files (package.json, pyproject.toml,',
    'requirements.txt, Gemfile, go.mod, Cargo.toml, *.csproj, composer.json), a Makefile, Procfile, docker-compose file or',
    'similar. Start nothing, install nothing, change no file: only read, then answer.',
    '',
    'Answer with the recipe as JSON:',
    '- command: what starts the dev server, run from the project folder (or from cwd). Where the port goes, write {port}',
    '  and Agent Ship fills in a free one, in the command or in env (for example PORT={port}). Make it listen on',
    '  127.0.0.1. Prefer the project\'s own dev script or documented command over a generic one.',
    `- This computer runs ${windows ? 'Windows: the command runs in cmd.exe, so no bash-only syntax' : 'a Unix shell'}.`,
    '- port: only when the app always uses a fixed port that cannot be changed from the command or env.',
    '- If it only runs in containers, use "docker compose up" and the port it publishes.',
    '- static: for a site that is only files (no server), the folder with its index.html, and an empty command.',
    ...(tried ? ['', `Agent Ship tried this recipe: ${tried}`] : []),
    ...(failure ? ['', `and it failed with: ${failure}`, 'Find out why from the project files, and give a recipe that avoids it.'] : [])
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
    prompt: prompt(process.platform === 'win32', (o.failure ?? '').slice(0, 1500), o.tried ? JSON.stringify(o.tried) : ''),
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
  const file = path.join(o.projectPath, RECIPE_FILE)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(recipe, null, 2)}\n`)
  return { ok: true, recipe, costUsd: res.costUsd }
}
