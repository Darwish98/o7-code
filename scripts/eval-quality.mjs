// Is the plan pipeline better than one Claude session? Builds the same idea both ways and
// has a judge use each result in a real browser, blind, scoring what a person cares about:
// does it work, does it look right, does it feel good, is it what was asked for. It spends
// real usage (Opus), so run it on purpose.
//
//   1. One session:   node scripts/eval-quality.mjs single --idea "..." --out <dir> [--usd 20]
//   2. The pipeline:  npm run build && node scripts/e2e-plan.mjs --journey idea --idea "..." --minutes 240
//                     (it prints where the result is)
//   3. Judge both:    node scripts/eval-quality.mjs judge --idea "..." <dirA> <dirB> [...] [--report eval.json]
//
// The judge sees each product on its own, under a neutral name, and is told not to read
// the source: only what a person would see counts.
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const [, , mode, ...rest] = process.argv
const opt = (name, fallback) => {
  const i = rest.indexOf(name)
  return i >= 0 ? rest[i + 1] : fallback
}
const positional = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')))
const IDEA = opt('--idea', '')
const win = process.platform === 'win32'

/** The browser the judge and the single session drive: the same one the app gives its agents. */
function playwrightConfig() {
  const chrome = win ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'] : ['/Applications/Google Chrome.app', '/usr/bin/google-chrome']
  const browser = chrome.some((p) => fs.existsSync(p)) ? 'chrome' : 'msedge'
  const args = ['-y', '@playwright/mcp@0.0.83', '--headless', '--isolated', '--viewport-size', '1280,800', '--browser', browser]
  return JSON.stringify({ mcpServers: { playwright: win ? { command: 'cmd', args: ['/c', 'npx', ...args] } : { command: 'npx', args } } })
}

/** One headless Claude Code call, its JSON result parsed. */
function claude(args, prompt, cwd, timeoutMin) {
  return new Promise((resolve) => {
    const child = spawn('claude', args, { cwd, shell: win, windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    const timer = setTimeout(() => child.kill(), timeoutMin * 60_000)
    child.on('close', () => {
      clearTimeout(timer)
      try {
        resolve(JSON.parse(out))
      } catch {
        resolve({ is_error: true, result: (out || err).slice(0, 2000) })
      }
    })
    child.stdin.end(prompt)
  })
}

const quote = (a) => (win && /[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)

async function single() {
  const out = path.resolve(opt('--out', ''))
  if (!IDEA || !opt('--out')) throw new Error('single needs --idea "..." and --out <empty folder>')
  fs.mkdirSync(out, { recursive: true })
  if (fs.readdirSync(out).length) throw new Error(`${out} is not empty`)
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: out })
  const prompt = [
    IDEA,
    '',
    'Build it here, in this empty folder, as a complete, polished product: make it the best version of this you can.',
    'It must start with `npm run dev`, and `npm test` must pass. Use the browser tools to look at what you build.'
  ].join('\n')
  const tools = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'WebSearch', 'WebFetch', 'TodoWrite', 'ToolSearch', 'Agent']
  const allowed = [...tools.filter((t) => t !== 'Bash'), 'Bash(npm *)', 'Bash(npx *)', 'Bash(node *)', 'Bash(curl *)', 'Bash(ls*)', 'Bash(mkdir *)', 'Bash(cat *)', 'Bash(git status*)', 'Bash(git diff*)', 'mcp__playwright']
  const args = ['-p', '--output-format', 'json', '--session-id', crypto.randomUUID(), '--model', 'opus', '--effort', 'xhigh', '--mcp-config', quote(playwrightConfig()), '--strict-mcp-config', '--tools', ...tools, '--permission-mode', 'acceptEdits', '--permission-prompts', 'none', '--max-budget-usd', opt('--usd', '20'), '--allowedTools', ...allowed]
  const t0 = Date.now()
  const r = await claude(args, prompt, out, Number(opt('--minutes', 180)))
  console.log(JSON.stringify({ arm: 'single', dir: out, ok: !r.is_error, costUsd: r.total_cost_usd, minutes: Math.round((Date.now() - t0) / 60000), result: String(r.result ?? '').slice(0, 1500) }, null, 2))
}

const JUDGE_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    works: { type: 'integer', minimum: 1, maximum: 10 },
    looks: { type: 'integer', minimum: 1, maximum: 10 },
    feels: { type: 'integer', minimum: 1, maximum: 10 },
    matchesIdea: { type: 'integer', minimum: 1, maximum: 10 },
    best: { type: 'string' },
    worst: { type: 'string' },
    summary: { type: 'string' }
  },
  required: ['works', 'looks', 'feels', 'matchesIdea', 'best', 'worst', 'summary']
})

async function judgeOne(dir, label) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const script = ['dev', 'start', 'preview'].find((s) => pkg.scripts?.[s])
  if (!script) return { label, dir, error: 'no dev, start or preview script' }
  if (!fs.existsSync(path.join(dir, 'node_modules')) && (pkg.dependencies || pkg.devDependencies)) spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, shell: win, stdio: 'ignore' })
  const prompt = [
    `You are judging ${label}, a product someone asked for with these words:`,
    `"${IDEA}"`,
    '',
    `Start it with \`npm run ${script}\` using the Bash tool's run_in_background option, read its output for the URL, and open it with the browser tools.`,
    'Do not read its source code: judge only what a person using it would see and do. Use it properly: the first minute, every main feature, and whatever it is proud of. Take screenshots and look hard. Read the console.',
    '',
    'Score from 1 to 10, as a demanding person who had asked for this, not as its author:',
    '- works: everything works, no errors, dead ends or confusing steps;',
    '- looks: deliberate and attractive, nothing generic, placeholder or unfinished;',
    '- feels: responsive and satisfying, with moments a person would remember;',
    '- matchesIdea: it is what was asked for, at the ambition the words imply.',
    'Name the best thing and the worst thing about it, and sum it up in two sentences. Stop the app when you are done.',
    'Reply only with the JSON the schema asks for.'
  ].join('\n')
  const args = ['-p', '--output-format', 'json', '--session-id', crypto.randomUUID(), '--model', 'opus', '--effort', 'high', '--mcp-config', quote(playwrightConfig()), '--strict-mcp-config', '--tools', 'Bash', 'ToolSearch', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--max-budget-usd', '4', '--json-schema', quote(JUDGE_SCHEMA), '--allowedTools', 'Bash(npm run *)', 'Bash(npm start*)', 'mcp__playwright']
  const r = await claude(args, prompt, dir, 30)
  const s = r.structured_output
  return s ? { label, dir, ...s, costUsd: r.total_cost_usd } : { label, dir, error: String(r.result ?? 'no answer').slice(0, 400) }
}

async function judge() {
  if (!IDEA || positional.length < 1) throw new Error('judge needs --idea "..." and at least one folder')
  const results = []
  // One at a time, in its own session, under a neutral name: no product is judged against another.
  for (const [i, dir] of positional.entries()) results.push(await judgeOne(path.resolve(dir), `Product ${String.fromCharCode(65 + i)}`))
  console.log('\n| Product | Folder | works | looks | feels | matches idea | total |\n|---|---|---:|---:|---:|---:|---:|')
  for (const r of results) {
    const total = r.error ? '-' : r.works + r.looks + r.feels + r.matchesIdea
    console.log(`| ${r.label} | ${r.dir} | ${r.works ?? '-'} | ${r.looks ?? '-'} | ${r.feels ?? '-'} | ${r.matchesIdea ?? '-'} | ${total} |`)
  }
  for (const r of results) console.log(`\n${r.label}: ${r.error ?? `${r.summary}\n  best: ${r.best}\n  worst: ${r.worst}`}`)
  const report = opt('--report')
  if (report) fs.writeFileSync(report, JSON.stringify({ idea: IDEA, at: new Date().toISOString(), results }, null, 2))
}

if (mode === 'single') await single()
else if (mode === 'judge') await judge()
else {
  console.log('Usage: node scripts/eval-quality.mjs single --idea "..." --out <dir> | judge --idea "..." <dir> [<dir> ...]')
  process.exit(1)
}
