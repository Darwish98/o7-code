# Agent Ship — strategy (2026-12-08)

Where the product is going and why. [`PLAN.md`](PLAN.md) is what is left to build; this is what it serves.
It replaces the business plan of 2026-10-24 (a paid team cloud, seat pricing, design partners), which was set
aside on 2026-11-24: the goal is no longer to sell Agent Ship but to make it the best harness for coding
agents, or a different kind of one. That plan is in git history (`git show b821f68:planning/STRATEGY.md`).

## 1. The goal

**Your taste, built exactly.** (The headline, chosen 2026-12-08.)

A different kind of harness from Claude Code, Codex and the boards built on them (T3 Code, Conductor, Cline
Kanban, Claude Code's own agent view): a new kind of control that keeps the quality while keeping the AI's
assumptions to a minimum, around a detailed written goal that matches the person's own. Not a better builder:
Agent Ship does not compete on how well the model writes code. It runs the companies' own CLIs, signed in with
the person's own accounts, and adds what they do not have.

The core in one line: **don't prompt, pick.** The person describes the idea once, then picks what they like
from options (concepts, looks, layouts, flows), and every pick is a decision the AI does not have to guess.
Whatever is still guessed is shown, and can be settled, until nothing is.

The test for a new feature: does it turn a hidden AI guess into a visible decision, or bring a decision to the
person at the right moment? If neither, it is plumbing, not the core.

## 2. What makes it different

1. **Building by choosing.** An interview that opens with three genuinely different concepts, then asks one
   question at a time with options to pick from, each with a picture where the choice is something you see.
   The picks are written word for word into the plan, which every builder reads. This is what the author
   values most.
2. **Nothing guessed in silence.** Every assumption is listed as a guess until the person settles it: keeps it,
   picks another of its options, or says what they want instead (2026-12-08). Settled ones carry a tick in
   OVERVIEW.md and on the plan map, and the interviewer may not change them back; the count of guesses left is
   always shown, and can reach zero. On the plan map, flipping a knob shows which tasks it touches before
   anything is written.
3. **A plan you see and control before anything is built.** A map of tasks with what each one waits for, what
   it delivers of what was asked, which decisions it rests on, and the likely cost before approving.
4. **Pointing at the built app, tied to the plan.** X-ray marks every part of the running app with the task
   that built it and the assumptions it rests on; "Change this" sends that part to a builder. Clicking a part to
   change it is everywhere now (Lovable, v0, Cursor, Onlook, Claude Design); knowing which task made it and what
   depends on it is not.
5. **Proof before landing.** Tests and an independent reviewer who opens the app in a browser check each task;
   a branch lands only after the merged result passed, in a scratch copy, so the person's checkout is never
   touched until the end.
6. **Only what needs you.** The Board sorts work by what the person should do next (Needs you, Running,
   Ready to land, Done), not by status: it is the queue of decisions, with at most one action per card.
7. **Inside the agent, with a hand on the wheel.** Live shows what an agent was asked, says and does, and lets
   a person send it a note, pause it, refuse an action or stop it.
8. **More than one company.** Claude Code and Codex today, per job (build, review, plan), with a router that
   picks each step's model and effort from the plan itself: the kind of task, its size, how many tasks wait on
   it, how earlier tries went. Each company's models are a ladder of their own (`src/shared/ladder.ts`).

## 3. What was learned, and must not be forgotten

- **The pipeline is not a better builder.** In November 2026 the plan pipeline was compared with one plain
  Claude Code session on the same ideas: about equal quality, at 1.5 to 3 times the usage and 2 to 3 times the
  time, because separate task agents each re-read the project. Building short chains of tasks in one session
  was the answer; it has not been measured on a real run since. Do not claim better apps; do not add features
  that start more agents until a plan's real cost is known to be close to one session's.
- **No benchmark spending without the author asking.** Reach conclusions from normal use: the receipt of
  every plan should say what it cost against its estimate.
- **Accounts are the person's, through the companies' unmodified CLIs.** Agent Ship never holds a sign-in,
  never takes a subscription's token out of its CLI, never uses `bypassPermissions`.
- **Gemini is on hold.** There are reports of Google closing accounts used through harnesses; a ban on the
  person's own account is not a risk worth a third company.

## 4. Next, in order

1. **Housekeeping (done 2026-11-30).** The lockfile is committed and CI installs with `npm ci`; a Linux test
   failure fails CI, as a Windows one does; macOS is tested in CI.
2. **Run on a Mac.** Most people who use Claude Code are on macOS, and it has never been run there:
   process-tree killing, the hook command and Try it are written, not run. CI first (blocking once green),
   then one real run on a Mac.
3. **Three to five real people.** Every judgement so far is the author's own. What matters most (the
   interview, the assumptions, pointing at the app) is proven only when someone else uses it without help.
   Needs an installer that does not frighten (Windows signing, Apple notarisation at $99 a year: the
   author's decision), a first-run check that a CLI is installed and signed in, and a way to send what went
   wrong.
4. **The router, further:** carry on with the other company when one runs out of usage; remember what each
   kind of task needed per project, across runs, and show on the receipt what routing saved against the top
   model everywhere; try Claude Code's advisor (`--advisor opus`) for Sonnet builders once it is known to work
   with a subscription sign-in.

## 5. Not now

More playbook patterns; more X-ray framework recipes (the common stacks are covered); more AI companies;
hosting agents on Agent Ship's own machines; a paid plan.

## 6. Risks

- **The companies ship this themselves.** Claude Code has an agent view and plan mode; Codex has its app.
  Being several companies at once, and the plan tied to the app, are the defences.
- **The CLIs change under it.** Agent Ship reads `claude agents --json`, transcripts, Codex's event stream
  and session logs, all of which can change in any release. Fake-CLI tests pin what is relied on; the opt-in
  live tests catch the rest.
- **Usage.** Every agent a plan starts costs the person's own allowance. The router, chains in one session
  and stepping down near a limit exist for this; the measurement in §3 is still owed.
