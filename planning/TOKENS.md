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

Same plan (`scripts/e2e-plan.mjs --journey sample`, two independent tasks), real app and real CLI, one
run each, so treat small differences as noise. "Billed tokens" means input + output + cache writes,
excluding cache reads.

| | Before: Autopilot loop | After: plan tasks | Change |
|---|---:|---:|---:|
| Tasks landed and verified | 2 of 2 | 2 of 2 | same |
| Cost | $0.354 | $0.275 | **-22%** |
| Cost per landed task | $0.177 | $0.137 | **-22%** |
| Billed tokens | 33,550 | 56,254 | **+68%** |
| Billed tokens per landed task | 16,775 | 28,127 | **+68%** |
| Time | 114 s | under 2 minutes, similar | about the same |

**Cost fell but billed tokens rose.** The old loop ran both tasks in one session on the CLI's default
model, so the second task reused the first's cache. Fresh parallel sessions each write their own cache,
at a cheaper model. The new numbers exclude the Haiku call that works out dependencies, which costs a
fraction of a cent. Some of the cost saving comes from the model choice, not from less work.

**The system-prompt rule showed no gain on this plan.** A run without it, caused by a bug in detecting the
flag, cost $0.266 and 55,866 tokens, the same within noise. Both tasks start together here, so neither
can read what the other wrote. It should matter for tasks that start later, but that has not been measured.
The research's tool-list saving is also unconfirmed as a separate effect: it was not measured on its own here.

## Next levers, not done

- Group small chained tasks into one session. One unreviewed experiment found resetting after every
  task cost about 34% over the minimum, and resetting every three tasks was cheapest.
- Filter long test output in the builder's own commands.
- Log cost per landed task on real plans before changing model routing again.
