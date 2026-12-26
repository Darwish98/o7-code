# Full integration with ChatGPT Codex

Written 2026-11-07. Goal: Codex works in Agent Ship as fully as Claude does: builds, reviews, plans,
interviews, browser checks, usage limits, live usage, sessions on the board, and the router choosing
between the two.

Send the parts one at a time ("Do Part N of the Codex plan"). Each ends in something tested and working.

**Starting point:** this machine has the Codex desktop app (with sessions, skills, plugins and a `notify`
setting in `~/.codex`) but no `codex` command-line tool on the path. Agent Ship drives agents through a
command line, so Part 0 starts there. Facts about Codex's command line may be out of date: Part 0 checks
every one before code depends on it.

**Order:** 0 → 1 → 2 → 3, then 4, 5, 6 and 8 in any order, then 7 and 9, then 10.

**Costs:** Parts 0, 2, 4 and 8 make small real Codex calls; Part 10 makes large ones (several hours of
runs). Codex runs on the ChatGPT plan's allowance: ask before anything big.

---

## Part 0: Learn how Codex really behaves (no product code)

- Install the Codex command-line tool and record exactly, on this Windows machine:
  - the flags for running it unattended: `codex exec`, model, reasoning effort, sandbox, no approval
    prompts, the working folder;
  - its live event stream (`--json`) and every event type;
  - resuming a session;
  - structured answers to a schema;
  - where the final answer and the token counts appear.
- Find where Codex reports plan usage (the 5-hour and weekly windows, with reset times), and what its
  "limit reached" message says.
- Find how it takes MCP servers (Playwright, docs), skills and `AGENTS.md`.
- Find where its sessions are stored (`~/.codex/sessions`) and what's in them.
- Find how its Windows sandbox treats dev servers, background processes and network access.

**Done when:** `planning/spikes/codex-cli.md` records the facts, with real saved output samples to test
against. Anything Codex can't do is listed, with what we'll do instead.

## Part 1: Make the engine vendor-neutral (still Claude only)

- A **provider** concept: each agent step names a vendor, and the router picks a *level* (fast, strong,
  strongest) that each vendor maps to its own models.
- Tool rules written once (what a step may run, what is always refused), translated by each vendor.
- Usage and limits tracked **per vendor**: Claude being out doesn't mean Codex is.

**Done when:** every current test, smoke check and journey passes unchanged on Claude.

## Part 2: The Codex adapter

- A `CodexAdapter` on the same interface as Claude's:
  - builds the command, then reads the event stream into the result, the structured answer, token counts
    and session id;
  - turns each step into a plain line ("Running npm test", "Editing app.ts");
  - handles cancel, timeouts and Windows process trees.
- Cost at API prices, worked out from tokens, since Codex doesn't report dollars.
- A stand-in Codex command for tests, built on Part 0's saved output.

**Done when:** one real Codex step builds and reviews a small task in a worktree, through the engine.

## Part 3: Safety the same as Claude

- **Read-only steps:** a read-only sandbox.
- **Building steps:** may write only in their own worktree, with network access only when the step allows it.
- The same always-refused list: push, switching branches, rewriting history, `gh`. Codex's own command
  rules if it has them, otherwise a guard in each worktree.
- A session must be able to stop a dev server it started, so it never hangs.

**Done when:** tests show `git push` refused, edits outside the worktree refused, and no hang on a
background server.

## Part 4: Brain, skills and tools for Codex

- Agent Ship's brain (test first, verify before done, check in browser, design taste, make it feel good,
  free assets, learn from mistakes) delivered as Codex skills or `AGENTS.md` instructions.
- The Playwright browser and current-docs MCP servers configured for each step.

**Done when:** a Codex builder visibly uses the browser check and a skill in a real task.

## Part 5: The router across two vendors

- A model table for Codex at each quality setting and kind of task (reasoning effort from low to highest).
- A new setting, **Builder vendor**:
  - **Claude**;
  - **Codex**;
  - **Mixed:** each role on the vendor that does it best (for example, Claude plans and judges while Codex
    builds). The exact split comes from the Part 10 comparison.
- **Fallback across vendors:** when one is out of usage, work moves to the other instead of waiting.

**Done when:** tests cover every role at every quality on each vendor, and the switch-over.

## Part 6: Codex usage limits and live meters

- Codex's live 5-hour and weekly usage; the header shows meters per vendor.
- The usage wait works per vendor. The hibernate screen appears only when every usable vendor is out,
  saying which one comes back first.

**Done when:** tests read real saved Codex limit messages and usage events correctly.

## Part 7: Codex sessions on the board and in Live

- Codex sessions found from `~/.codex/sessions`, showing their project, state and last activity, as cards
  and in Live's activity view.
- Live status through Codex's `notify` hook. The config already uses `notify` for the Codex app's computer
  use, so ours must **chain** to it, never replace it.
- **New task → Quick** can start a plain Codex session.

**Done when:** a Codex session run by hand shows on the board, live, and the Codex app still works.

## Part 8: Interview, planner, try-it-out and "Into the plan" on Codex

- Every place that calls an agent outside the engine goes through the provider seam:
  - the interview;
  - working out which tasks depend on which;
  - "Into the plan";
  - the usage check;
  - the try-it-out step.
- Structured answers and activity lines work the same on Codex.

**Done when:** a whole plan, from interview to landed, runs on Codex alone.

## Part 9: The interface

- Vendor choice in **New task** and in the plan map's settings.
- A small vendor mark on each card, with Pip unchanged.
- A Vendors settings page: what's installed and signed in, and versions.
- Cost labels per vendor.

**Done when:** checked in the preview in light and dark, at desktop and narrow widths.

## Part 10: Prove it, then ship

- The real journeys on Codex: the web game, a failing pull request on the throwaway GitHub repo, and the
  usage limit.
- The comparison script extended to **Claude vs Codex vs Mixed** on the same idea, judged blind. That
  decides the Mixed default.
- An ADR for the decision and the docs, then commit, push and CI.

**Done when:** the comparison results are written down and CI passes.
