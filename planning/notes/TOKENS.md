# Token saving: rules and measurements

Research: [`research/token-saving.md`](research/token-saving.md), with its notes in [`research/token-saving-notes/`](research/token-saving-notes/).
No independent source reports cost per finished task for any of these techniques under Claude Code,
so the rule here is: measure on our own runs.

## The rules a plan task follows

| Rule | Where | Why |
|---|---|---|
| Offer only the tools a builder uses, keeping `ToolSearch` | `leanTools`, `adapter.ts` | Unused tool definitions were the largest cost: about 34k tokens down to about 9k per request in a local test. Without `ToolSearch`, MCP schemas all load up front. |
| Stable instructions in the system prompt, not stdin | `system`, `--append-system-prompt-file` | Text over stdin was not reused across runs in a local test; this was about 7x cheaper. |
| Exclude dynamic prompt sections | existing lean flags | Lets sessions in different worktrees share a cached prefix. |
| Each task gets only its own text | `taskBrief` | The rest of the plan is never sent. |
| One line per direct dependency, not a transcript | `handoffFor` | The code is on disk for it to read. |
| Sonnet at `high` for builders and reviewers, Haiku for working out dependencies | `buildTaskBlueprint`, `planDeps.ts` | Cheapest model that held the success rate on the sample. Starting policy, not settled. |
| No agent call for what code can answer | `planRun.ts` | Scheduling and progress are free. The "is the plan done?" agent is gone. |
| Skills load only when used | brain plugin | About 75 tokens each per request until invoked. |

## What was fixed in the accounting first

Two bugs made every earlier number wrong, so they were fixed before measuring:

- **Resumed sessions were double counted.** The CLI reports a running total on resume (confirmed
  locally on 2.1.310), and the engine added those totals up. The first baseline read $0.92.
- **Reviewers and plan checks were invisible.** Their cost counted toward the limit but was never
  recorded on the run, so cards under-reported spend.

## Measurements

Same plan (`scripts/e2e-plan.mjs --journey sample`, and `--journey baseline` for the old loop): two
independent tasks, real app, real CLI, on a subscription. "Billed tokens" means input + output + cache
writes, excluding cache reads. All numbers are per landed task.

| | Before: one-session Autopilot | After: plan tasks, `high` | After: plan tasks, `medium` |
|---|---:|---:|---:|
| Runs | 4 | 4 | 3 |
| Tasks landed | 8 of 8 | 8 of 8 | 6 of 6 |
| Cost, average | $0.214 | $0.113 | $0.101 |
| Cost, range | $0.177 to $0.299 | $0.103 to $0.137 | $0.097 to $0.105 |
| Billed tokens, average | 21,051 | 22,234 | 19,456 |

**Cost is about half. Tokens are about flat.** Most of the saving is using Sonnet for builders rather than
the CLI's default model, so this is not proof of doing less work. The dependency call adds a fraction of a cent.

**How far to trust it.** This is a tiny plan on one machine. Costs moved by up to 70% between identical runs
of the old loop, and the first plan-task run of a session cost more than later ones because later runs read
the cache it wrote. An earlier single-run comparison looked like -22% cost and +68% tokens, which is why
one run is not enough. Runs of the old loop and of `high` did not alternate, so cache warmth may favour some.

**The default stays `high`.** `medium` was about 11% cheaper with the same result here, but two-task sample
plans cannot show whether it holds on hard tasks. Two further `medium` runs were cut off by the account's
session limit and are not counted. `AGENT_SHIP_TASK_EFFORT=medium` tries it.

**Not measured on their own:** the tool list and the system-prompt rule. A run with the system-prompt rule
accidentally off cost $0.266 and 55,866 tokens, next to $0.275 and 56,254 with it on, both cold. Both tasks
start together there, so neither can read what the other wrote.

## Chains built in one session (P8)

When each task needs only the one before it, and nothing else waits on that one, up to three of them are
built in one session and one branch, then tested, reviewed and landed once. Later tasks reuse what the
first read and cached. Tasks that do not form such a chain run as before.

Same three-task chain (`--journey chain`), grouped against `AGENT_SHIP_GROUP_TASKS=0`:

| Per landed task | One session per task (3 runs) | Chain in one session (5 runs) | Change |
|---|---:|---:|---:|
| Tasks landed | 9 of 9 | 15 of 15 | same |
| Cost, average | $0.109 | $0.061 | **-44%** |
| Billed tokens, average | 21,004 | 11,095 | **-47%** |
| Time for the plan | 156 s | about 76 s | about half |

A sixth grouped run built and passed all three tasks, then failed to land. The engine reported a run
finished while it was still removing that run's scratch copy, so the landing tripped over a half-removed
worktree. That was an older engine bug that grouping only made more likely, and is fixed: a run now reports finished
after its cleanup. That run is left out of the table.

**Where it may not hold.** These are small tasks. A long chain of large tasks in one session grows its
context and can cost more per step; the cap of three is the guard. One failure fails the whole group, and
the reviewer judges the group's combined change. The two-task sample, which has no chain, was unaffected
($0.100 per landed task on the final build).

## Waste removed on 11 Nov 2026 (not yet measured on a real plan)

Found by reading the first real web run (ADR-002) against the code, not by a new measurement:

| Leak | Fix | Where |
|---|---|---|
| Any two tasks grouped in one session counted as "a large task", which raised effort one step. Two small polish tasks ran on Opus at xhigh. | A group is as big as its biggest task; three small ones together are medium. | `groupSize`, `planRun.ts` |
| Polish tasks from trying the result out could label themselves `core` and `L`, and got the top setting. | They may be polish, ui, feature, integration or mechanical, and S or M. | `polishLabel`, `QA_SCHEMA` |
| Builders were told pipes and `&&` are refused (untrue since they got a normal shell), so every test run put its whole output in context. | They are told to read the end of long output first (`2>&1 | tail -40`) and to search files, not print them. | `TASK_BUILD_SYSTEM`, `AUTOPILOT_BUILD_PROMPT` |
| The usage check and the dependency call each saved a session and showed on the board as an agent. | `--no-session-persistence`, and the hook bridge stays silent for them. Measured: the usage check costs about $0.0007 and leaves no transcript. | `ephemeral`, `adapter.ts`, `hooks/bridge.js` |
| The renderer added up a week of transcripts every minute for the old usage estimate. | Removed: the live meters replaced it. | `useAgentWorld.ts` |

The plan map now shows what a plan will probably cost before it is approved (`src/shared/estimate.ts`): the
router's choice for each task, priced from the web run, as a range, corrected by what the project's own
landed tasks cost. On the two tasks of that run it gives $2.2 to $5.8 against $3.56 spent.

## Next levers, not done

- Measure the leaks above on a real plan: cost per landed task before and after.
- Log cost per landed task on real plans before changing model routing again.
