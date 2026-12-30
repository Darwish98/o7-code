// How to start a project's app so o7 Code can show it: a command, and where it listens. Worked out from the
// project's files for the stacks people use most; anything else gets a recipe written by an agent, or by the
// person, in .o7/run.json. Pure: the caller hands in a way to read files, so it runs anywhere.
import { OWN_DIR, ownFile } from '../ownNames'

/** Where a project's own recipe lives, relative to the project. Plain JSON a person can edit. */
export const RECIPE_FILE = `${OWN_DIR}/run.json`
/** The recipe this project has, which may be from before the app's rename; else where a new one goes. */
export const recipeFile = (has: ProjectFiles['has']): string => ownFile('run.json', has)

export interface RunRecipe {
  /** What it is, as a person says it: "Next.js", "Django". */
  name: string
  /** The command, run in a shell. `{port}` becomes the port o7 Code picked. Empty for a static site. */
  command: string
  /** A port the app always uses, when the command has no `{port}`. Read from its output when neither says. */
  port?: number
  /** Folder to run in, relative to the project. */
  cwd?: string
  /** Extra environment. Values may use `{port}` too. */
  env?: Record<string, string>
  /** A folder of files to serve as they are (a site with no server), relative to the project. */
  static?: string
}

export interface ProjectFiles {
  /** True when this file or folder exists, relative to the project. */
  has(rel: string): boolean
  /** The text of a file, or null. */
  read(rel: string): string | null
  /** Names in a folder, or []. */
  list(rel: string): string[]
}

/** A recipe read from JSON, or why it cannot be used. */
export function parseRecipe(text: string): RunRecipe | { error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return { error: `${RECIPE_FILE} is not valid JSON: ${(err as Error).message}` }
  }
  if (!raw || typeof raw !== 'object') return { error: `${RECIPE_FILE} should hold one object, like {"command": "npm run dev"}.` }
  const r = raw as Record<string, unknown>
  const command = typeof r.command === 'string' ? r.command.trim() : ''
  const statik = typeof r.static === 'string' ? r.static.trim() : ''
  if (!command && !statik) return { error: `${RECIPE_FILE} needs a "command" that starts the app, or "static" naming a folder of files.` }
  const port = r.port === undefined ? undefined : Number(r.port)
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) return { error: `"port" in ${RECIPE_FILE} should be a number like 3000.` }
  const env: Record<string, string> = {}
  if (r.env && typeof r.env === 'object') for (const [k, v] of Object.entries(r.env as Record<string, unknown>)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && v !== undefined && v !== null) env[k] = String(v)
  const cwd = typeof r.cwd === 'string' && r.cwd.trim() ? r.cwd.trim() : undefined
  if (cwd && (cwd.includes('..') || /^([a-z]:|[\\/])/i.test(cwd))) return { error: `"cwd" in ${RECIPE_FILE} should be a folder inside the project.` }
  if (statik && (statik.includes('..') || /^([a-z]:|[\\/])/i.test(statik))) return { error: `"static" in ${RECIPE_FILE} should be a folder inside the project.` }
  return {
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 40) : statik && !command ? 'Static site' : 'Custom',
    command,
    ...(port !== undefined ? { port } : {}),
    ...(cwd ? { cwd } : {}),
    ...(Object.keys(env).length ? { env } : {}),
    ...(statik && !command ? { static: statik } : {})
  }
}

/** The command and environment with the chosen port filled in. */
export function withPort(r: RunRecipe, port: number): { command: string; env: Record<string, string> } {
  const fill = (s: string): string => s.replace(/\{port\}/g, String(port))
  return { command: fill(r.command), env: Object.fromEntries(Object.entries(r.env ?? {}).map(([k, v]) => [k, fill(v)])) }
}

/** True when o7 Code picks the port: the command or its environment asks for it. */
export const picksPort = (r: RunRecipe): boolean => /\{port\}/.test(r.command) || Object.values(r.env ?? {}).some((v) => /\{port\}/.test(v))

/** The address a server prints when it is up ("Local: http://localhost:3000/"), on this machine. */
export function addressIn(output: string): { port: number; url: string } | null {
  const m = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})[^\s'"<>]*/.exec(output.replace(/\x1b\[[0-9;]*m/g, ''))
  if (!m) return null
  const port = Number(m[1])
  return port > 0 && port < 65536 ? { port, url: `http://127.0.0.1:${port}` } : null
}

type Pkg = { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> }

const json = (text: string | null): Pkg | null => {
  if (!text) return null
  try {
    return JSON.parse(text) as Pkg
  } catch {
    return null
  }
}

/** How to run a script with the package manager the project uses. */
function runScript(f: ProjectFiles, script: string): string {
  if (f.has('pnpm-lock.yaml')) return `pnpm run ${script}`
  if (f.has('yarn.lock')) return `yarn ${script}`
  if (f.has('bun.lockb') || f.has('bun.lock')) return `bun run ${script}`
  return `npm run ${script}`
}

/** The project's Python: its own virtual environment when it has one. */
function python(f: ProjectFiles, windows: boolean): string {
  for (const dir of ['.venv', 'venv', 'env']) {
    if (windows && f.has(`${dir}/Scripts/python.exe`)) return `${dir}\\Scripts\\python.exe`
    if (!windows && f.has(`${dir}/bin/python`)) return `${dir}/bin/python`
  }
  return windows ? 'python' : 'python3'
}

/**
 * How to start an app that opens windows of its own, or null when this is not one. Its page alone is not the app:
 * opened as a website it is missing everything Electron gives it, and usually shows nothing.
 */
export function electronRecipe(f: ProjectFiles, own: RunRecipe | null = null): RunRecipe | null {
  const pkg = json(f.read('package.json'))
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies }
  if (!('electron' in deps)) return null
  // A recipe that names a port or a folder is for its web version.
  if (own) return own.command && !own.port && !picksPort(own) ? own : null
  const scripts = pkg?.scripts ?? {}
  const starts = (s: string): boolean => /\belectron(-vite (dev|preview)|-forge start|mon)?\b/.test(s) && !/electron-(builder|rebuild|packager)|electron-vite build|electron-forge (make|package|publish)/.test(s)
  // Its plugin for Vite starts Electron from a script that only says "vite".
  const plugin = Object.keys(deps).some((d) => /^vite-plugin-electron/.test(d))
  const names = ['dev', 'electron:dev', 'dev:electron', 'electron-dev', 'start', 'electron', 'electron:start']
  const name = names.find((n) => scripts[n] && (starts(scripts[n]) || (plugin && n === 'dev'))) ?? names.find((n) => scripts[n] && Object.entries(scripts).some(([k, v]) => k !== n && scripts[n].includes(k) && starts(v)))
  return { name: 'Electron', command: name ? runScript(f, name) : 'electron-vite' in deps ? 'npx electron-vite dev' : 'npx electron .' }
}

/** The first of these files that exists. */
const first = (f: ProjectFiles, names: string[]): string | undefined => names.find((n) => f.has(n))

/**
 * Frameworks whose own server renders the pages. A package.json next to one (Laravel, Rails and Django apps
 * often use Vite or webpack to build their CSS and JS) is only for assets: the framework's server is the app.
 */
export function pageServer(f: ProjectFiles, windows = false): RunRecipe | null {
  if (f.has('manage.py')) return { name: 'Django', command: `${python(f, windows)} manage.py runserver 127.0.0.1:{port}` }
  if (f.has('artisan')) return { name: 'Laravel', command: 'php artisan serve --host=127.0.0.1 --port={port}' }
  if (f.has('Gemfile') && f.has('bin/rails')) return { name: 'Rails', command: `${windows ? 'ruby ' : ''}bin/rails server -b 127.0.0.1 -p {port}` }
  return null
}

/**
 * How to start this project's app, worked out from its files, or null when nothing says. A plain Vite app is
 * not asked about: o7 Code runs those itself, with X-ray built in.
 */
export function detectRecipe(f: ProjectFiles, windows = false): RunRecipe | null {
  const server = pageServer(f, windows)
  if (server) return server
  // A Rust app compiled to WebAssembly by Trunk (Leptos, Yew and the like). A package.json beside it only runs its
  // tests, so it is not a Node app, and its packages need not be installed to see it.
  if (f.has('Cargo.toml') && (f.has('Trunk.toml') || /\bdata-trunk\b/.test(f.read('index.html') ?? '')))
    return { name: 'Rust (Trunk)', command: 'trunk serve --address 127.0.0.1 --port {port}' }
  const pkg = json(f.read('package.json'))
  if (pkg) {
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    const has = (name: string): boolean => name in deps
    const env = { PORT: '{port}', HOST: '127.0.0.1', BROWSER: 'none' }
    if (has('next')) return { name: 'Next.js', command: 'npx next dev -H 127.0.0.1 -p {port}' }
    if (has('nuxt')) return { name: 'Nuxt', command: 'npx nuxi dev --host 127.0.0.1 --port {port}' }
    if (has('astro')) return { name: 'Astro', command: 'npx astro dev --host 127.0.0.1 --port {port}' }
    if (has('@angular/core') && has('@angular/cli')) return { name: 'Angular', command: 'npx ng serve --host 127.0.0.1 --port {port}' }
    if (has('gatsby')) return { name: 'Gatsby', command: 'npx gatsby develop -H 127.0.0.1 -p {port}' }
    if (has('react-scripts')) return { name: 'Create React App', command: 'npx react-scripts start', env }
    if (has('@remix-run/dev') && !has('vite')) return { name: 'Remix', command: runScript(f, 'dev'), env }
    if (has('@11ty/eleventy')) return { name: 'Eleventy', command: 'npx @11ty/eleventy --serve --port={port}' }
    if (has('expo')) return { name: 'Expo (web)', command: 'npx expo start --web --port {port}', env: { BROWSER: 'none', CI: '1' } }
    // A web server written by hand (Express and the like) usually reads PORT; the address is also read from its output.
    if (pkg.scripts?.dev) return { name: has('express') ? 'Express' : 'Node app', command: runScript(f, 'dev'), env }
    if (pkg.scripts?.start) return { name: has('express') ? 'Express' : 'Node app', command: runScript(f, 'start'), env }
  }

  const py = python(f, windows)
  const reqs = [f.read('requirements.txt'), f.read('pyproject.toml'), f.read('Pipfile')].filter(Boolean).join('\n').toLowerCase()
  if (/\bstreamlit\b/.test(reqs)) {
    const app = first(f, ['streamlit_app.py', 'app.py', 'main.py']) ?? 'app.py'
    return { name: 'Streamlit', command: `${py} -m streamlit run ${app} --server.port {port} --server.address 127.0.0.1 --server.headless true` }
  }
  if (/\bfastapi\b/.test(reqs)) {
    const app = first(f, ['main.py', 'app.py', 'app/main.py']) ?? 'main.py'
    return { name: 'FastAPI', command: `${py} -m uvicorn ${app.replace(/\.py$/, '').replace(/\//g, '.')}:app --reload --host 127.0.0.1 --port {port}` }
  }
  if (/\bflask\b/.test(reqs)) {
    const app = first(f, ['app.py', 'wsgi.py', 'main.py', 'server.py'])
    return { name: 'Flask', command: `${py} -m flask${app ? ` --app ${app.replace(/\.py$/, '')}` : ''} run --debug --host 127.0.0.1 --port {port}` }
  }
  if (/\bgradio\b/.test(reqs)) {
    const app = first(f, ['app.py', 'main.py']) ?? 'app.py'
    return { name: 'Gradio', command: `${py} ${app}`, env: { GRADIO_SERVER_NAME: '127.0.0.1', GRADIO_SERVER_PORT: '{port}' } }
  }

  if (f.has('Gemfile') && f.has('config.ru')) return { name: 'Ruby (Rack)', command: 'bundle exec rackup -o 127.0.0.1 -p {port}' }
  if (f.has('composer.json') || f.has('index.php')) return { name: 'PHP', command: `php -S 127.0.0.1:{port}${f.has('public/index.php') ? ' -t public' : ''}` }
  if (f.has('go.mod')) return { name: 'Go', command: 'go run .', env: { PORT: '{port}' } }
  const csproj = f.list('').find((n) => /\.csproj$/i.test(n))
  if (csproj) return { name: '.NET', command: 'dotnet run --urls http://127.0.0.1:{port}', env: { ASPNETCORE_ENVIRONMENT: 'Development' } }
  if (f.has('Cargo.toml') && /\b(axum|actix-web|rocket|warp|poem)\b/.test((f.read('Cargo.toml') ?? '').toLowerCase())) return { name: 'Rust', command: 'cargo run', env: { PORT: '{port}' } }
  if (f.has('pubspec.yaml') && /\bflutter\b/.test(f.read('pubspec.yaml') ?? '')) return { name: 'Flutter (web)', command: 'flutter run -d web-server --web-hostname 127.0.0.1 --web-port {port}' }

  // A site with no server: its pages, served as they are.
  const site = ['', 'public', 'site', 'docs', 'dist', 'build', 'www'].find((d) => f.has(d ? `${d}/index.html` : 'index.html'))
  if (site !== undefined) return { name: 'Static site', command: '', static: site || '.' }
  return null
}
