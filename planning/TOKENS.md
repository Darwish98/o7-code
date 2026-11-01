# Token saving: rules and measurements

Research: [`reports/Claude Code agent token saving.md`](../reports/Claude%20Code%20agent%20token%20saving.md).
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

## Next levers, not done

- Group small chained tasks into one session. One unreviewed experiment found resetting after every
  task cost about 34% over the minimum, and resetting every three tasks was cheapest.
- Filter long test output in the builder's own commands.
- Log cost per landed task on real plans before changing model routing again.
