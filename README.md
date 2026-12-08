# Agent Ship

A local-first desktop app for running coding agents on your own repositories, and for seeing which of their
work needs you. It sits on top of the `claude` CLI (Claude Code) and **uses whatever account that CLI is
signed in to**: Agent Ship holds no API key or token of its own. What it adds is structure around the agents:
each one works in its own git branch, its work is checked by real commands, and a run is held to a spending
limit you set.

> Status: it works end to end on Windows. macOS and Linux have never been run (see Limitations).
> The project's own plan and history are in [`planning/`](planning/); start with
> [`planning/STRATEGY.md`](planning/STRATEGY.md) for where the product is going and why.

## What is in it

- **The Board** - mission control over every project, organised by what a person should do next: *Needs you*,
  *Running*, *Ready to land*, *Done*. One task is one card, whether it began as a session, a flow run or a branch,
  and every card is a receipt: titled by what was asked, with a Build/Test/Merge/Land track, whether a gate
  verified the work, what it cost, and at most one next action. **New task** (`N`) is the one place work starts:
  *Into the plan* (a planner places it in the project's plan with its dependencies), *Verified* (gated pipeline),
  *Best of 3* (tournament), *Quick* (plain session), or one of your own playbooks. `/` filters, `j`/`k` move
  between cards. A project's bar holds one control, its **Plan**: where it stands, and **Continue** when it
  stopped short. (In the code and older docs the Board is called the Floor.)
- **Live** - every agent at work, and one up close: what it was asked, what it says, each tool call and its
  result, its own todo list and the files it touched, read live from its transcript. You can **send it a note**
  (it reads it after its current step), **pause** it before its next action and allow or refuse that action with a
  reason, or **stop** it. This works for sessions you started yourself and for the engine's own steps, through the
  same hook that feeds the board. Where Claude Code stored a thought without its text, Live says "not recorded".
- **Playbooks** - repeatable orchestrations (agents, gates, fan-out/join, merge, land), saved as plain JSON in
  `<repo>/.agentship/flows/` so a team shares them. Each card shows its steps, what it guarantees and its last run;
  the node editor (formerly "Blueprints") opens from Edit or Customize and lights up while a playbook runs.
- **The plan** - a map of every task and what it waits for, with the likely cost shown before you approve. Agents
  then build every task in dependency order, each in its own branch: a first usable version alone, then the rest in
  parallel. A router picks each step's model and effort from your quality setting (Fast, Balanced, Best). Tests and
  an independent reviewer, who opens the app in a real browser, check each task; finished work lands one at a time.
  Then, as you chose under **After building**: nothing (**Don't try it out**, Fast's default), or an agent uses the result and
  scores it, and either suggests fixes that wait for you to pick (**Suggest fixes**, the default) or builds them
  straight away (**Fix automatically**). Fixes are tagged in the plan with the look they came from. **Stop** pauses each task where it is and
  **Continue** resumes that same run. The earlier one-session loop is still a playbook template.
- **Interview** - for a project with no plan, a creative director offers three concepts, then an agent interviews you
  (one question at a time, with options and a live "plan so far" panel, saying what it is doing while it thinks) and
  writes `planning/OVERVIEW.md`, `DIRECTION.md`, `DESIGN.md` and `PLAN.md` after you approve a preview.
- **Land** - merge a branch into the base in a scratch copy, test the merged result (an agent repairs a failure),
  and only then move the base branch. Your checkout is never touched until that last step.
- **Usage** - what is left of your Claude plan's 5-hour and weekly windows, as Claude Code itself reports them on
  every call. When a window is used up, every run waits for its reset and carries on by itself (the app shows Pip
  asleep with a countdown, and keeps the computer awake while work is in progress).
  Codex has bars of its own next to Claude's, from the limits Codex writes into its session logs (a month on a free
  plan; hours and a week on paid ones). Codex steps wait out a used-up Codex window the same way, and new plan tasks
  wait for whichever company builds them.
- **Models** - which AI company does each job: builds, reviews, planning, small calls (Claude Code unless you choose
  another). Each company works through its own agent CLI, signed in with your own account: **Sign in** opens that
  CLI's own sign-in in a terminal, and Agent Ship never sees a password or token, nor takes a subscription's token
  out of its CLI. Today: Anthropic (Claude Code) and OpenAI (Codex); Google, OpenRouter and local models are listed
  as coming. A step that carries on where it stopped stays with the company that started it. Codex runs in its own
  sandbox (read-only, or the step's folder with no network), never asks, and its spending is counted from the
  tokens it reports at OpenAI's published rate for the model that runs (a model with no published rate is
  priced cautiously); with a ChatGPT plan that costs nothing extra, and the estimate still stops runaway work.
  **Second opinion** has a different company review each build than the one that built it. The router picks a model
  per step for every company: its tiers are Claude's (Haiku, Sonnet, Opus), and `src/shared/ladder.ts` turns each into
  a rung of the other company's own ladder, from the models it offers the account today. On Codex (**Automatic**),
  routine work runs on Luna and judgement (the plan, the first version, heavy review, QA) on the frontier model (Sol,
  else Terra), never on one Codex marks legacy while a current one is offered, and never on a dearer rung than the step
  asked for while a cheaper one is offered: on a free plan that is Luna for everything. A Codex model can also be
  named in Settings, and then runs every step. Each step's effort is the highest its model takes, up to what the step
  asked for, and its tokens are priced as the model that ran. When Claude's usage runs out,
  tasks another company builds keep starting; their Claude steps wait for the reset by themselves. A Codex step gets the
  same MCP servers a Claude step would (the browser for a reviewer, current docs), their tools approved for it, since
  nobody is there to approve them. It gets Agent Ship's skills too: Codex only finds skills in a project's or the
  home folder's `.agents/skills`, so nothing is copied there; instead its prompt lists each skill's name, when to use
  it and where its SKILL.md is, and Codex reads the one that fits. A step that asks for the app to look at (QA) has
  Agent Ship start it in a scratch copy and is told the address, since Codex's sandbox cannot run a server, and the
  plan tasks a builder built are ticked for it if it forgot.

## From a folder to landed code

1. **Add any folder.** One with no git becomes a repository with a first commit and a `.gitignore` that keeps secrets out. A folder already in a repository is never touched.
2. **An empty project opens an interview.** Any project has a **Plan** button. Where a choice is something you can see, each option shows a small picture, so you can pick by looking.
3. **See the whole plan as a map** before anything runs: every task, and what it waits for. Edit, add or remove tasks; loops are caught. Nothing runs until you approve.
4. **Every task is on the board from the start.** Tasks that do not depend on each other build in parallel. A failed task blocks only what depends on it, and says why.
5. **Land it your way.** On your base branch, or through GitHub: open a PR, test the merged result, wait for checks, then merge only the commit that was tested. Agent Ship never uses `--admin` or force-push, so your branch protection decides.

Why it is built this way: [`planning/ADR-001-plan-map.md`](planning/ADR-001-plan-map.md). What it costs: [`planning/TOKENS.md`](planning/TOKENS.md).

## How it works

- **Live view.** Claude Code fires lifecycle events on stdin to any command configured in
  `~/.claude/settings.json`. `hooks/bridge.js` forwards a small summary to a loopback server this app runs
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
  inherit Agent Ship's own `PATH` entries, `npm_*` variables or `NODE_ENV`.
- **Money.** A run's ceiling is the lower of the flow's own worst case and the limit you type in the run dialog.
  The CLI checks a step's cap after each model call, so a step can overshoot by at most one call.

- **Steering.** The hook is also how the Live tab steers: the app's answer to an event is printed back to
  Claude Code (`additionalContext` for a note, `permissionDecision: deny` for a refused call, `continue: false`
  to stop). A paused session's hook is held open, for at most 9 minutes, after which the agent is stopped. When
  the app is not running, or nobody is steering a session, the bridge prints nothing and costs one local request.

## Safety model, plainly

- Agents run with your Claude login and can run the allow-listed commands (`npm`, `node`, `python`, `cargo`,
  ... for the Autopilot builder) in their own branch's directory **without asking you**. Containment is the git
  worktree, not the permission mode; a worktree is not a sandbox.
- Nothing lands on your base branch except through the Land step, after the merged result has passed its tests.
- When a task's scratch worktree is removed, anything an agent left running from inside it (a dev server, say)
  is stopped first. Only processes whose command line names that worktree: never anything started from your
  project folder or anywhere else.
- "Try it" runs your project's own Vite dev server on this machine (127.0.0.1 only) and shows it inside Agent Ship.
  It adds X-ray through a config in `node_modules/.agentship-xray`, which loads your own config first; your source
  files are never changed. In a three.js, Babylon, Pixi, Phaser or PlayCanvas app it also notes where each object is made, in the
  served code only. While X-ray is on, the page samples which of your app's own functions run (a
  `Document-Policy: js-profiling` header lets it), to show what runs every frame; nothing leaves the machine. The server is stopped when you close the app pane or quit.
- An app that does not use Vite is started the way its recipe says: worked out from the project's files for common
  stacks (Next, Nuxt, Astro, Angular, Create React App, Express and other Node servers, Django, Flask, FastAPI, Streamlit,
  Rails, Laravel, PHP, Go, .NET, Rust web servers, Flutter web, plain HTML), or read from `.agentship/run.json`, a file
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
  is noted until it stops; if Agent Ship crashes or is killed, the next launch stops the ones still noted (checked by
  start time, so a process that later got the same id is left alone). On Windows the PATH is read fresh before an
  app starts, so a language installed while Agent Ship is open is found without restarting it. In a Laravel, Rails
  or Django project that also uses Vite for its assets, the framework's own server is started, not Vite.
  `npm run build && npm run smoke:tryit` checks all of this against the real app with a fake `claude`.
- `bypassPermissions` is never used, and no step is ever allowed to prompt.
- Every run is shown in a confirmation first: what will execute, which branch it will move, and the limit.

## Privacy

No analytics, no crash reports, no account. What leaves your computer (the AI company you chose, a version
check at GitHub, library docs from Context7) and how to turn each off: [PRIVACY.md](PRIVACY.md).

## Developing

Models, prices, routing tables, cost estimates, the AI companies and every limit live in [`config/`](config/):
data only, a comment on each value, checked by the typecheck and `config/config.test.ts`. Its README says what to
change when a new model comes out. A person can change most of them in the app too (**Settings**, the gear at the
foot of the rail, **Advanced**): saved apart, checked, and applied on the next start.

```bash
npm ci                 # exactly the versions in package-lock.json
npm run dev            # Electron + Vite with HMR
npm run typecheck
npm test               # unit and integration tests (fake CLI, real git repositories)
npm run build
```

Opening `http://localhost:5173` in a plain browser during `npm run dev` loads the renderer with sample data
(`src/renderer/src/lib/devMock.ts`) and a scripted interview, with no engine behind it.

Tests that drive the real thing (build first with `npm run build`):

```bash
npm run smoke                       # the real Electron app, a fake CLI: Floor, a run, Land, Commit & land
npm run smoke:parallel              # tournament, resume after closing, resume after a hard kill
npm run smoke:models                # Settings, Models: a job given to Codex reaches Codex (fake claude and codex)
npm run e2e:codex                   # a whole plan task built, reviewed and landed by the REAL Codex CLI (spends Codex usage)
npm run smoke:packaged -- <dir>     # an unpacked installer
npm run e2e:autopilot               # the real app and the REAL claude CLI on a scratch project (spends usage)
npm run e2e:autopilot -- --plan python|vite --node-env production
AGENT_SHIP_LIVE=1 npx vitest run   # opt-in tests against the real CLI (spends usage)
AGENT_SHIP_LIVE=1 npx vitest run src/main/control.live.test.ts   # the real CLI acts on a note and a refusal (~$0.01)
```

## Building the installers

Releases and updates: pushing a tag `v<version>` (it must match the version in `package.json`) builds every installer
and publishes them as a GitHub release of `Darwish98/Agent-ship`, with the update files installed copies read. The rail's version chip
opens **Updates**: this version and the newest release, one button to update (Windows and Linux update in place; on
macOS, where an app that is not code-signed cannot replace itself, it opens the release page), and a switch to update
by itself when Agent Ship starts. The app looks for a newer version once, a little after it starts. Installed apps can
only read the releases of a public repository.

```bash
npm run dist:win     # -> dist/*.exe   (must run on Windows)
npm run dist:mac     # -> dist/*.dmg   (must run on macOS)
npm run dist:linux   # -> dist/*.AppImage
```

Or push a `v*` tag to trigger `.github/workflows/build.yml`.

## Limitations

- Claude Code and Codex. Every agent step goes through one interface (`src/main/engine/adapter.ts`), and
  `src/main/engine/dispatch.ts` picks the company. Codex 0.172 has run for real (edits, carrying a session on, structured answers, a plan change
  through the app); OpenAI accepts only strict JSON schemas, so the adapter makes each step's schema strict and the
  answer loose again. The Live view shows a Codex step from Codex's own session log (what it was asked, said and
  thought, each command and change, the files it touched) and can stop it by stopping its run; pausing, notes and
  allowing or refusing an action need Claude Code's hooks, so they are for Claude Code steps only. Codex's Windows
  sandbox runs commands as another user, which git distrusts, so each Codex step gets a git config of its own that
  includes the person's and trusts the folder (the person's own git config is never changed). The usage gauge and its
  wait are Claude's.
- Only Windows has been exercised. Process-tree killing and the hook command on macOS and Linux are written, not run.
- Dependencies are installed for Node projects (npm, pnpm, yarn). Python, Go and Rust projects run their
  tests with whatever is installed on the machine; nothing creates a virtualenv or fetches crates for them.
- Session state comes from what `claude agents --json` documents; "waiting for input" has never been seen on real
  output, only on the documented values.
- The Usage gauge is a local estimate, and context-window sizes are assumed per model.
- Hook-install logic exists twice: `src/main/hooks.ts` for the running app and `scripts/install-hooks.js` for the
  `postinstall` path, because `npm install` runs before there is a build.
