# Harness audit: what to strip, what to keep (2026-12-11)

Agent Ship's harness checked against two sources:

- Anthropic, "Unhobbling Agent Harnesses" (8 Dec 2026).
- Microsoft, "Freehand", landing page only. Its results table, exact prompt and meter design were not on the page. The paper and code are linked from it but were not read.

Our numbers come from the 142 runs in this machine's run logs. Our sample is small (53 reviews, 8 goal checks), so every figure here is a direction, not proof.

## 1. The two sources

| | Anthropic (unhobbling) | Microsoft (Freehand) |
| --- | --- | --- |
| Thesis | Structure should track the model. Remove what newer models outgrew. Keep boundaries and completion checks. | The Bitter Lesson applies to harnesses. "The best harness is the one that decides the least." |
| Prompt | Goal, reasons, completion criteria. Claude Code cut 80%+ of its system prompt with no eval loss. | ~200 words, describing only the runtime. A 3,000-word prompt caused false refusals (10 of 10); the short one passed 10 of 10. |
| Tools | General ones (shell, SQL) over overlapping narrow tools. Keep narrow tools that enforce a boundary. | One tool: bash. The model writes its own tools and sets its own timeouts. |
| Verification | One check of the finished work against clear criteria. A reviewer on every tool call cost +89% with no accuracy gain; verification rituals cost +23%. | Not discussed. |
| Sub-agents | Delegation when worthwhile, never mandated. Forced delegation cost +55%. | Not discussed. |
| Context | Claude manages it; skills help. | Editable history file; no fixed-threshold compaction. |
| Meters | Show real time and token limits. A hidden or undersized budget dropped late work from 100% to 41% resolved. | The model reads its meters. Which meters, and how they are shown, is not on the page. |
| Smaller models | Narrow tools and reviewers can still help weaker models. | First-party harnesses beat Freehand by 5.1 to 6.7 points on three lower-tier models. Freehand led frontier models by 2.5 to 7.6. |

Where they agree:
- Fewer rules.
- General tools.
- Visible resource signals.
- Structure as a function of model tier.

Where they differ:
- Anthropic trims inside a full harness, and keeps completion checks and approvals.
- Freehand collapses to almost nothing and says nothing about sandboxing.
- For Agent Ship, which runs other people's agents on their machines, Anthropic's version is the one that fits. Freehand is the direction to lean, not the design to copy.

One finding of our own points the same way. Our earlier quality benchmark (since removed) found the plan pipeline no better than plain Claude Code. Scaffolding was not buying quality on frontier models.

## 2. Our harness, measured

How a plan task runs today:

```
build (worktree)
  → ask gate (stops only on a QUESTION: line)
  → tests (command)
  → independent review (agent: reads the diff, opens the browser)
  → merge
  → test merged
  → land
```

Then, per goal or on request:
- a QA look (the "Try the result" blueprint);
- the proxy agent, which answers guesses;
- the fix loop, at most 3 fixes per goal.

| Step | Runs | Fails / stops | Cost | Verdict |
| --- | --- | --- | --- | --- |
| Builder (`__plantask__` build) | 70 | 16 not passed (3 hit budget) | $152.79 (≈$2.18 each) | the work |
| Ask gate | 54 | **0 stops** | $0 | dead weight in the flow |
| Tests gate | 54 | 1 fail (2%) | $0 | cheap boundary, keep |
| Independent review | 53 | 6 fails (11%); 5 were real bugs (horse walks through a pond, critter left floating, invalid UTF-8 byte, missing CC0 sounds, ASSETS row) | $12.27 (≈$0.23 each, 8% of build) | earns its cost so far |
| Test merged result (land verify) | 65 | 9 fails (14%) | $0 | catches integration breaks, keep |
| Goal check (QA look) | 8 | — | $7.82 (≈$0.98 each) | the completion check |

Other facts from the code:
- **Builder system prompt: ~800 words** (`TASK_BUILD_SYSTEM`, src/shared/flows/patterns.ts). The Autopilot build prompt is ~480 words and the QA prompt ~480.
- **Emphasis words: none** (no MUST, CRITICAL or IMPORTANT in the prompts or the 10 skills).
- **Scripted reasoning: none.**
- **Tools are already general.** Steps run Claude Code's own Bash, Read, Edit and browser tools. Narrowing via `--tools` applies only to read-only steps, and it saves ~21.8k tokens per step (measured by probe-tokens).
- **Budgets are hidden from the model.** `--max-budget-usd` and the per-step minute caps are enforced by the harness, but neither the builder nor the reviewer prompt says how much money or time the step has.
- **Brain skills: 10 (~3,000 words), loaded on demand.** `spec-first`, `verify-before-done` and `debug-systematically` prescribe process. `ask-when-stuck` drives a protocol that was used 0 times in 54 tasks.
- **Fixed roles:** creative director, lead planner, builder ("senior engineer with a designer's eye"), reviewer, QA, proxy.
  - Most of these split along real context lines: the interview, the build, and an independent judge.
  - The persona lines are org-chart framing on top of that.
- **Models are mixed:**
  - Opus for planning, interview, the first playable version, UI and polish.
  - Sonnet for features, merge and light review.
  - Haiku for classify and mechanical work at Fast.
  - Codex as an alternative builder.
  - Fast quality moves most roles to Sonnet.

## 3. Where we hobble capable models

1. **Hidden meters (highest confidence).**
   - The builder runs under a dollar cap and a minute cap it cannot see. That is the exact pattern Anthropic measured at 41% vs 100% on late work.
   - 3 of 70 builds ended on budget, and we cannot tell how many others cut work short to stay under it.
2. **Triple browser verification of the same thing.**
   - The builder is told to open the app, screenshot and judge it ("See it before you call it done").
   - Then the reviewer opens the browser on the same task.
   - Then the goal check uses the app again.
   - Anthropic's "redundant review steps" describes this. The reviewer's 5 real catches argue against cutting the review outright. They argue for cutting the builder's ritual, or the reviewer's browser pass, not both.
3. **Process prescription in the builder prompt and skills.**
   - "Turn the Done when line into a failing test first", `spec-first`, `verify-before-done` and `debug-systematically` tell Opus 5.5 how to work, not what done means.
   - Anthropic reports Opus 5+ verifies unasked.
4. **The ask gate and `ask-when-stuck`.**
   - These are a protocol and a flow step for something that happened 0 times in 54 tasks.
   - GUESS lines (build on your best choice, flag it) replaced it in practice.
5. **Persona framing.** "Senior engineer with a designer's eye", "creative director" and "lead planner" are style boosters in role form.
6. **Prompt length.** 800 words of system prompt for a builder on Opus is about four times Freehand's runtime prompt. Much of it restates what Claude Code's own system prompt and the skills already cover:
   - shell output hygiene;
   - TaskStop for background servers;
   - "declare every package".

What is *not* hobbling, and should not be "fixed":
- Our tools are general already.
- No emphasis words or reasoning scaffolds.
- Delegation is optional (the Agent tool is allowed, never mandated; Supervisor and tournament are playbooks a person picks).

## 4. What must stay

| Boundary | Why it stays | Where |
| --- | --- | --- |
| Worktree per task, refused `git push`, branch switching and history rewrite | Isolation and reversibility: nothing reaches the person's main branch unreviewed | src/main/engine/adapter.ts `AGENT_DENIED`, gitops |
| No permission prompts, ever; never bypassPermissions | A headless step that would ask is denied, not approved | `--permission-prompts none`, `acceptEdits` / `dontAsk` |
| `guard-tests.js`, plus "edits to the test script are refused" | The tests gate is meaningless if the builder can switch tests off | brain/hooks |
| Tests gate and test-merged-result gate | Cheap command checks; the merged run caught 14% of landings | flows |
| Hard spending limits (`--max-budget-usd`, the run limit, the stall stop) | Backstops on the person's money. Make them **visible**, don't remove them | adapter, planRunner |
| Ask before spend (Check my goals, interview, more budget) | A user-facing approval, not model scaffolding | renderer |
| One completion check per goal (QA look) plus the capped fix loop | This *is* Anthropic's "check finished work against clear criteria, limit retries" | planRunner, `FIX_LOOP_MAX=3` |
| Proxy agent answering guesses | It enforces the person's picks (their words, quoted). It is a preference boundary, not a quality reviewer | src/main/plan/proxy.ts |
| Run event logs | Audit trail and our only telemetry | RunStore |
| Structure for Sonnet, Haiku and Codex steps | Both sources agree weaker models still gain from scaffolding | router tiers |
| Read-only narrowing via `--tools` | Enforces read-only and saves ~21.8k tokens a step | adapter |

## 5. Rollout

Constraint: no benchmark spend unless the person asks. So every experiment reads from **ordinary runs**, behind a per-project switch, compared against that project's own earlier tasks.

Metrics that already exist in the run logs (one script, no new spend):
- **Cost:** builder $ and tokens per landed task.
- **Gate results:** review fail rate, test fail rate, land-verify fail rate.
- **Goal checks:** pass rate on the first check, and fixes per goal.
- **Builder stops:** builds ending `budget` or not passed.
- **Time:** wall time per task.
- **Guesses:** GUESS lines per task.

Rollback for everything below: the prompts are constants in patterns.ts and the flows are generated. Flip the switch off, or revert one commit.

### Quick wins (small diffs, low risk)

**Q1. Show the builder its meters.**
- **Change:** add one line to the per-task prompt (not the cached system prefix): "This step can spend up to $X and N minutes; the run has $Y left. Finish the task well within that, and leave a clean, committed state if you must stop." Same for the reviewer.
- **Tiers:** all.
- **Measure:** builds ending `budget` or not passed; cost per landed task (it may rise slightly); first-time goal pass rate.
- **Roll back if:** cost per task rises more than 15% with no gain in pass rate.

**Q2. Remove the ask gate from the built-in flows, and stop teaching `ask-when-stuck`.**
- **Change:**
  - Build connects straight to tests.
  - Drop the QUESTION paragraph from the builder prompts.
  - Keep engine support for custom playbooks.
  - GUESS lines remain the channel.
- **Tiers:** all.
- **Measure:** guesses per task, Needs-you items per run, tasks ending interrupted.
- **Roll back if:** builders start stalling on genuinely blocked tasks (missing keys, access) with no way to say so. Then add a narrow "report a blocker" line instead, which is what Anthropic recommends for unattended runs.

**Q3. Drop the persona lines.**
- **Change:** "senior engineer with a designer's eye" and similar become the goal and the bar ("a person using it is the bar").
- **Tiers:** Opus and Fable steps.
- **Measure:** review fail rate, first-time goal pass rate.
- **Roll back if:** either moves the wrong way over about 20 tasks.

### Architectural bets (behind a "Lean harness" switch, Opus and Fable steps only)

**B1. Builder prompt from ~800 to ~250 words.**
- **Change:** keep only:
  - what to read (OVERVIEW, DIRECTION, LESSONS);
  - the completion bar ("Done when" and "In the app");
  - the boundaries (own branch, refused commands, never edit tests);
  - how it is checked afterwards;
  - the handoff and GUESS formats;
  - the meters.

  Drop the step-by-step method (test first, then see it, then fix) and the shell-hygiene paragraph.
- **Keep** the full prompt for Sonnet, Haiku and Codex steps.
- **Measure:** builder cost and tokens per task, review fail rate, land-verify fail rate, first-time goal pass rate.
- **Roll back** per tier, if the lean tier's review fail rate rises above 15% (it is 11% now) or goal first-pass rate falls.

**B2. Trim the brain for frontier steps.**
- **Change:** offer only the skills that carry knowledge the model lacks:
  - `check-in-browser` (how this setup's browser works);
  - `design-taste`;
  - `make-it-feel-good`;
  - `free-assets`;
  - `current-docs`;
  - `learn-from-mistakes`.

  Drop `spec-first`, `verify-before-done`, `debug-systematically` and `ask-when-stuck` for Opus and Fable steps.
- **Measure:** as for B1, plus skill invocations per task (the stream already shows Skill calls).
- **Roll back:** restore the per-tier skill list.

**B3. One browser judge per task, not two.**
- **Change:** the builder still looks at its own work. That is the model verifying unasked, and Anthropic says to let it. The reviewer stops opening the browser for Opus-built tasks and reads the diff only; the goal check is the behavioural check.
- Run this **after** B1 and B2 settle, because the reviewer's browser pass found real bugs (the floating critter, the horse in the pond).
- **Measure:**
  - review cost per task (expect about −40%);
  - goal-check fail rate;
  - fixes per goal (this is where the missed bugs would reappear).
- **Roll back if:** fixes per goal rise. A bug caught by the goal check costs a full fix task, not a $0.23 review.

**B4 (later, needs a decision). Reviewer only where it pays.**
- **Change:** if, after B1 to B3, review keeps failing below about 5%, make the review gate conditional:
  - on for UI, integration and core tasks;
  - off for feature and mechanical tasks, which the merged tests and the goal check cover.
- This is Anthropic's per-stage → completion-check move, done with our own numbers instead of on faith.

### Guardrails to preserve while doing all of the above

- Every item in section 4.
- The lean switch never touches:
  - `AGENT_DENIED`;
  - the permission flags;
  - `guard-tests`;
  - the spending backstops;
  - the ask-before-spend dialogs.

### Not recommended

- **Freehand-style bash-only, model-set timeouts and an editable history.** The Claude Code CLI already gives the model general tools and its own context handling. Replacing it would throw away the CLI's permission and hook system that our boundaries sit on.
- **Removing per-tier routing.** Fast quality runs on Sonnet and Haiku, where both sources say structure still pays.

## 6. Order

1. Q1, Q2, Q3 together: one small change, no switch needed. **Done 2026-12-11:**
   - Q1: every agent step's prompt ends with its dollar cap, its minutes and its start time (`src/main/engine/meter.ts`).
   - Q2: the ask step is gone from the built-in Autopilot and plan-task flows, and so are the QUESTION lines and the `ask-when-stuck` skill. Builders say what they chose, and what blocks them, in their reply. The engine still supports question steps in custom playbooks.
   - Q3: the persona lines are gone from the builder, QA, planning and interview prompts. The reviewer's "you change nothing" stays: it is a boundary.

   Baseline to compare against (from section 2):
   - builds not passed: 16 of 70, 3 on budget;
   - review failures: 6 of 53;
   - builder: ≈$2.18 a task;
   - tests on the merged result: 9 of 65 failed.
2. A log-reading script for the metrics above (no spend).
3. B1 and B2 behind the Lean switch, Opus and Fable only.
4. B3 after about 20 lean tasks.
5. B4 only if the numbers say so.

Optional: Anthropic ships `/claude-api harness-audit` and `prompt-audit`. They can audit this harness's code and prompts directly, at the cost of one session's usage.
