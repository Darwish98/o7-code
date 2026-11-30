# Agent Ship — Plan

This is the working plan Autopilot (the Floor switch) builds from. It is a
distilled, actionable TODO list, not the project's full record — that lives
in [`STRATEGY.md`](STRATEGY.md) (where the product is going, what was learned, what
comes next and what not to do; **read this first**), [`VISION.md`](VISION.md) (the critique of
the board and Autopilot for teams, skills, the Live tab and the five-tab product),
[`PLATFORM_PLAN.md`](PLATFORM_PLAN.md)
(architecture, every phase's design decisions, the engineering evaluation) and
[`FLOOR_DESIGN.md`](FLOOR_DESIGN.md) (the board UI). Read those for
*why*; this file is *what's left*, in build order.

## Now (2026-11-30, see STRATEGY.md §4)

The goal is the best harness, not a product to sell (since 2026-11-24). Items in build order.

- [x] 30. **N1. Reproducible installs and CI that tests what ships.** `package-lock.json` is committed; both
  workflows install with `npm ci`; a Linux failure fails CI; macOS runs the tests too.
      Needs: none

- [ ] 31. **N2. Agent Ship on a Mac.** macOS tests green in CI, then the `continue-on-error` line for it removed
  from `.github/workflows/test.yml`; then one real run on a Mac (Try it, a plan task, stopping a run).
  *Done when:* CI is green on macOS with it blocking, and the README's Limitations no longer say macOS was
  never run.
      Needs: 30

- [ ] 32. **N3. Ready for three to five outside people.** A first-run check that Claude Code (or Codex) is
  installed and signed in, with the one action that fixes it; a way to send what went wrong (the app's log,
  with nothing from the person's code). Signing the Windows installer and notarising the Mac one need the
  author's decision (Apple's is $99 a year). *Done when:* a fresh machine with nothing installed is led to a
  first plan without help.
      Needs: 31

- [ ] 33. **N4. Carry on with the other company when one runs out.** When Claude's (or Codex's) window is used
  up and the other company is signed in, new plan tasks start on it instead of waiting (asked once per plan,
  not silently); a step that resumes a session still waits for its own company.
      Needs: none

- [ ] 34. **N5. What routing saved, remembered per project.** Each task's route, tries, outcome and cost kept per
  project across runs, so later plans start where this project needed to; the receipt says what the plan cost
  against the top model everywhere, and against its estimate.
      Needs: none

- [ ] 35. **N6. An advisor for Sonnet builders.** First check that Claude Code's `--advisor opus` works with a
  subscription sign-in; only then route well-specified builds to Sonnet with Opus as the advisor.
      Needs: none

## Then: from tool to product (2026-10-24; the business goals behind it were set aside on 2026-11-24)

The positioning is **proof, price and landing for every agent task**: a board
where each card is a receipt (what was asked, what it cost, what proved it,
where it landed). Items in build order; the first two are done.

- [x] 1. **T1. A board worth screenshotting.** Cards are titled by what was asked
  (not the playbook or `agentship/1a2b-build`), carry a wordless four-segment
  Build/Test/Merge/Land track, one status line, the cost, and at most one
  action; everything else is in the drawer, which opens on a receipt (cost,
  proof, change, time). A **New task** dialog (Verified / Best of 3 / Quick)
  hides playbooks from people who do not care about them. Filter box, and
  keyboard triage (`j`/`k`/arrows, `h`/`l` across lanes, `n` new task, `/`
  filter, `Esc`). A new palette with one colour per status, SVG icons, real dark
  mode. *Done when:* typecheck, unit tests and `npm run smoke` pass on the new UI.
      Needs: none

- [x] 2. **T2. Playbooks replace Blueprints as the front page.** Cards show the
  steps as a chain of icons, what the playbook guarantees (read from its shape:
  "Tests must pass", "3 in parallel", "Judge picks"...), its last run and cost,
  and **Run** as the main action; the node editor is behind Edit/Customize.
      Needs: 1

- [x] 3. **L1. The Live tab: inside the agent's mind, and the wheel** (VISION.md §4). Every
  agent at work (ad-hoc sessions and the engine's own steps) in one list; one up close as a
  live stream read from its transcript (`src/shared/mind.ts`): what it was asked, what it
  says, every tool call with its target and result, edits with +/− lines, thoughts where the
  transcript kept the words, its own todo list, the files it touched. Controls through the
  hook that already runs on every tool call (`src/main/control.ts`, `hooks/bridge.js`):
  **send a note** (delivered after its current step), **pause** (the next tool call is held;
  allow it and pause again, refuse it with a reason, or resume), **stop** (ends its turn,
  session kept). A held pause stops the agent after 9 minutes rather than releasing it.
  *Done when:* unit tests for the parser and the controller, the real bridge held and
  answered over HTTP, and an opt-in live test where the real CLI acts on a note and a refused
  call never runs (`AGENT_SHIP_LIVE=1 npx vitest run src/main/control.live.test.ts`, passed
  2026-10-24 on claude 2.1.310, under $0.01).
      Needs: 2

- [ ] 4. **T3. Every card has a price.** Ad-hoc sessions get an estimated dollar
  figure from their transcripts (input, output, cache-write and cache-read tokens
  per model, times a small pricing table kept in one file). *Done when:* a session
  card shows `~$1.20`, the drawer says it is an estimate and from which model
  prices, and the calculation is unit-tested against a transcript fixture.
      Needs: 3

- [ ] 5. **T4. Cost per landed change.** A weekly summary on the board: changes
  landed, share verified by a gate, total spend, and dollars per landed change,
  computed from the run store and landing runs. *Done when:* the numbers are
  derived by a pure, tested function and shown in the board header.
      Needs: 4

- [x] 6. **T5. A second agent: Codex CLI.** (Done November 2026, more than asked: Codex per job in
  Settings, Models; see CODEX.md.) An adapter behind `src/main/engine/adapter.ts`
  so a playbook step can name its runtime. *Done when:* an opt-in live test runs a
  one-agent flow on Codex, with cost recorded, and the board shows it like any run.
      Needs: 5

- [ ] 7. **T6. A dry-run estimate** in the run confirmation, from past runs of the
  same playbook (old backlog 5). *Done when:* the dialog shows "usually $X–$Y"
  once there are three or more finished runs, and nothing before that.
      Needs: 6

- [ ] 8. **T7. Notify for sessions too** (old backlog 10): an OS notification when an
  ad-hoc session enters Needs you while the window is unfocused.
      Needs: 7

- [x] 9. **T8. Reproducible installs** (old backlog 14): commit `package-lock.json`,
  `npm ci` in both workflows. (Done as item 30.)
      Needs: 8

- [ ] 10. **T9. Land through a pull request.** The Land dialog's default becomes "open a PR"
  (`gh pr create`, the receipt in its body: cost, proof, the gate's output); moving the base
  locally stays as the solo option. *Done when:* a real-git test lands a branch as a PR
  against a stubbed `gh`, and the card shows the PR link and its state. (VISION.md §1, item 2:
  without this a team repo will not accept the tool.)
      Needs: 9

- [ ] 11. **T10. Skills per playbook step.** A step can list skills; the engine stops passing
  `--disable-slash-commands` for it and ships the named skills, vendored and pinned, into the
  step's working copy. *Done when:* a step with a skill runs with it (fake-CLI test of the
  args and files) and the run confirmation names the skills it loads.
      Needs: 10

- [ ] 12. **T11. Autopilot v8** (VISION.md §2): a separate Reviewer step per item that reads the
  diff against the plan item before it lands; the builder gets test-driven-development and
  verification-before-completion (T10); a stuck run parks in Needs you with its question
  instead of stopping. *Done when:* the Autopilot live test passes with the reviewer, and its
  timeline is compared with v7's for cost and time in `PLATFORM_PLAN.md`.
      Needs: 11

- [ ] 13. **T12. Steering, mirrored:** an OS notification when a paused agent is waiting on you,
  and a Live badge per project on the board rail.
      Needs: 12

Needs a person, not this loop: running the smoke tests on macOS (release
blocker for a paid plan); ten design-partner teams (STRATEGY §7 step 4); the
cloud control plane (needs decisions on hosting, auth and billing first).

**Already built and working, for context (do not redo):** the blueprint
editor and engine (Phases 0–2); resume-after-restart and the orphan-worktree
sweep; Merge and Land nodes; parallel fan-out/join with `all` / `first` /
`quorum` / `best` (judge) strategies; gates that parse common test/lint
runner output; the agent-checked gate loop primitive and the shipped
Autopilot pattern itself; Land all; the Usage gauge; the Floor's Autopilot
switch and this plan-setup flow. Full detail and honest caveats for every one
of these are in `PLATFORM_PLAN.md` §7 and §13.

## Plan map (2026-11-01, see ADR-001-plan-map.md and TOKENS.md)

- [x] 14. **P1. The whole plan up front.** A map of every task, editable, and nothing runs until approved. Live status per task once it runs.
      Needs: 13

- [x] 15. **P2. Dependencies.** `Needs:` lines in the plan, worked out by one cheap call when missing. Parallel where independent, loops refused, failures block only their dependents.
      Needs: 14

- [x] 16. **P3. Board tasks up front.** A Planned lane; edits never duplicate a task.
      Needs: 15

- [x] 17. **P4. GitHub.** PR, merged-result proof, checks, merge of the tested commit only, respecting branch protection.
      Needs: 16

- [x] 18. **P5. Any folder.** Automatic git init, never inside an existing repository.
      Needs: 17

- [x] 19. **P6. Interview.** A Plan button, automatic on empty projects, and options you can choose by looking.
      Needs: 18

- [x] 20. **P7. The merged-PR journey on a real GitHub repository.** `npm run e2e:plan -- --journey pr` creates a private repository from the map and ends in merged PRs. *Real branch protection is still untested.*
      Needs: 19

- [x] 21. **P8. Group small chained tasks into one session.** Up to three tasks that each need only the one before are built, checked and landed together: 44% cheaper and 47% fewer tokens per landed task on a three-task chain, with the same result (see TOKENS.md).
      Needs: 20

- [x] 22. **P9. Squash-only repositories and other default branches.** Local commits replay onto GitHub's, and a conflict is undone rather than guessed at. Checked on a real squash-only repository whose default is `trunk`.
      Needs: 21

- [x] 23. **P10. Branch protection on real GitHub.** With a required review, a plan stops at "Needs you", nothing merges, and it picks up by itself once allowed. A pull request tested before another merged is tested again first. It never merges if it cannot tell where the base is. `npm run e2e:plan -- --journey protect`.
      Needs: 22

## Quality (2026-11-03, see QUALITY.md and ADR-002-quality-loop.md)

- [x] 24. **Q1. Model router.** Every agent's model and effort from its role, the task's kind and size, retries, budget and what the project learned, with fallbacks and a reason the person can see.
      Needs: 23

- [x] 25. **Q2. Eyes.** Builders and reviewers of anything people see get a browser; reviewers may run the app and the tests.
      Needs: 24

- [x] 26. **Q3. Direction and plan rules.** The interview opens with three concepts, writes DIRECTION.md, and closes with an Opus planner pass: a first usable version built alone, then features, polish as its own items.
      Needs: 25

- [x] 27. **Q4. Taste.** design-taste, make-it-feel-good and free-assets skills; builders read OVERVIEW and DIRECTION and get web search and free assets.
      Needs: 26

- [x] 28. **Q5. Trying the result out.** After everything lands, an Opus judge uses the product, scores works, looks and feels, and adds polish tasks, up to the rounds the chosen quality allows.
      Needs: 27

- [x] 29. **Q6. Prove it.** `scripts/eval-quality.mjs`: the same idea through one Claude session and through the pipeline, judged blind. The pipeline should win, or the app should default to one session. (Run in November 2026: about equal quality at 1.5 to 3 times the usage; the scripts were removed. Answered by building short chains of tasks in one session; see STRATEGY.md §3.)
      Needs: 28

## Items

### The planning standard and the interview (do these first)

Every project keeps its planning in one folder: `planning/PLAN.md` (this
file: the actionable list), `planning/OVERVIEW.md` (the why),
`planning/DESIGN.md` (the mechanism), `planning/spikes/`. Item A is done.

A. ~~**One planning folder.**~~ Done: `PLAN.md` moved under `planning/`
   (`PLAN_FILE`, `src/shared/patterns.ts`); a root `PLAN.md` from before is
   still found (`findPlan`, `src/main/plan.ts`) but never written.

B. ~~**A shared plan template.**~~ Done: `src/shared/planTemplate.ts` holds
   the three documents (OVERVIEW, DESIGN, PLAN), their sections with a hint and
   a required flag, and the plan-item format (title, why, **Done when**). The
   "Write a plan" prompt is built from it, "Paste a plan" has a "Start from the
   template" button, and Autopilot's builder and plan-check read each item's
   "Done when" line. Section ids are what the interview will track per turn.

C. ~~**Interview engine.**~~ Done: `src/main/interview.ts` (`InterviewManager`:
   one resumed Claude session per interview, read-only, `sonnet`, $0.30 a turn
   and $1.50 an interview, 14 questions at most) over `src/shared/interview.ts`
   (turn schema, validation, merge, readiness, `compilePackage`). Every turn
   returns `{ message, options, sections, assumptions }`; a malformed turn is
   rejected and the answer can be re-sent; "buildable" is computed from the
   sections, never taken from the agent; a section the person edits is theirs;
   "enough" runs one closing fill-in turn and leftover gaps are reported in the
   preview, not invented. IPC: `interview:start/answer/finish/edit/cancel/
   preview/write` (preload `interview*`); write refuses to overwrite existing
   files. 17 tests with the fake adapter. **Not yet run against the real CLI**
   (item E): in particular `--json-schema` together with `--resume`. The
   interview session also shows on the Floor as an ordinary session in that
   project, which may need hiding.

D. ~~**Interview UI.**~~ Done: `InterviewPane.tsx`, the first (default) tab of
   Set up a plan. Chat on the left with the interviewer's option buttons
   (recommended one marked) and Ctrl+Enter to send; on the right the "plan so
   far": each section with its status, the person's own edit (which the agent
   may not overwrite), the assumptions, a readiness meter and spend against
   the cap. "Enough, fill in the rest", then a preview of every file with any
   unsettled sections flagged, and only then "Write these files" (asks before
   replacing existing ones) and the hand-off to the Autopilot confirmation.
   The pane stays mounted when switching tabs and cancels the session if the
   dialog closes. The dev mock plays a scripted interview so it can be seen in
   a browser (`vite src/renderer`); checked there end to end. **Not covered:**
   no renderer tests (as for every Floor component), and not yet seen in
   Electron against the real CLI.

E. ~~**Check against the real CLI**~~ Done (2026-10-05, `AGENT_SHIP_LIVE=1 npx
   vitest run src/main/interview.live.test.ts`): a real interview on a scratch
   repo, Sonnet. Turn 1 asked a sharp question after reading the repo ($0.027);
   turn 2 **resumed the same session with `--json-schema`** and returned valid
   structured state ($0.07 cumulative); "enough" filled everything ($0.153 in
   total, 60s, 3 turns); the written package had no warnings and a PLAN of five
   items, each with Why and a checkable Done when. One earlier attempt failed
   on its first turn with the useless error text "success" (a CLI result with
   `is_error` set; cause not reproduced, not seen again in three more real
   calls): the adapter now reports the result text instead. **Not tested:** a
   long interview (more than 3 turns), the Electron dialog against the real
   CLI, and whether the interview session should be hidden on the Floor.

### Autopilot, rethought (2026-10-06, from a real run on a new Three.js project)

The first real Autopilot run on a fresh project showed the loop was verifying
nothing: the tests gate passed on "No test files found" (the Builder had added
`--passWithNoTests` to its own `package.json`), no dependency was ever installed
(`package.json` listed none, the project had no `node_modules`), the "tests" ran
with Agent Ship's own vitest because `npm run dev` puts its `node_modules/.bin` on
PATH, `main` received four unverified merges, and the failure only surfaced at a
later, different stage (Land) whose repair agent cannot install packages.

F. ~~**A dependency stage.**~~ Done: `src/main/engine/deps.ts`. Each scratch copy gets
   what ITS OWN `package.json` declares: nothing if `node_modules` already covers
   it, else the project's own `node_modules` if that does, else one `npm ci` /
   `npm install` per distinct manifest + lockfile into `<userData>/deps/<key>`,
   linked in. Runs before every command gate and before a builder step. A failed
   install fails the gate with npm's output. Workspaces and projects without
   dependencies are left alone.

G. ~~**A clean environment.**~~ Done: `src/main/engine/env.ts`. Commands and agents
   no longer inherit other packages' `node_modules/.bin` on PATH or the `npm_*`
   variables describing Agent Ship's own package; the project's own `.bin` comes first.

H. ~~**Gates that can't pass on nothing.**~~ Done: a command gate with
   `requireTests` fails when the runner exits 0 having run no tests (`ranNoTests`),
   with a message to write one and never to loosen the script. Set on both Autopilot
   test gates; Land's own gate stays off, since a project may deliberately have none.

I. ~~**One verification path.**~~ Done: Autopilot is now build -> test (builder gets
   fast feedback in its session) -> merge -> **test the merged result**, repaired in
   the scratch copy on failure (same as Land) -> land -> plan-check. `main` moves only
   after the merged result has passed.

J. ~~**Say what a failure is.**~~ Done: "Cannot find package X" is reported as
   *imported but not declared in package.json* (add it; the engine installs from it)
   or *declared but not installed* (the install is the problem), in the gate output
   and the repair prompt.

K. ~~**A failed Autopilot run's branch shouldn't look landable.**~~ Done: a run that
   stopped because a build/repair step failed (could not commit, ran out of money)
   now leaves a branch marked **failed** by that step, not "unverified", on its card
   and when it stands alone in Ready to land; the button reads "Land anyway…" and the
   drawer says the run never passed and that Land cannot fix a problem in the
   branch's own setup. Cancelled and interrupted runs still say nothing about the work.

L. ~~**Stop repairing what repair cannot fix.**~~ Done: a repair (the builder resumed
   after a failed check, or the agent repairing a merged result) that leaves the tree
   unchanged **twice in a row** ends the run with what the agent said, instead of
   spending the remaining attempts; once is allowed, because the brief tells it to
   change nothing for an environmental failure and the re-test then passes. A repair
   that changes something, or a gate passing, resets the count. (Land's own old
   "three tests, two idle repairs" behaviour is now two tests.)

N. ~~**A cheaper, saner loop (2026-10-07, from a 60-step run that never finished).**~~ Done.
   The first full Autopilot run worked mechanically but was slow and expensive: an agent
   call asked "is the plan done?" after every item; one resumed builder session grew with
   every item (each step cost more than the last, $0.09 -> $0.58); the tests ran twice on
   the identical tree each pass; the Test stage showed red whenever the plan wasn't done;
   and it stopped at pass 9 with the plan unfinished. Now: (1) **progress is counted from
   the plan's `- [ ]` / `- [x]` boxes** by a new `plan` gate kind (free, instant), with the
   agent asked once, at the end, as an independent audit; the builder ticks its own item;
   plans with no boxes fall back to asking the agent each pass. (2) **A fresh builder
   session per item**: only a failed test resumes (a repair); "go round again" starts clean
   and is told what is left. (3) **An identical tree is not re-tested** (same command, same
   tree, already passed this run: skipped, and the gate says so). (4) Loop-control gates no
   longer count as tests on the Floor. (5) The pass cap is 25 items (schema allows 100) and
   stopping at it says what is left. The plan template now writes items as tick-boxes.
   Older plans without boxes keep working through the fallback.

O. ~~**Evaluate Autopilot on real projects (2026-10-07).**~~ Done, with fixes. Opt-in
   `AGENT_SHIP_LIVE=1 npx vitest run src/main/engine/autopilot.live.test.ts` runs the real
   flow with the real CLI on two scratch projects (a tick-box plan with no dependencies;
   an older numbered plan with a real typescript + vitest install) and prints a timeline.
   Run 1: 3 items in 84s for $0.20, no wasted step. Run 2 **failed**: the builder would not
   tick item 3 ("I couldn't run npm test", it had no Bash), so the loop went round 4 more
   times changing nothing (the tree-skip showed it: "same tree" every time) and ran out of
   passes: 224s, $0.43, plan unfinished. Fixed: (1) the builder may run `npm test`; (2) it is
   told to tick an item when it is *built and tested*, not "verified"; (3) it converts a plan
   without boxes on its first pass; (4) **a builder pass that changes nothing twice in a row
   ends the run** with what it said, and landing something new resets the count. Re-run of
   the same scenario: passed, 3 items, 112s, $0.215. Real npm installs, the dependency
   cache, fresh sessions, the tree-skip and the plan gate all behaved as designed.
   Still not exercised live: a failing test being repaired by the builder, a merge conflict,
   a plan of 10+ items, and the cost of a long run.

P. ~~**Autopilot works outside this repo (2026-10-07), checked by driving the real app.**~~ Done.
   The shipped flow no longer hard-codes `main` and `npm test`: the base branch and test
   command are inputs, filled from the project (`runs:defaults`) and editable in the
   confirmation; pnpm/yarn lockfiles pick their own installer; the "ran no tests" check
   knows python unittest and go. The confirmation now lists the merge and the land (and
   no longer says "Merges nothing" for a flow that lands), says a repair works in the merge
   scratch copy, takes a **spending limit the person sets** (default $10, a hard stop that
   a resumed run keeps) instead of leaving a $500+ worst case as the only number, and warns
   when the test program is not installed. The rail no longer counts Agent Ship's own
   `.agentship/` folder as changed work. Dead code removed (`planExists`, `SPIKES_DIR`).
   Verified with `npm run e2e:autopilot` (`-- --plan python`, `-- --warning-only`): the real
   Electron app, the real CLI, a Node project on `main` and a Python project on `master`,
   from the Autopilot switch to the landed result.

Q. ~~**Autopilot works in long sessions, not tiny steps (2026-10-08, from a new-project run).**~~ Done.
   A new project failed in a loop: the builder was denied every `npm` command (it could not install or
   look up a version, so it guessed ranges and pinned old versions blindly), and the engine's install
   "finished without providing every package" because **NODE_ENV=production**, which a built Agent
   Ship passes on, makes npm exit 0 having skipped every devDependency (reproduced). Fixed: the
   engine no longer passes NODE_ENV on, installs with `--include=dev` (`--prod=false` / `--production=false`
   for pnpm / yarn), and a short install names the packages that are missing. The builder now
   has the project's own toolchain (`npm`/`npx`/`pnpm`/`yarn`/`node`/`python`/`pip`/`pytest`/`cargo`/`go`/`make`
   and the test command), up to 60 minutes and $5 a session, and is told to work through a
   stretch of the plan in one session, run and fix things itself, and look versions up instead of guessing.
   The separate repair agent is gone (a failing merged result goes back to the builder), the node-visit
   cap went 60 -> 300, and the pass cap is 12 sessions. Real app, new Vite + three + vitest project,
   NODE_ENV=production: one builder session ($0.32, 104s) did all four items; the result builds and its
   tests pass when run independently. **Trade-off to know:** the builder can now run `npm install`, `node`, etc.
   in its own branch's directory without asking; containment is the worktree, as before, not the permission mode.

M. **Check it on the real project.** Re-run Autopilot on the Three.js example
   (its `main` already holds merges made while the gate verified nothing) and
   record what it costs and where it still goes wrong. Package managers other than
   npm (pnpm, yarn) fall back to the old behaviour for now.

### Backlog (engine depth; re-ranked 2026-10-24)

Verdicts from STRATEGY.md §6: items 1, 2, 3, 6 and 7 are **deferred** (power-user
depth nobody buys for); 8 is **cut** (it helps people leave); 4 comes back later as
the Business plan's CI runner; 9 is kept as a distribution channel (a Claude Code
plugin or MCP server that sends work to the board); 5, 10 and 14 moved up as T6, T7
and T8; 11 and 12 are done (T1); 13 moved up as T3.

1. **A multi-branch Merge.** Today's Merge node lands one branch at a time.
   When a `join: all` fan-out keeps several passing branches (`src/shared/blueprint.ts`'s
   `parallelSection`, `src/main/engine/runner.ts`'s `section()`), there is no
   node that merges more than one of them into a base in sequence. Add that -
   most naturally as a Merge variant (or a new node kind) that takes a list of
   branches, merges each in turn into the same scratch copy, and only advances
   the base once all of them are in and the combined result passes its tests.
   Decide and document what happens when merging branch 2 conflicts with
   branch 1's already-merged changes (a conflict resolver agent, same as the
   existing single-branch Merge, is the obvious default).

2. **Parallel branches that are not copies of one chain (a real DAG).**
   Fan-out/Join today only runs N copies of the *same* chain
   (`parallelSection` requires exactly one chain between the Fan-out and its
   Join). Add a way to run genuinely different node chains in parallel from
   one point in a flow - at minimum, a Fan-out whose branches are explicitly
   different sub-graphs rather than one chain repeated. Reuse as much of the
   existing per-walker `Ctx` machinery in `runner.ts` as possible rather than
   building a second execution model.

3. **Per-copy diversity in a Fan-out.** A tournament's copies currently only
   differ by the `{{copy}}` / `{{copies}}` template variables. Add a way to
   vary a copy's model, prompt, or tool list per index (e.g. an optional
   per-copy override list on the Fan-out's config), so a real "best-of-N
   across different models" tournament is possible without hand-editing the
   blueprint JSON after the fact.

4. **Triggers.** None exist yet - every flow starts by hand from the Floor or
   the editor. Add a local, loopback-only trigger listener: schedule (cron-like),
   a git event (push/branch created), a file-change watcher, and a webhook.
   Each should be a new node kind (or a Trigger config variant) that starts a
   run the same way the manual "Run" button does today.

5. **A dry-run cost/time estimator.** Use the run history already on disk
   (`src/main/engine/store.ts`'s `RunStore`, one JSONL file per run) to show,
   before a run starts, a rough cost/time estimate from past runs of the same
   blueprint - starts vague with little history, improves as more runs
   accumulate. Surface it in the run confirmation dialog next to the existing
   worst-case ceiling.

6. **More shipped patterns.** `src/shared/patterns.ts` has Supervisor,
   Pipeline, Best-of-N Tournament, Autopilot. Add Debate (two agents argue
   opposite positions, a judge decides), Red-team/Blue-team, Map-reduce over
   a list of files, and a Bug-triage swarm - each a real, runnable, tested
   blueprint like the existing ones, not just a description.

7. **Replay of a finished run.** A run's full event log is already durable
   (JSONL, replayed on resume). Add a scrubber in the run drawer that steps
   through a finished run's events after the fact, and "fork from step" -
   start a new run that begins from a chosen step's state rather than from
   scratch. This can likely reuse `src/main/engine/resume.ts`'s `planResume`
   with a chosen prefix of events instead of the full stored log.

8. **Export a blueprint to a Claude Code dynamic-workflow script**, and
   import a simple one back. Lets a blueprint remain useful even where Agent
   Ship itself isn't installed, and is the hedge noted in
   `PLATFORM_PLAN.md` §9 against Claude Code absorbing this feature.

9. **An MCP server** exposing "run flow / list runs / approve a gate" to
   other agents or Claude Desktop, so a flow can be started or a human gate
   approved from outside Agent Ship's own UI.

10. **OS notification for ad-hoc sessions.** Runs already raise a
    notification when they need approval or fail while the window is
    unfocused (`src/main/index.ts`'s `notifyIfNeeded`). Ad-hoc sessions
    (started outside any flow) do not. Extend the same mechanism to a session
    entering "Needs you" on the Floor.

11. ~~**Keyboard triage on the Floor.**~~ Done in T1 (j/k/arrows, h/l across
    lanes; selecting a card opens its drawer, Esc closes it).

12. ~~**Search across projects.**~~ Done in T1: the board's filter box matches
    title, branch, task, project and the reason a card needs you.

13. **Per-session cost for ad-hoc work.** Engine runs already show exact
    dollars; a session started by hand only shows token counts from its
    transcript. Approximate a dollar figure the same way, even if it can only
    ever be approximate (no per-model pricing table exists yet - decide
    whether to add one, and keep it easy to update as prices change).

14. **Commit `package-lock.json` and use `npm ci` in CI.** It is currently
    git-ignored (`.gitignore`), so installs are not reproducible between
    machines or between a contributor's machine and CI
    (`.github/workflows/test.yml`, `.github/workflows/build.yml`). Commit it,
    switch both workflows' `npm install` to `npm ci`, and confirm a clean
    install still passes the full test suite.

## Not part of this build loop

These need a person, not a build/test/land cycle, so Autopilot should leave
them alone even if it notices them:

- Running the app on real work repeatedly to see what actually breaks
  (`PLATFORM_PLAN.md` §11.1) - needs a human picking real tasks and
  judging the results, not something to automate here.
- The competitor teardown (§11.2): Claude Code's own agent view/workflows,
  Cline Kanban, Superset, Conductor. A desk review is in STRATEGY.md §1;
  installing and using them is still not done.
- ~~§10's open product decisions~~ answered in STRATEGY.md §9.
