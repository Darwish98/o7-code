import { describe, expect, it } from 'vitest'
import { addressIn, detectRecipe, electronRecipe, pageServer, parseRecipe, picksPort, withPort, type ProjectFiles } from './runRecipe'

/** A project made of these files. */
const project = (files: Record<string, string>): ProjectFiles => ({
  has: (rel) => rel in files || Object.keys(files).some((f) => f.startsWith(`${rel}/`)),
  read: (rel) => files[rel] ?? null,
  list: (rel) => [...new Set(Object.keys(files).filter((f) => (rel ? f.startsWith(`${rel}/`) : true)).map((f) => f.slice(rel ? rel.length + 1 : 0).split('/')[0]))]
})
const pkg = (deps: Record<string, string>, scripts: Record<string, string> = {}): string => JSON.stringify({ dependencies: deps, scripts })

describe('how to start an app, from its files', () => {
  it('knows the common JavaScript stacks, and always lets Agent Ship pick the port', () => {
    const cases: [Record<string, string>, string][] = [
      [{ 'package.json': pkg({ next: '15' }) }, 'Next.js'],
      [{ 'package.json': pkg({ nuxt: '3' }) }, 'Nuxt'],
      [{ 'package.json': pkg({ astro: '4' }) }, 'Astro'],
      [{ 'package.json': pkg({ '@angular/core': '18', '@angular/cli': '18' }) }, 'Angular'],
      [{ 'package.json': pkg({ 'react-scripts': '5' }) }, 'Create React App'],
      [{ 'package.json': pkg({ express: '4' }, { dev: 'node server.js' }) }, 'Express']
    ]
    for (const [files, name] of cases) {
      const r = detectRecipe(project(files))!
      expect(r.name).toBe(name)
      expect(picksPort(r)).toBe(true)
    }
  })

  it('runs a script with the package manager the project uses', () => {
    expect(detectRecipe(project({ 'package.json': pkg({}, { dev: 'x' }), 'pnpm-lock.yaml': '' }))!.command).toBe('pnpm run dev')
    expect(detectRecipe(project({ 'package.json': pkg({}, { start: 'x' }), 'yarn.lock': '' }))!.command).toBe('yarn start')
    expect(detectRecipe(project({ 'package.json': pkg({}, { start: 'x' }) }))!.command).toBe('npm run start')
  })

  it('knows Python, Ruby, PHP, Go and .NET servers', () => {
    expect(detectRecipe(project({ 'manage.py': '' }))!.name).toBe('Django')
    expect(detectRecipe(project({ 'requirements.txt': 'Flask==3\n', 'app.py': '' }))!.command).toBe('python3 -m flask --app app run --debug --host 127.0.0.1 --port {port}')
    expect(detectRecipe(project({ 'pyproject.toml': 'dependencies = ["fastapi"]', 'main.py': '' }))!.command).toContain('uvicorn main:app')
    expect(detectRecipe(project({ 'requirements.txt': 'streamlit', 'app.py': '' }))!.name).toBe('Streamlit')
    expect(detectRecipe(project({ Gemfile: '', 'bin/rails': '' }))!.name).toBe('Rails')
    expect(detectRecipe(project({ artisan: '' }))!.name).toBe('Laravel')
    expect(detectRecipe(project({ 'index.php': '' }))!.command).toBe('php -S 127.0.0.1:{port}')
    expect(detectRecipe(project({ 'go.mod': 'module x' }))!.env).toEqual({ PORT: '{port}' })
    expect(detectRecipe(project({ 'Shop.csproj': '<Project/>' }))!.name).toBe('.NET')
  })

  it('starts the framework that serves the pages, not the tool that builds its assets', () => {
    // Laravel, Rails and Django apps often carry a package.json with Vite for their CSS and JS.
    const assets = pkg({ vite: '8', 'laravel-vite-plugin': '3' }, { dev: 'vite' })
    expect(detectRecipe(project({ artisan: '', 'composer.json': '{}', 'package.json': assets }))!.name).toBe('Laravel')
    expect(detectRecipe(project({ Gemfile: '', 'bin/rails': '', 'package.json': assets }))!.name).toBe('Rails')
    expect(detectRecipe(project({ 'manage.py': '', 'package.json': assets }))!.name).toBe('Django')
    expect(pageServer(project({ 'package.json': assets }))).toBeNull()
  })

  it('runs a Rust app built with Trunk by Trunk, even when a package.json beside it runs its tests', () => {
    // As a real Leptos project had it: Playwright in package.json, its dev script opening a browser.
    const tests = JSON.stringify({ devDependencies: { '@playwright/test': '1' }, scripts: { dev: 'trunk serve --open' } })
    const app = { 'Cargo.toml': '[package]', 'Trunk.toml': '[build]', 'index.html': '<link data-trunk rel="rust" />', 'package.json': tests }
    expect(detectRecipe(project(app))).toEqual({ name: 'Rust (Trunk)', command: 'trunk serve --address 127.0.0.1 --port {port}' })
    expect(detectRecipe(project({ 'Cargo.toml': '[package]', 'index.html': '<link data-trunk rel="rust" />' }))!.name).toBe('Rust (Trunk)')
    // A Rust server is still run by cargo.
    expect(detectRecipe(project({ 'Cargo.toml': '[dependencies] axum = "0.8"' }))!.command).toBe('cargo run')
  })

  it("uses the project's own Python when it has a virtual environment", () => {
    expect(detectRecipe(project({ 'manage.py': '', '.venv/Scripts/python.exe': '' }), true)!.command).toBe('.venv\\Scripts\\python.exe manage.py runserver 127.0.0.1:{port}')
    expect(detectRecipe(project({ 'manage.py': '', '.venv/bin/python': '' }), false)!.command).toBe('.venv/bin/python manage.py runserver 127.0.0.1:{port}')
  })

  it('serves a site with no server as it is, and knows nothing about an empty folder', () => {
    expect(detectRecipe(project({ 'index.html': '<h1>hi</h1>' }))).toEqual({ name: 'Static site', command: '', static: '.' })
    expect(detectRecipe(project({ 'docs/index.html': '' }))!.static).toBe('docs')
    expect(detectRecipe(project({ 'notes.txt': '' }))).toBeNull()
  })
})

describe("a project's own recipe", () => {
  it('is read from JSON, with a name when it has none', () => {
    expect(parseRecipe('{"command": "make serve", "port": 8080}')).toEqual({ name: 'Custom', command: 'make serve', port: 8080 })
    expect(parseRecipe('{"static": "out"}')).toEqual({ name: 'Static site', command: '', static: 'out' })
  })

  it('says plainly what is wrong with one that cannot be used', () => {
    expect(parseRecipe('{nope')).toHaveProperty('error')
    expect((parseRecipe('{}') as { error: string }).error).toMatch(/needs a "command"/)
    expect((parseRecipe('{"command": "x", "port": "abc"}') as { error: string }).error).toMatch(/port/)
    expect((parseRecipe('{"command": "x", "cwd": "../elsewhere"}') as { error: string }).error).toMatch(/inside the project/)
  })

  it('fills the chosen port into the command and its environment', () => {
    expect(withPort({ name: 'x', command: 'serve -p {port}', env: { PORT: '{port}', MODE: 'dev' } }, 5301)).toEqual({ command: 'serve -p 5301', env: { PORT: '5301', MODE: 'dev' } })
  })
})

describe('where a server says it is', () => {
  it('reads the address from what it prints, on this machine only', () => {
    expect(addressIn('  ▲ Next.js 15\n  - Local:        http://localhost:3000\n')).toEqual({ port: 3000, url: 'http://127.0.0.1:3000' })
    expect(addressIn('Starting development server at http://127.0.0.1:8000/')).toEqual({ port: 8000, url: 'http://127.0.0.1:8000' })
    expect(addressIn('\x1b[32mUvicorn running on http://0.0.0.0:5001\x1b[0m')!.port).toBe(5001)
    expect(addressIn('Docs at https://nextjs.org/docs')).toBeNull()
  })
})

describe('a desktop app', () => {
  const cmd = (deps: string[], scripts: Record<string, string> = {}, more: Record<string, string> = {}): string | undefined =>
    electronRecipe(project({ 'package.json': pkg(Object.fromEntries(['electron', ...deps].map((d) => [d, '1'])), scripts), ...more }))?.command

  it('starts the way its own scripts start it, and never by building or packing it', () => {
    expect(cmd(['electron-vite'], { dev: 'electron-vite dev', build: 'electron-vite build' })).toBe('npm run dev')
    expect(cmd([], { start: 'electron .' })).toBe('npm run start')
    expect(cmd([], { dev: 'vite', 'electron:dev': 'concurrently "vite" "electron ."' })).toBe('npm run electron:dev')
    expect(cmd([], { start: 'electron-forge start' }, { 'pnpm-lock.yaml': '' })).toBe('pnpm run start')
    expect(cmd(['vite-plugin-electron'], { dev: 'vite' })).toBe('npm run dev')
    expect(cmd([], { dev: 'electron-builder --dir' })).toBe('npx electron .')
    expect(cmd(['electron-vite'], { build: 'electron-vite build' })).toBe('npx electron-vite dev')
  })

  it('is only one that has Electron, and a recipe with a port is its web version', () => {
    const f = project({ 'package.json': pkg({ electron: '1' }) })
    expect(electronRecipe(project({ 'package.json': pkg({ vite: '1' }) }))).toBeNull()
    expect(electronRecipe(f, { name: 'Web', command: 'npm run web', port: 5173 })).toBeNull()
    expect(electronRecipe(f, { name: 'Mine', command: 'npm run app' })?.command).toBe('npm run app')
  })
})
