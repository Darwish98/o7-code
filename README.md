# o7 Code

### Your taste, built exactly.

Describe your idea once, then pick what you like. o7 Code turns your picks into a written plan you can see and
change, and AI agents build your choices, not their guesses.

It is a desktop app that runs on top of the coding agents you already use (Claude Code, and OpenAI's Codex), signed
in with your own account. o7 Code holds no API key or token of its own, has no analytics, and asks before it spends.

> Called Agent Ship until 30 December 2026. Its data folder, and the branches, playbooks and landings it made under that
> name, go on working (`src/shared/ownNames.ts`, `src/main/dataDir.ts`).
>
> Status: it works end to end on Windows. macOS and Linux have never been run (see Limitations).
> Where the product is going and why: [`planning/STRATEGY.md`](planning/STRATEGY.md).

## Don't prompt. Pick.

With a coding agent you usually write prompts and hope it guesses the rest right. o7 Code works the other way round:

1. **Describe it.** A few sentences about what you want to build, in your own words.
2. **Pick a concept.** You get three genuinely different takes on your idea, each with a name, the moments people
   would remember, and a preview of its colours or flow. Pick one, mix them, or say what you want instead.
3. **Pick the details.** One question at a time, the one that matters most next: the look, the screen layout, how it
   flows, who it is for, what to leave out. Where a choice is something you can see, each option shows a small
   picture, so you pick by looking. Had enough? **Enough, fill in the rest** and the planner completes the gaps.
4. **See the plan.** A line to follow, like a metro map: every task, what it waits for, which of your goals it
   finishes, and the likely cost. Where the line parts, agents build different parts of the app side by side.
   Scroll to zoom and drag to move. Change anything, choose how much you hand over (**Hands-off**, **Guided** or
   **Hands-on**), and set the quality and the most it may spend. The branch, the test command and how many agents
   work at once are worked out for you. Nothing runs until you approve.
5. **Watch each goal get built and checked.** Agents build each task in its own branch, tests and a reviewer check
   it, and only tested work lands. Then an agent uses the running app and checks each goal in your own words.
   Anything that needs a person comes to you. **Stop** pauses every task where it is; **Continue** picks up the
   same run.
6. **Launch it.** See what a stranger would trip over (no link, a starter title, a key left in the code), have agents
   fix it, and have one design a demo video of your real app (1080p MP4) and a picture to share, both of which you
   change in words. A first post comes from your own plan. o7 Code posts nothing: it opens a draft.

Every pick is a decision the AI does not have to guess. Your choices are written word for word into the plan
(`planning/OVERVIEW.md`, `DIRECTION.md`, `DESIGN.md`, `PLAN.md`), and the builders read it before they touch
anything.

## Nothing guessed in silence

When the AI does have to assume something, it says so, and you can change it.

- **Settle every guess.** When the interview is done, each assumption is marked as a guess. Keep it, pick another
  of its options, or say what you want instead; changes are applied to the plan together, in one short turn. A
  counter shows how many guesses are left, down to none if you want. What you settled is ticked in the plan, and
  the AI cannot change it back.
- **Decisions you can flip.** An assumption with a real alternative ("Currency: € | $ | £", "Data: this browser |
  synced") becomes a switch on the plan. Try another option and the plan shows which tasks it would touch, before
  anything is written. Keep it, and a planner rewrites the tasks not built yet; if built work rested on it, one task
  is added to change it.
- **Builders report their guesses.** When a builder has to decide something the plan does not say, it says what
  it built and the real alternatives ("Lists are: private | shared with a link"). Each one waits under **To settle**
  on the Board, never blocking the build. **Keep** writes it into the plan as yours; **Change** adds one small
  task to change it.
- **Answered from your picks, with the quote.** In Hands-off, an agent answers a builder's guess only when
  something you already picked decides it, and it quotes that pick (in the plan and in the commit). Taste, and
  anything your picks do not decide, stays with you.
- **Every task says why it exists.** Which of your goals it delivers, and which decisions it rests on.
- **Point at the built app.** Open it inside o7 Code, pick any part of the page, and see the task that built it,
  the words it was asked for in, and the decisions it rests on. **Change this** sends that part, with a picture, to a
  builder.
- **Your edits are final.** A section of the plan you wrote yourself is never overwritten by the AI.

## Every goal, checked in your words

Your goals are the must-haves in `OVERVIEW.md` and the signature moments in `DIRECTION.md`. When a goal's tasks
have landed, an agent opens the running app and tries that goal exactly as you wrote it, then says what it saw:
"I typed 'call mum #home' and pressed Enter; the line appeared and the writing line stayed focused." It says
**pass**, **fail**, or that it could not try it. A goal must also hold wherever your plan says the whole app must work
(a phone width, keyboard alone). Signature moments are taste, so they are always yours to judge.

- **Check my goals** checks every goal of a finished plan in one look, after you say yes to its cost (at most $3;
  a small to-do app took $0.43). Nothing is changed.
- **An old check says so.** When a task for a goal lands after it was checked, the goal shows **Needs a new
  check** instead of a pass that no longer holds.
- **How much you hand over**, per project:

| Mode | What happens |
| --- | --- |
| **Hands-off** (default) | Guesses your picks decide are answered, with the quote. Each goal is checked as it lands; a failed check gets a fix, then a new check, up to 3 fixes. You judge taste. |
| **Guided** | Guesses wait for you, and fixes are suggested for you to pick. |
| **Hands-on** | As Guided, and each finished, reviewed task waits for you to press **Land it**. |

The estimate before you approve includes checking and fixing each goal, and so does the proposed limit.

## The Board: your goals, and only what needs you

Every project on one screen. **By goal** (the default) gives each goal a row, with its tasks moving across
Planned, Building, Ready to land and Landed, and a last column saying whether it is **proven**. The first usable
version shows as **Foundation**, and goals only it builds fold under it. Drag goals to reorder what gets built,
drop one you no longer want (built work stays), or add something you want. Above the rows: **Needs you** (what
blocks work) and **To settle** (guesses, taste to judge, failed checks, none of them blocking). `j` / `k` move
between goals.

**By stage** sorts every card by what you should do next, not by status:

| Lane | What is in it |
| --- | --- |
| **Needs you** | Waiting on a person, or failed and saying why |
| **Running** | Agents at work |
| **Ready to land** | Finished work on a branch |
| **Done** | Landed |

Each card is a receipt: what was asked, a Build / Test / Merge / Land track, whether a check verified the work, what
it cost, and at most one next action. **New task** (`N`) is the one place work starts: into the plan, a verified
pipeline, best of 3, a quick session, or one of your playbooks. `/` filters, `j` / `k` move between cards.
(In the code and older docs the Board is called the Floor.)

## Everything else

- **Agents.** Every agent at work, and one up close: what it was asked, what it says, each tool call, its own todo list
  and the files it touched. **Send it a note**, **pause** it before its next action and allow or refuse it, or
  **stop** it. Works for sessions you started yourself in Claude Code too.
- **Land.** A branch is merged in a scratch copy and the merged result is tested (an agent repairs a failure) before
  your base branch moves. Or open a pull request for it, and merge it on GitHub yourself.
  o7 Code never force-pushes.
- **Quality and cost.** Fast, Balanced or Best: a router picks each step's model and effort. The cost is estimated
  before you approve, and every run has a spending limit.
- **Usage.** What is left of your Claude plan's 5-hour and weekly windows, and Codex's own limits. When a window runs
  out, work waits for the reset and carries on by itself.
- **Models.** Choose which AI company does each job (builds, reviews, planning). **Second opinion** has a different
  company review each build than the one that built it.
- **Playbooks.** Repeatable orchestrations (agents, checks, fan-out, merge, land) saved as plain JSON in
  `<repo>/.o7/flows/`, so a team shares them, with a node editor that lights up while one runs.
- **Any folder.** One with no git becomes a repository with a first commit and a `.gitignore` that keeps secrets out.
  A folder already in a repository is never touched.

## You stay in charge

- Asks before it spends: every run shows what will execute, which branch it will move, and its limit, first.
- Nothing lands on your base branch until the merged result has passed its tests.
- Never uses `bypassPermissions`: a command an agent is not allowed to run is refused, never quietly allowed.
- No analytics, no crash reports, no account. See [Privacy](#privacy).

<details>
<summary><b>Models and routing in detail</b></summary>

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

</details>

Why it is built this way: [`planning/decisions/ADR-001-plan-map.md`](planning/decisions/ADR-001-plan-map.md). What it costs: [`planning/notes/TOKENS.md`](planning/notes/TOKENS.md).

## Under the hood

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
  what a builder reports (`echo "CREW: ..."`). An orchestrator agent ([agents/orchestrator.md](agents/orchestrator.md))
  then decides who must hear it and says so to them alone, between their tool calls. It reads a few seconds' worth of
  news in one short call, with no tools, and is not asked when there is nothing to decide. If it cannot answer, the
  same news goes out by fixed rules. It cannot give out tasks: the plan's order does that.
- **The window.** o7 Code draws its own title bar; Windows draws only its three buttons, in the app's colours
  (`src/main/window.ts`).

- **Steering.** The hook is also how the Agents screen steers: the app's answer to an event is printed back to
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

Where things are:

| Folder | What is in it |
| --- | --- |
| `agents/` | Every agent o7 Code runs, one file each, and `toolkit/`, what builders carry into their session, and `film-kit/`, what the filmmaker animates with. See `agents/README.md`. |
| `src/main/` | The Electron main process, by what the person is doing: `plan/` (interview, plan runs, landing), `preview/` (the app and X-ray), `live/` (watching sessions, the hook server), `accounts/` (sign-in and usage per company), `film/` (the demo video and the picture to share: their agents, the camera, the encoder), `projects/`. `engine/` runs the CLIs. `ipc/` answers the window, one file per area. `index.ts` starts the app and holds its live objects (`appContext.ts` is what the rest may reach of them). |
| `src/renderer/src/` | The window (React), one folder per screen, each with its own stylesheet: `board/`, `plan/` (the plan and the interview), `preview/` (App), `launch/` (showing it to people), `live/` (Agents), `rail/` (the bar beside every screen), `runs/`, `blueprint/` (Playbooks), `settings/`, `voice/`. `components/` and `lib/` are shared; `base.css` (colours, type, corners) and `shell.css` style every screen; `feel.css`, loaded last, is how things move and answer a click. |
| `src/shared/` | Plain logic both sides use, with no Electron in it, so it is tested on its own. Grouped like `src/main/`: `plan/`, `preview/`, `live/`, `models/` (routing and providers), `flows/` (playbooks and runs), `film/`. `crew.ts` reads `agents/`. |
| `src/preload/` | The bridge between the two (`window.agentShip`), and `film.ts`, the hidden window that encodes a demo video. |
| `src/bridge/` | The small program Claude Code's hooks run, so the app sees every session (the Agents screen, and your notes to it). |
| `config/` | Models, prices, routing and limits, as data. |
| `scripts/` | Installing the hook for the Agents screen (`npm install` does it), and in `checks/` the smoke and end-to-end tests below. |
| `planning/` | o7 Code's own plan and strategy, in the layout it gives every project; `decisions/` (ADRs) and `notes/`. |
| `build/` | What the installer needs: icons, and the uninstall step that takes the hook back out. |

`out/` (the built app) and `dist/` (installers) are made by `npm run build` and `npm run dist:*`, and are not in git.

Opening `http://localhost:5173` in a plain browser during `npm run dev` loads the renderer with sample data
(`src/renderer/src/lib/devMock.ts`) and a scripted interview, with no engine behind it.

Tests that drive the real thing (build first with `npm run build`):

```bash
npm run smoke                       # the real Electron app, a fake CLI: Floor, a run, Land, Commit & land
npm run smoke:parallel              # tournament, resume after closing, resume after a hard kill
npm run smoke:models                # Settings, Models: a job given to Codex reaches Codex (fake claude and codex)
npm run e2e:codex                   # a whole plan task built, reviewed and landed by the REAL Codex CLI (spends Codex usage)
npm run smoke:voice                 # talking instead of typing: a pretend microphone, the real speech model (downloads 35 MB)
npm run smoke:packaged -- <dir>     # an unpacked installer
npm run smoke:tryit                 # Try it: the app starts behind the proxy, X-ray picks a part (fake CLI)
npm run smoke:film                  # Launch: a demo video is written, repaired, filmed, played and changed, and the picture to share (fake CLI)
npm run e2e:plan -- --journey sample   # the real app and the REAL claude CLI build a plan on a scratch project (spends usage)
npm run probe:tokens                # what each headless step costs before it works (spends a little usage)
AGENT_SHIP_LIVE=1 npx vitest run   # opt-in tests against the real CLI (spends usage)
AGENT_SHIP_LIVE=1 npx vitest run src/main/control.live.test.ts   # the real CLI acts on a note and a refusal (~$0.01)
```

## Building the installers

Releases and updates: pushing a tag `v<version>` (it must match the version in `package.json`) builds every installer
and publishes them as a GitHub release of `Darwish98/Agent-ship`, with the update files installed copies read. The rail's version chip
opens **Updates**: this version and the newest release, one button to update (Windows and Linux update in place; on
macOS, where an app that is not code-signed cannot replace itself, it opens the release page), and a switch to update
by itself when o7 Code starts. The app looks for a newer version once, a little after it starts. Installed apps can
only read the releases of a public repository.

```bash
npm run dist:win     # -> dist/*.exe   (must run on Windows)
npm run dist:mac     # -> dist/*.dmg   (must run on macOS)
npm run dist:linux   # -> dist/*.AppImage
```

Or push a `v*` tag to trigger `.github/workflows/build.yml`.

## Limitations

- **Desktop apps in App.** An Electron project runs for real and its window is shown inside App. Tried on Windows only.
  Its own message boxes and right-click menus open as normal windows over o7 Code, and a date or colour picker
  that opens outside the page is not shown.
- **Desktop apps in "Try it out".** The tester's browser tools are connected to the real app, started with an empty
  data folder and off the screen. Its menus, messages and file questions are tabs the tester can answer; links and
  notifications are written to the console instead of opening. When the tester closes the app it opens again with the
  same data (ten times at most), so it can check what is saved. A question the app stands still for (Electron's
  `...Sync` dialogs) is answered "Cancel". While it runs, other programs on this computer could reach the app too.
- Claude Code and Codex. Every agent step goes through one interface (`src/main/engine/adapter.ts`), and
  `src/main/engine/dispatch.ts` picks the company. Codex 0.172 has run for real (edits, carrying a session on, structured answers, a plan change
  through the app); OpenAI accepts only strict JSON schemas, so the adapter makes each step's schema strict and the
  answer loose again. The Agents screen shows a Codex step from Codex's own session log (what it was asked, said and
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
- Hook-install logic exists twice: `src/main/live/hooks.ts` for the running app and `scripts/install-hooks.js` for the
  `postinstall` path, because `npm install` runs before there is a build.
