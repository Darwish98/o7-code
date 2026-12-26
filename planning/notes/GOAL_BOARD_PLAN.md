# Goal board: build plan (for approval)

Written 2026-12-08. Nothing here is built yet.

## What this is for

The base that both directions need: "you steer" (A) and "agents run it" (B). Phases 1 to 4 cost no
usage: they are code, tests and the dev app with fake data. Phase 5 is one small real run, and only
with your OK. Phase 6 is chosen after that run.

The rule behind all of it: **your picks are the contract.** Every goal, task, guess and check traces
back to something you picked.

---

## Phase 1: plans cut by goal

**What changes for you:** each task in a plan belongs to one of your goals, so the board can show
every goal on its own row.

1. **Planner rules** (`src/shared/plan/planTemplate.ts`, `PLAN_RULES`):
   - Item 1 stays the first usable version. It may cover many goals, and it shows on the board as
     **Foundation**.
   - **Every later item covers exactly one goal** on its `Covers:` line: a must-have (M1, M2 …) or a
     signature moment (D1, D2 …). Chores cover none.
   - The rule about keeping plans small stays. A goal that item 1 already delivers in full needs no
     item of its own.
2. **Which row a task belongs to** (`src/shared/plan/planGraph.ts`, new `goalOf(task)`):
   - one goal on its line goes to that goal's row;
   - several goals go to Foundation;
   - none goes to Other work.
   - Old plans keep working: items that cover several goals simply show under Foundation.
3. **Plan check:** a soft warning when a later item covers more than one goal, for example "Item 4
   covers M2 and M3: split it, or it shows under Foundation". It never blocks.
4. **Taste goals:** signature moments (D1, D2 …) from DIRECTION.md are goals marked *taste*.

## Phase 2: the goal board

**What changes for you:** the main view becomes your goals, with the task stages as columns. Today's
board stays one click away.

1. **Shared logic, no UI** (new `src/shared/plan/goalBoard.ts`, `deriveGoalBoard(...)`). From the
   must-haves, the signature moments, the plan tasks, today's Board items and the goal checks, it
   builds:
   - rows: Foundation, then M1 … and D1 … in plan order, then Other work;
   - in each row: its tasks placed by stage, plus the goal's proof state, open guesses and whether
     something needs you;
   - totals: "2 of 5 proven", "1 needs you".
2. **Screen** (new `src/renderer/src/board/GoalBoard.tsx`):
   - Columns: **Planned · Building · Ready to land · Landed · Proven**.
   - **Decision bar** on top: everything waiting on you across all goals (approvals, failures,
     guesses), each tagged with its goal. Answer it there, or open it.
   - **"2 agents working · Watch live"**. A running task has a blue dot, and clicking it opens the
     Live view. Any task opens the existing drawer.
   - Opening a row shows the goal in your words, why each task exists, and its guesses.
   - **By goal / By stage** toggle. "By stage" is today's board, unchanged. The app remembers your
     choice.
   - Several projects: each project is a section you can fold, with the ones that need you first.
     Folded, a section shows one line: "3 of 5 proven · 1 needs you".
   - Glanceable: icons, colour and one line per goal. `j` / `k` move between rows.
3. **Steering by goals:**
   - **Drag a row** to change its priority, and the unstarted tasks in PLAN.md are reordered to
     match. A move that would break a `Needs:` dependency is refused, with the reason. It costs
     nothing.
   - **Drop a goal:** after you confirm, its tasks that haven't started are removed from PLAN.md and
     the goal is marked dropped in OVERVIEW.md. Built work is never removed.
   - **Add something you want:** one short question turn with the interviewer, then the planner adds
     the new goal and its tasks. This uses usage, so it shows that and asks first.
4. **Dev app:** fake data with a few goals in every state, so all of this can be tried without
   usage.

## Phase 3: each goal is checked against your words

**What changes for you:** a goal goes green when a check of *your words* passes, not when its tasks
are finished.

1. **The try-out agent reports each goal** (`src/shared/flows/patterns.ts`, `QA_PROMPT` and
   `QA_SCHEMA`):
   - It already walks through every must-have. Now it also returns, for each goal: pass, fail or
     unsure, plus one line saying what it saw.
   - It runs in the same try-out as today, so it costs no extra usage.
2. **Proof states on the board:**
   - **Proven** (the check passed);
   - **Failed**, with what it saw;
   - **Not checked yet**;
   - **Needs a new check** (a task for that goal landed after the last check);
   - **You judge**, for taste goals.
3. **Fixes stay with their goal:** fix tasks from a failed check carry that goal on `Covers:`, so
   they appear in its row. The existing setting (suggest fixes, fix automatically, or don't try it
   out) is unchanged.
4. **You judge:** "Look at it" opens the built app in Agent Ship. **Keep** marks the goal proven by
   you. **Change** turns your words into a fix task for that goal.
5. **Optional, off by default:** check each goal as soon as its row has landed. Each check uses
   usage, so it stays off unless you turn it on.

## Phase 4: builders report their guesses

**What changes for you:** you see what the builders decided that your plan didn't cover. This is
also what tells us whether direction A or B fits.

1. **Builder prompt:**
   - At the end of a task, the builder lists at most 3 decisions the plan didn't cover, in product
     words, each with its alternatives. For example: `Guess: Shared lists are: read-only | editable`.
   - It's part of the builder's last message, so it costs almost nothing.
2. **Stored and shown:**
   - The run reads the guesses into the task.
   - They show as "? 1 guess" on the goal row and in the decision bar.
   - They never block the build.
3. **Settling, reusing the interview's settle list:**
   - **Keep** costs nothing. It's added to OVERVIEW.md as a settled ✓ decision, so later builders
     follow it.
   - **Change** also writes the decision, and adds one fix task for that goal. The fix runs with the
     plan, under the same approval as other fixes.
4. **Counted:** guesses per task, kept versus changed. These are the numbers for the decision after
   phase 5.

## Phase 5: one small real run (only with your OK)

- A tiny project, for example a to-do app with tags, from interview to green.
- I watch it and report:
  - how many guesses came up, and how many you'd change;
  - whether the goal checks were right compared with what I see in the app;
  - how often a fix passed on the first try;
  - what it cost.

## Phase 5 results (TODO, a Rust/Leptos to-do app with tags, run on 2026-12-10)

Settings: Fast, "after building" off, "check each goal" off. Limit $15.

- **Built:** 4 of 4 tasks landed, each on its first build. `cargo test` passes (44 tests).
- **Cost:** $12.50. Task 1 (the foundation, six must-haves and D4) took $7.12 of it; tasks 2–4 took
  $1.52, $1.56 and $2.31.
- **Guesses:** 7 from 4 tasks (0, 2 or 3 each), all small details: focus after a tick, the erase × and
  Tab, glide timing, where the strike crosses the text, header tag style. You kept all 7, and I would
  change none. Two of them restated what DIRECTION.md already said, so an agent answering from your
  picks could have settled them without asking.
- **Taste:** you looked at D1–D4 and kept each as built.
- **Goal checks:** none ran, because "after building" was off. So this run says nothing about how
  accurate the checks are, or how often a fix passes on the first try.
- **My own check in the running app:** M1–M6 all hold. That covers adding (empty and tags-only
  ignored), tags (lowercased, duplicates dropped), the AND filter with its header and Esc, adding while
  filtered, ticking and unticking order, reload keeping the filter and the sound setting, erase,
  tear-out limited to the filter, Space on a focused line, and 375 px with no sideways scroll.
  One flaw: at 375 px, a line with two tags spills its second tag onto the empty rule below, so it
  looks like a blank to-do.

**Reading:** guesses are few, and nobody changed one, which points to B. The checks are still
untested. That needs one look at the finished TODO (about $1–2), compared with the check above.

## Phase 6: chosen after the run

- **If few guesses and reliable checks:** lead with B.
  - A proxy agent answers builders from your picks and cites the pick it used.
  - Fixes loop until the check passes.
  - A per-project setting: Hands-off (the default) · Guided · Hands-on.
- **If many guesses or shaky checks:** lead with A.
  - Guided is the default.
  - The proxy agent comes later.

### Built: B (2026-12-10)

**Why B:** TODO had 7 guesses over 4 tasks and every one was kept, so guesses are few and the
picks already decided them. The checks are the open half: none ran on TODO. That is why
**Check my goals** came first: one look (up to $3) that checks every goal of a finished run, to
compare with my own check above. If its verdicts disagree with mine, switch the default to Guided:
it is one line (`DEFAULT_MODE` in `src/shared/plan/mode.ts`).

- **Mode, per project** (plan map, above the settings). It fills the settings below, which can still
  be changed, and is remembered per project.
  - **Hands-off** (default): agents answer guesses from your picks, every goal is checked as it
    lands, and a failed check gets a fix until it passes, at most 3 fixes per goal. You judge taste.
  - **Guided:** guesses wait for you and fixes are suggested for you to pick.
  - **Hands-on:** as Guided, and each finished task waits for **Land it**.
- **The proxy** (`src/main/plan/proxy.ts`, prompt in `src/shared/plan/proxy.ts`) reads OVERVIEW, DIRECTION
  and DESIGN with read-only tools on a light model, at most $0.40 a task. It answers a guess only
  when a pick decides it, and it quotes that pick. An assumption without ✓ decides nothing, and so
  does taste. An answer without a quote is dropped. Each answer is settled as the person's own
  would be: written to OVERVIEW Assumptions as ✓, committed with the quote in the message, and
  counted on the board as "N from your picks". A guess with no deciding pick stays open for you.
- **The fix loop:** a failed check in Hands-off adds one fix task for that goal, and the goal is
  checked again once the fix lands. After 3 fixes the goal is left for you, under To settle. A
  goal you mark Keep counts as proven, whatever the check said.
- **The estimate** includes "up to $N to check and fix each goal", and the proposed limit makes
  room for it.
- **The board:** Check my goals in each project's header. A failed check with no fix coming
  appears under To settle, with Look · Keep · Change on its row. The summary reads
  "N got fixes, M now pass". In Hands-on, a task waiting for you to land it is under Needs you.
- **Phase 2 gap filled:** `j` / `k` (and the arrows) move between goal rows.

**Check my goals on TODO (run by you, 2026-12-10):** $0.43 and 71.6k tokens, well under the $3 cap.
All 10 goals passed (M1–M6, D1–D4), which matches my own check goal for goal. Each "saw" names
what was done: the exact text typed, the Esc, the reload. Two are honest about what was not
tried: the "clear" link, and the nib sound. So the checks are reliable, and B stands.

It missed the 375 px flaw, by design: phone width sits in OVERVIEW's "Done when", not in a goal,
and checks only covered goals. Fixed in the check prompt: a goal holds only where the whole
product must work, so a "Done when" that names a phone width, keyboard alone or reduced motion
means each goal is tried there too. Next time, TODO's M2 (tags in the margin) would fail at 375 px.

**Not measured yet:** how often the proxy answers, and how often it is right. How often a fix
makes a check pass. The next real run in Hands-off answers both. It also checks the 375 px flaw:
if the checks catch it, they are worth their cost.

## Not in this round

- Renaming the Board.
- A taste profile that carries over between projects.
- Comparing screenshots with the visuals you picked.
- ~~README and STRATEGY.md changes: they wait for the run.~~ Done 2026-12-10, after the run.
- Pushing anything.

## How each phase is checked

- Unit tests for the pure parts: `goalOf`, `deriveGoalBoard`, reordering with dependencies, reading
  goal results and guesses, and settling.
- Typecheck and the full test suite.
- The dev app with fake data, with screenshots for you.
- Nothing is committed unless you ask.

## Decisions I took (tell me if you want them different)

1. Taste goals (D1 …) are always "You judge" in this round. The agent's note is shown as advice.
2. Checking a goal as soon as it lands is off by default, because each check uses usage. Since phase 6 it
   is on in Hands-off (the default mode) and off in Guided and Hands-on.
3. Dropping a goal asks you to confirm, and never removes built work.
4. A guess you change becomes a fix task that runs with the plan. It doesn't start a run on its own.
