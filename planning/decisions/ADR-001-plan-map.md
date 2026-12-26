# ADR-001: The plan map: dependencies, GitHub and token saving

**Status:** Accepted
**Date:** 2026-11-01
**Deciders:** Project owner

## Context

Autopilot worked through a plan one item at a time with no overview: nothing showed the whole
plan, nothing ran in parallel, and board cards only appeared once work started. The interview was
reachable only by flipping Autopilot on a project with no plan. A folder with no git could not
start at all. Landing to GitHub stopped at opening a pull request.

## Decisions

### 1. PLAN.md stays the source of truth; dependencies are a `Needs:` line

| Option | Pros | Cons |
|---|---|---|
| **`Needs:` lines in PLAN.md (chosen)** | Readable, diffable, editable by hand or by an agent | Needs a careful text parser |
| A separate graph file | Easy to parse | Two sources that drift apart |

"Nobody said" (no line) stays distinct from "needs nothing" (`Needs: none`). Unstated dependencies
come from one small Haiku call on task text only. Its answer is validated, and any failure falls
back to file order, the safe reading. Task identity on the board is the title, then the number, so
edits never duplicate a task.

### 2. Tasks run as separate runs; a scheduler lands them one at a time

One run per task lets independent tasks build in parallel in their own worktrees, and isolates
failure: a failed task blocks only its dependents. Landing is a separate, serialized step because
the engine's landing refuses to move a base branch that changed under it. Scheduling rules are pure
(`shared/plan/planRun.ts`); side effects live in `main/plan/planRunner.ts`.

Dropped: the per-task and final agent "is the plan done?" check. The independent review of each
task already covers it, and the check cost tokens on every run.

### 3. GitHub through `gh`, and never around branch protection

Agent Ship holds no token. Order: open the PR, prove the merged result in a scratch copy, wait for
GitHub checks, then merge with `--match-head-commit` set to the commit that was tested. It never
passes `--admin` and never force-pushes. A refusal becomes "Needs you", and the task picks up when a
person approves. GitHub does not let an account approve its own PR, so the independent review is
posted as a comment. Creating a repository happens only on the person's click.

### 4. Token saving: shrink what every request carries

See [`TOKENS.md`](../notes/TOKENS.md) for rules, evidence and measurements.

### 5. Visual interview options are data, not images

An option can carry a small `preview` (layout boxes, colours or steps) inside the normal turn, which
the app draws itself. No extra model call, so it cannot block the interview and costs almost nothing.
Malformed previews are dropped; colours must be real hex values.

## Consequences

- Easier: seeing and editing the whole plan, parallel work, failure isolation, a real PR trip.
- Harder: fresh sessions per task each write their own cache. A short chain is now built in one
  session, which roughly halves cost and tokens for it (see TOKENS.md); independent tasks still pay this.
- A pull request merges only at the exact commit whose merged result passed, and only while GitHub's base is where it was for that test (`provenSha`, `provenBase`). Otherwise it is tested again.
- The Autopilot switch now opens the map. The old loop is still available as a playbook template.

## Action items

1. [x] Plan graph, scheduler, map, board lane, git init, interview access, previews.
2. [x] Run the merged-PR journey against a real private GitHub repository.
2b. [x] Squash-only repositories (PLAN P9).
2c. [x] Branch protection on real GitHub (PLAN P10).
3. [ ] Log cost per landed task over real plans before changing model routing further.
