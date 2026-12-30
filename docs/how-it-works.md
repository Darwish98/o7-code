# How it works

For people who want to know what runs on their computer, and why. To use the app, read the [guide](../docs/guide.md).

- [The engine](#the-engine)
- [Safety model](#safety-model)
- [Models and routing](#models-and-routing)

## The engine

- **The Agents screen.** Claude Code fires lifecycle events on stdin to any command configured in
  `~/.claude/settings.json`. `src/bridge/bridge.js` forwards a small summary to a loopback server this app runs
  (`127.0.0.1:8934`, which refuses requests that carry an `Origin` header or a non-loopback `Host`). Session
  history is read from the transcripts Claude Code already writes under `~/.claude/projects/`.
- **Runs.** The engine (`src/main/engine/`) walks a blueprint. Every agent step is a `claude -p` call with the
  prompt on stdin, a session id the engine chose, a dollar cap, and a permission mode that cannot prompt (a
  command that is not allowed is refused, never asked about). Editing agents work in their own worktree and
  branch under the app's data folder; whatever they leave is committed for them. A gate is a shell command, a
  person's approval, an agent's judgement, or the plan's tick-boxes. Every state change is appended to a JSONL
  log, so a run can be resumed after the app closes.
- **Environment.** Each scratch copy gets the dependencies its own `package.json` declares (installed once per
  distinct manifest and lockfile, with npm, pnpm or yarn as the lockfile says). When npm itself crashes in its
  peer resolver (an old global npm does on some trees), the install is tried once more with `--legacy-peer-deps`,
  so a builder never spends its turns on npm's bugs. Commands and agents do not
  inherit o7 Code's own `PATH` entries, `npm_*` variables or `NODE_ENV`.
  A cache entry is never installed into again once agents use it: each copy gets its own `node_modules` folder with
  links to the packages, so an `npm ci` in one copy cannot break another.
- **Money.** A run's ceiling is the lower of the flow's own worst case and the limit you type in the run dialog.
  The CLI checks a step's cap after each model call, so a step can overshoot by at most one call. A plan's or a run's
  limit can be changed at any moment, while it works or while it is stopped. A step that reaches its own cap carries
  on in the same session while the run has money; what stopped at the limit carries on from there once you raise it.
- **Git.** One landing at a time moves a project's base branch; the others wait their turn. A landing merges in a
  scratch copy, tests the merged result, then moves the base only if it is still where the merge started. If it moved,
  the landing takes the new work in and tests again by itself. Conflicts are settled in order of cost: git's own
  merge, rules for files both sides only add to, answers it has seen before (`git rerere`), then an agent on the
  files that are left, then a stronger one. What was settled is kept, so another try starts where the last one ended.
  Before a task's own tests, its branch takes in what landed meanwhile, so most conflicts are met by the agent that
  knows the change.
- **Tests.** Each task is tested in its own copy, and again after merging, so one task or goal failing stops only what
  depends on it. A project never runs two test suites at once, and the computer runs at most two. A failing run is
  run once more before anyone is paid to look at it. Failures of the computer (a locked file, a missing tool, no
  network) are put right or reported, never given to an agent to fix. If the base branch fails the same way without
  the change, it says so.
- **The orchestrator.** Agents building at the same time never talk to each other: everything goes through one place
  (`src/main/plan/crewRadio.ts`), which sees when two change the same file, when a task lands and what it changed, and
  what a builder reports (`echo "CREW: ..."`). An orchestrator agent ([agents/orchestrator.md](../agents/orchestrator.md))
  then decides who must hear it and says so to them alone, between their tool calls. It reads a few seconds' worth of
  news in one short call, with no tools, and is not asked when there is nothing to decide. If it cannot answer, the
  same news goes out by fixed rules. It cannot give out tasks: the plan's order does that.
- **The window.** o7 Code draws its own title bar; Windows draws only its three buttons, in the app's colours
  (`src/main/window.ts`).

- **Steering.** The hook is also how the Agents screen steers: the app's answer to an event is printed back to
  Claude Code (`additionalContext` for a note, `permissionDecision: deny` for a refused call, `continue: false`
  to stop). A paused session's hook is held open, for at most 9 minutes, after which the agent is stopped. When
  the app is not running, or nobody is steering a session, the bridge prints nothing and costs one local request.

## Safety model

- Agents run with your Claude login and can run the allow-listed commands (`npm`, `node`, `python`, `cargo`,
  ... for the Autopilot builder) in their own branch's directory **without asking you**. Containment is the git
  worktree, not the permission mode; a worktree is not a sandbox.
- Nothing lands on your base branch except through the Land step, after the merged result has passed its tests.
- When a task's scratch worktree is removed, anything an agent left running from inside it (a dev server, say)
  is stopped first. Only processes whose command line names that worktree: never anything started from your
  project folder or anywhere else.
- "Try it" runs your project's own Vite dev server on this machine (127.0.0.1 only) and shows it inside o7 Code.
  It adds X-ray through a config in `node_modules/.agentship-xray`, which loads your own config first; your source
  files are never changed. In a three.js, Babylon, Pixi, Phaser or PlayCanvas app it also notes where each object is made, in the
  served code only. While X-ray is on, the page samples which of your app's own functions run (a
  `Document-Policy: js-profiling` header lets it), to show what runs every frame; nothing leaves the machine. The server is stopped when you close the app pane or quit.
- An app that does not use Vite is started the way its recipe says: worked out from the project's files for common
  stacks (Next, Nuxt, Astro, Angular, Create React App, Express and other Node servers, Django, Flask, FastAPI, Streamlit,
  Rails, Laravel, PHP, Go, .NET, Rust web servers, Flutter web, plain HTML), or read from `.o7/run.json`, a file
  you can edit. "Work it out" asks first, then has Claude read (never run or change) the project and write that file.
  The app runs on 127.0.0.1 behind a local proxy that adds the X-ray script to its pages, drops the headers that stop
  a site showing inside a frame, keeps links to the app's own port inside the proxy, and lets cookies work inside the
  frame. Any part can be picked; "Change this" sends the builder the part's selector, its HTML and a screenshot, saved
  in `planning/shots/` with the plan. Which task made a part is known in any stack: in a Vite app every element is
  tagged with its line; elsewhere X-ray reads what the framework notes in development (the file and line from
  Svelte and React before 19, the file from Vue, the component that rendered it from React 19 and Angular), and
  for a server-rendered page (Django, Rails, Laravel, PHP, plain HTML) searches the project's templates for what the
  part says; a page built from code (Streamlit, Gradio, a list of names in a view) is found by its exact words in
  quotes, when they are on one line of the project only. Translated words are followed from the project's
  translation files (i18next and next-intl JSON, Rails YAML, Laravel's lang files, gettext catalogues, Flutter .arb),
  filled-in numbers included, to the line of code that asks for their key (`t('checkout.title')`, Rails' `t('.title')`,
  `__('messages.welcome')`, `{% translate %}`); when several lines ask for it equally, the entry itself is given. A search that finds two equally good places gives no answer rather than a guess, and the card says when
  a place was found by searching. Git's history of that line then names the task. When X-ray turns on, every part
  of the page that says something (up to 300 at a time) is looked up at once, so the whole page is marked, not
  only what the pointer rests on; the project's source files are read once for this, and again only when they
  change. If the app is already
  running on the fixed port its recipe names, it is shown as it is and left running. Every app server Try it starts
  is noted until it stops; if o7 Code crashes or is killed, the next launch stops the ones still noted (checked by
  start time, so a process that later got the same id is left alone). On Windows the PATH is read fresh before an
  app starts, so a language installed while o7 Code is open is found without restarting it. In a Laravel, Rails
  or Django project that also uses Vite for its assets, the framework's own server is started, not Vite.
  `npm run build && npm run smoke:tryit` checks all of this against the real app with a fake `claude`.
- `bypassPermissions` is never used, and no step is ever allowed to prompt.
- Every run is shown in a confirmation first: what will execute, which branch it will move, and the limit.

## Models and routing

Each company works through its own agent CLI, signed in with your own account: **Sign in** opens that CLI's own
sign-in in a terminal, and o7 Code never sees a password or token, nor takes a subscription's token out of its CLI.
Today: Anthropic (Claude Code) and OpenAI (Codex); Google, OpenRouter and local models are listed as coming. A step
that carries on where it stopped stays with the company that started it. Codex runs in its own sandbox (read-only, or
the step's folder with no network), never asks, and its spending is counted from the tokens it reports at OpenAI's
published rate for the model that runs (a model with no published rate is priced cautiously); with a ChatGPT plan that
costs nothing extra, and the estimate still stops runaway work.

The router picks a model per step for every company: its tiers are Claude's (Haiku, Sonnet, Opus), and
`src/shared/models/ladder.ts` turns each into a rung of the other company's own ladder, from the models it offers the account
today. On Codex (**Automatic**), routine work runs on Luna and judgement (the plan, the first version, heavy review, QA)
on the frontier model (Sol, else Terra), never on one Codex marks legacy while a current one is offered, and never on a
dearer rung than the step asked for while a cheaper one is offered: on a free plan that is Luna for everything. A Codex
model can also be named in Settings, and then runs every step. Each step's effort is the highest its model takes, up to
what the step asked for, and its tokens are priced as the model that ran.

When Claude's usage runs out, tasks another company builds keep starting; their Claude steps wait for the reset by
themselves. Codex has usage bars of its own next to Claude's, from the limits Codex writes into its session logs (a
month on a free plan; hours and a week on paid ones). A Codex step gets the same MCP servers a Claude step would (the
browser for a reviewer, current docs), their tools approved for it, since nobody is there to approve them. It gets
o7 Code's skills too: Codex only finds skills in a project's or the home folder's `.agents/skills`, so nothing is
copied there; instead its prompt lists each skill's name, when to use it and where its SKILL.md is, and Codex reads
the one that fits. A step that asks for the app to look at (QA) has o7 Code start it in a scratch copy and is told
the address, since Codex's sandbox cannot run a server, and the plan tasks a builder built are ticked for it if it
forgot.

Why it is built this way: [`planning/decisions/ADR-001-plan-map.md`](../planning/decisions/ADR-001-plan-map.md). What it costs: [`planning/notes/TOKENS.md`](../planning/notes/TOKENS.md).
