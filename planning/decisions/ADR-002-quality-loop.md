# ADR-002: Building for quality: model router, eyes, direction, and trying the result out

**Status:** Accepted
**Date:** 2026-11-03
**Deciders:** Project owner

## Context

A real run (`planning/QUALITY.md`, removed 2026-12-10, in git history) built a 3D basketball game whose 102 tests all passed and which a
person found poor within seconds. Every agent ran on Sonnet. The builder had no browser, and the
reviewer could not run anything. The plan was cut into technical layers that agents built blind
to each other. Nothing ever used the product, and $14 of a $20 limit went unspent. A single Claude
session would likely have done better: the pipeline traded quality for parallelism and tokens.

## Decisions

### 1. One router picks every agent's model and effort (`src/shared/models/router.ts`)

| Role | Fast | Balanced | Best |
|---|---|---|---|
| Creative director (first interview turn) | Opus medium | Opus high | Opus xhigh |
| Interviewer | Sonnet medium | Opus medium | Opus high |
| Planner (closing pass, Write a plan) | Opus high | Opus xhigh | Opus max |
| First usable version (`Kind: slice`) | Opus high | Opus xhigh | Opus max |
| Core, integration, UI, polish | Sonnet high or xhigh | Opus high | Opus xhigh |
| Feature | Sonnet medium | Sonnet high | Opus high |
| Mechanical | Haiku high | Sonnet medium | Sonnet high |
| Review of work that shapes what follows | Sonnet high | Opus medium | Opus high |
| Trying the result out (QA and critic) | Sonnet high | Opus high | Opus xhigh |

How the router adjusts a choice:

- **Task kind** comes from the plan's `Kind:` line, or is guessed from the task's words.
- **Size** (`S`, `M` or `L`) moves effort down or up one step.
- **Foundations:** a task that three or more others wait on is treated as core.
- **Retries:** attempt 2 thinks harder, and attempt 3 moves up a model, within the quality's ceiling.
- **Ceiling:** every setting tops out at the latest Opus; Best may climb to max effort. The router never picks Fable
  (owner's decision, 6 Nov).
- **Budget:** near the limit, routine work steps down. The planner, the director, QA and the slice
  are never cheapened.
- **Learning:** when a task passed only after climbing, later tasks of its kind start where it
  ended.
- **Fallback:** `--fallback-model` names the model below, so a busy model, or one missing from the
  person's plan, does not stop a run.
- **Visibility:** each step records what it ran on and why, and the map shows it.

Alternatives considered: a learned classifier (no data yet, and opaque to the person), or one
model everywhere (Opus everywhere costs about twice as much on rote work, and Sonnet everywhere is
what failed).

### 2. Agents see what they build

UI work, and every web project, gets the Playwright browser for the builder and for the reviewer.
The tool drives Chrome, or Edge where Chrome is missing, and was checked to run WebGL2 headless.
Builders start the dev server with `run_in_background`, and the reviewer may run the app and the
tests. Builders also get web search, web fetch, subagents and `curl` for free assets.

### 3. Direction before plan, a slice before features

- **Direction:** the interview opens as a creative director with three distinct concepts, and
  `planning/DIRECTION.md` records the concept, signature moments, look, feel and first minute.
  Every builder reads it, along with OVERVIEW.
- **Plan rules:** a closing planner pass rewrites the plan by `PLAN_RULES`.
  - Item 1 is the first usable version, and it is built alone.
  - The rest is cut by what a person gets, not by technical layer.
  - Polish items are part of the build.
  - Every item says what a person sees, in an `In the app:` line.
- **Handoffs:** a task now receives everything that has landed, not two sentences about its direct
  dependencies.

### 4. Trying the result out turns leftover budget into polish

Once every task has landed, an Opus agent uses the product in a browser as a demanding user and
creative director would. It scores works, looks and feels from 1 to 10, and returns up to six
polish tasks. The tasks are added to the plan as a chain, committed and built like any other.

- **Rounds:** Balanced allows two rounds and Best four. Fast skips them.
- **When it stops:** at "ship", which needs every score at 8 or more; when the rounds are used up;
  or when less than $1 of the limit is left.
- **Bad answers:** a malformed answer never adds work.

### 5. A quality setting, and honest money wording

The person picks Fast, Balanced or Best. The dollar field is labelled as a work limit at API
prices, since a Pro or Max subscriber is not charged it.

## Consequences

- **Costs more per run:** Balanced spends more, and spends it where it shows. On a subscription it
  uses the allowance faster.
- **Takes longer:** the slice runs alone, and the polish rounds add time.
- **Prompt caching** is unchanged: the builder's system text is still one stable prefix.
- **Not yet measured:** whether this beats a single Claude session. That needs
  `scripts/eval-quality.mjs` (removed 2026-12-10, in git history) run on the same idea both ways. Until it does, this is a reasoned bet
  backed by one real run per journey.

## First real run (3 Nov, `e2e-plan.mjs --journey web`, Balanced)

The plan was a two-item reaction game: a first usable version, then juice.

| Step | Model | Time | Cost |
|---|---|---|---|
| First usable version | Opus xhigh | 15.6 min build, 2.1 min review | $2.27 |
| Juice | Opus medium (now high, see below) | 12.6 min | $1.29 |
| Trying it out, round 1 | Opus high | 3.3 min | $0.89 |
| Polish: sound and busy port | Opus xhigh | 43.4 min | $3.03 |
| Polish: speed-up and fades | Opus xhigh | 23.7 min | $2.40 |
| Polish: game-over stats and sharper hits | Opus xhigh | cut off at the 2-hour limit | - |

- **Round 1 verdict:** works 8, looks 8, feels 6. The six polish tasks it asked for were the right
  ones: no sound, every second plays the same, the combo caps too soon, and a fade costs a life
  with no feedback.
- **The result:** a deliberate neon look, a title screen, a timer bar, lives and a mute button. Its
  49 tests pass.

Two fixes came out of it:

- **Sessions hung on their own dev server.** `claude -p` does not end while a background task
  runs. Agents started the server but had no tool to stop it, so each session waited about 10
  minutes for it to time out. Its last reply, which is the handoff, became a note about the server.
  Every step with Bash now gets `TaskOutput` and `TaskStop`, and the prompts say to stop the server.
- **A small polish task was routed down to medium effort.** Size no longer lowers effort for the
  first usable version, UI or polish work.
