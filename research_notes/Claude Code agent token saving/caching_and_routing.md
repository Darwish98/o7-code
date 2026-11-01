# Prompt caching and model routing for headless Claude Code (`claude -p`)

Docs were read on 2026-11-01. The local CLI is 2.1.310.

"Local test" means my own runs on this machine on 2026-11-01. They used 19 `claude -p` calls on the `haiku` alias, signed in with the user's subscription, with `--strict-mcp-config --no-session-persistence --output-format json`. Estimated total was about $0.044. Each configuration ran only once or twice, so treat token counts as this machine's, not general. Non-git scratch directories stood in for worktrees.

## How does caching work in `-p` and `--resume`, what breaks it, and what is the TTL?

### Takeaway
Caching is automatic and matches an exact prefix, so a `-p` run needs no setup, but different directories and tool lists lose most of the reuse. The biggest levers are a small stable prefix, stable content in `--append-system-prompt-file` rather than the prompt, the same model across resumes, and no resume after the TTL has expired.

### Cited Findings

**Mechanism and resume**
- The match is exact and "there is no per-file or per-segment caching"; a change anywhere recomputes everything after it. — [Prompt caching in Claude Code](https://code.claude.com/docs/en/prompt-caching)
- `--resume` re-sends the whole conversation and reads whatever unchanged prefix is still inside the TTL. — [same](https://code.claude.com/docs/en/prompt-caching)
- By default a resumed conversation keeps the system prompt recorded on its first request, so different `--append-system-prompt` text on resume is ignored until compaction. Under `--bare`, recording is off unless you pass `--system-prompt-snapshot on`. — [CLI reference](https://code.claude.com/docs/en/cli-reference)
- `--system-prompt-snapshot off` on a resume with changed text "can't reuse the session's prompt cache". The docs say to keep recording on in production. — [Modifying system prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts)

**TTL**
- The default TTL for the main conversation, including `-p`, is 1 hour on a subscription within plan usage. It is 5 minutes on an API key, cloud provider or usage credits. Subagents, compaction and forks get 5 minutes in either case. — [Prompt caching in Claude Code](https://code.claude.com/docs/en/prompt-caching)
- 1 hour is available from the CLI without a flag: `promptCacheTtl` or `CLAUDE_CODE_PROMPT_CACHE_TTL` for the main conversation, `subagentPromptCacheTtl` or `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` for the rest, and `ENABLE_PROMPT_CACHING_1H=1` for both. `FORCE_PROMPT_CACHING_5M=1` wins over all of them. Requires v2.1.242+. — [same](https://code.claude.com/docs/en/prompt-caching)
- Local test: `usage.cache_creation` showed all writes as `ephemeral_1h_input_tokens` by default on this subscription. With `CLAUDE_CODE_PROMPT_CACHE_TTL=5m` they all moved to `ephemeral_5m_input_tokens`. That one run also read 0 tokens from cache, where other runs in the same directory read about 26K.
- Rates are 1.25x input for a 5-minute write and 2x for a 1-hour write. Reads are $0.20/MTok on Opus 5.5, $0.10 on Sonnet 5.5 (both 0.05x) and $0.01 on Haiku 5.5 up to 100K tokens (0.1x). — [API prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)

**What breaks hits**
- Model change: each model has its own cache, so the next request reads nothing. `opusplan`, automatic fallback and a skill's `model` frontmatter all count as switches. — [Prompt caching in Claude Code](https://code.claude.com/docs/en/prompt-caching)
- Effort change invalidates on most models, but the cache stays intact on Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.1 with an API key or subscription. It does not stay on Bedrock, Google Cloud or the apps gateway. — [same](https://code.claude.com/docs/en/prompt-caching). Local test agreed: a same-directory run at `--effort low` read 3,333 tokens, the same as the default-effort run.
- Directory: the cache is "effectively scoped to one machine and directory". Sequential sessions in one directory also share a prefix only when the startup git status snapshot matches. — [same](https://code.claude.com/docs/en/prompt-caching)
- Other causes: a CLI upgrade, compaction, removing images, and adding tools mid-session when tool search is off. — [same](https://code.claude.com/docs/en/prompt-caching)
- `--exclude-dynamic-system-prompt-sections` matters because the auto memory path sits in the system prompt ahead of `--append-system-prompt` text. Without it, identical append text is not shared across checkouts. The cost is that this text moves to a user message, which carries "marginally less weight". It is ignored with `--system-prompt`. — [Modifying system prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts)
- `claude --help` says this flag moves cwd, env info, memory paths and git status. The docs say cwd and environment details already live in the conversation, not the system prompt. These descriptions differ. — local `claude --help` 2.1.310; [Modifying system prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts)
- For a custom `--system-prompt`, a line containing only `__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__` splits static from per-request text into separately cached blocks (v2.1.275+, direct Claude API or Claude Platform on AWS only). — [same](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts)

**Local test: cache reuse by configuration** (rows ran in this order within each group; each group used fresh text where noted)

| Run | Cache read | Cache write | Est. cost |
|---|---|---|---|
| `--tools ""`, cold, directory A | 649 | 3,537 | $0.00073 |
| Same again, directory A | 3,333 | 857 | $0.00022 |
| Same, directory B | 649 | 3,540 | $0.00073 |
| With the exclude flag, directory A then B (B shown) | 2,111 | 1,892 | $0.00042 |
| Directory A, `--tools "Read"` instead of `""` | 1,670 | 3,611 | $0.00075 |
| Default tools + about 10K append file, directory A, cold | 0 | 49,456 | $0.00989 |
| Same, directory B, no flag | 26,195 | 23,262 | $0.00492 |
| Default tools + a new append file with flag, directory B after A | 38,154 | 11,063 | $0.00260 |

- Local test: a "Reply OK." call with default tools loaded about 39,000 cache-written tokens on this machine, even with `--strict-mcp-config`. With `--tools ""` it was about 4,200. This machine has many plugins and skills installed, so the 39K is specific to it.

**Measuring it**
- On a resumed run, `total_cost_usd` already includes earlier spend (v2.1.277+), so read the latest value and do not add them up. `usage` excludes subagents; `total_cost_usd` and `modelUsage` include them. All are client-side estimates. — [Cost tracking](https://code.claude.com/docs/en/agent-sdk/cost-tracking)
- `--max-budget-usd` does not count totals restored from earlier runs, and spend can pass the cap. — [CLI reference](https://code.claude.com/docs/en/cli-reference)
- An illustrative 2.8M input tokens on Opus 5.5 cost $11.20 at 0% cache, $1.62 at 90% and about $0.99 at 96%, excluding cache writes. The same post puts 60K output at $1.20. — [What a task costs on Opus 5.5](https://claude.dev/blog/what-a-task-costs-on-opus-5-5/) (Sep 25, 2026; list prices and illustrative counts)
- Design rationale for prefix stability, tools and forks is in [Prompt caching is everything](https://claude.dev/blog/lessons-from-building-claude-code-prompt-caching-is-everything/) (Apr 30, 2026, so it predates the 5.5 models and current pricing).

### Inferences
In rough order of expected savings:
1. Cut the prefix first. Pass `--tools` with only what the step needs, `--strict-mcp-config`, and `--setting-sources` as appropriate. The 39K vs 4.2K gap above is about $0.10 vs $0.01 per cold 5-minute write at Sonnet 5.5 rates (my arithmetic, using Haiku's token counts).
2. Use one fixed tool list and one fixed flag set per step type. A changed list cost about 2,700 extra written tokens on the small prefix, and the tool definitions are the largest part of the default prefix.
3. For parallel worktrees, use `--exclude-dynamic-system-prompt-sections` plus a shared `--append-system-prompt-file`. In the test this added about 12K cross-directory reads and halved writes.
4. Do not `--resume` onto a different model. Start a fresh session with a short hand-off such as the diff or a summary. Changing `--effort` on resume is free on 5.5 models with an API key or subscription, so route effort per step in a session but route models across sessions.
5. On API keys, choose TTL by the gap between steps. By multipliers on Opus/Sonnet 5.5, one reuse after more than 5 minutes favours 1 hour (2.05x vs 2.5x). If all reuse falls within 5 minutes, 5 minutes is cheaper (1.30x vs 2.05x). The 1-hour rate also applies to every new token written in the conversation, so short bursty sessions lose.
6. Use a single TTL setting across a fleet. The 5m run that read 0 suggests different TTLs may not share entries, but that is one observation.
7. Pin the CLI version with `DISABLE_AUTOUPDATER=1` during a batch, since an upgrade rebuilds the cache.
8. Be careful with `--bare`. The docs recommend it and say it will become the `-p` default, but it never reads OAuth credentials, so subscription-driven orchestrators need a plan. Add `--system-prompt-snapshot on` when resuming under it.

### Gaps
- Identical repeat runs still wrote about 855 tokens at the tail in every test. I could not find what varies per run.
- Not tested: API-key auth, real git worktrees, the git snapshot effect, `--resume` itself, or `--fork-session`. The docs say `/fork` copies and fork subagents read the parent's cache, but I found no statement specifically about the `--fork-session` flag.
- The docs do not say whether changing TTL invalidates existing entries.
- WebFetch returned only the first 100,000 characters of the platform caching page and of the model config page.

## Which flags choose model and effort, and which model suits each step by cost per completed task?

### Takeaway
Use `--model` and `--effort` per step, and treat `--fallback-model` as availability protection, not routing. I found no published cost-per-completed-task data for builder, reviewer and classifier steps under Claude Code, so a sensible default (Sonnet 5.5 builder, Opus 5.5 on hard or high-risk work, Haiku 5.5 for classification) must be validated on your own tasks.

### Cited Findings

**Flags**
- `--model` takes an alias or full name and overrides the setting and `ANTHROPIC_MODEL`. On the Anthropic API, `opus`, `sonnet` and `haiku` currently resolve to Opus 5.5, Sonnet 5.5 and Haiku 5.5; other providers lag, for example Sonnet 4.5 on Bedrock. — [CLI reference](https://code.claude.com/docs/en/cli-reference); [Model config](https://code.claude.com/docs/en/model-config)
- `--effort` accepts `low`, `medium`, `high`, `xhigh`, `max` or `ultracode`. Default is `medium` on the 5.5 models and `high` on most others. — [CLI reference](https://code.claude.com/docs/en/cli-reference); [Model config](https://code.claude.com/docs/en/model-config)
- `CLAUDE_CODE_EFFORT_LEVEL` overrides `--effort`, so a stray environment variable silently defeats per-step routing. — [Model config](https://code.claude.com/docs/en/model-config)
- `--fallback-model` fires only on overload, unavailability or a non-retryable server error, not on rate limits, billing or auth errors. Chains are capped at three, and the switch lasts for that turn only. — [Model config](https://code.claude.com/docs/en/model-config)
- Fallback is a model switch, so it misses the cache. — [Prompt caching in Claude Code](https://code.claude.com/docs/en/prompt-caching)
- You can't turn off thinking on Opus 5.5, Sonnet 5.5 or Haiku 5.5, so effort is the control there. Thinking is billed as output. — [Costs](https://code.claude.com/docs/en/costs)
- Other cost flags: `--max-budget-usd`, `--max-turns`, `--autocompact`, `--json-schema`. — [CLI reference](https://code.claude.com/docs/en/cli-reference)

**Prices (per MTok, input / output)**
- Opus 5.5 $4/$20, Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50 up to 100K tokens and $0.50/$2.50 above. — [API prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)

**Builder evidence**
- Vendor scores, Sonnet 5.5 vs Opus 5.5: Terminal-Bench 4.0 70.6% vs 66.4%; CursorBench 4.0 55.5% vs 57.8%; FrontierCode 1.1 52.1% at Xhigh (layout ambiguous) vs 54.4%. Anthropic says Opus "remains clearly stronger at complex, open-ended work". — [Sonnet 5.5 page](https://www.anthropic.com/claude-sonnet-5-5)
- The "up to 30% less per task" claim compares Sonnet 5.5 with its predecessor, Sonnet 5, not with Opus. Some coverage implies otherwise. — [Sonnet 5.5 page](https://www.anthropic.com/claude-sonnet-5-5)
- Artificial Analysis, score and cost per task. These are general evaluations, not coding, and the values were matched by column position, so verify before quoting:

| Effort | Sonnet 5.5 | Opus 5.5 |
|---|---|---|
| Low | 25, $0.51 | 35, $0.98 |
| Medium | 30, $0.78 | 48, $2.45 |
| High | 41, $1.64 | 52, $3.46 |
| Xhigh | 50, $4.09 | 57, $6.05 |
| Max | 54, $10.02 | 58, $10.04 |

  — [Artificial Analysis](https://artificialanalysis.ai/models/releases/comparisons/claude-sonnet-5-5-vs-claude-opus-5-5). This conflicts with an earlier table from the same source reported by [Lindy](https://www.lindy.ai/blog/sonnet-5-5-vs-opus-5-5) (for example Sonnet medium 41 at $0.48, Max 56 at $5.46; last updated Oct 14, 2026). The live page labels its rows "with fallback", which may explain the difference; I could not confirm that.
- The New Stack ran three coding tasks at max effort, five runs per model, with failed attempts counted: Sonnet passed 15/15 at $14.09, Opus 13/15 at $22.07. Both Opus misses spent all 128,000 output tokens on thinking with no answer. — reported by [Lindy](https://www.lindy.ai/blog/sonnet-5-5-vs-opus-5-5). The [original](https://thenewstack.io/claude-sonnet-5-5-vs-opus-5-5/) body would not load; its headline says 42% cheaper, while these totals work out to about 36%.
- Sonnet 5.5 scores lower at Max than at Xhigh on FrontierCode because subagent spawning caused timeouts or out-of-scope edits in two cases. — [Sonnet 5.5 page](https://www.anthropic.com/claude-sonnet-5-5)
- Moving to `high` effort adds about 20K thinking tokens (about $0.40 on Opus 5.5), about the same as one ten-turn retry loop at 100K cached context. A 44-ticket internal benchmark moving from Opus 4.8 to Opus 5.5 at low effort cut cost about 18%. — [What a task costs on Opus 5.5](https://claude.dev/blog/what-a-task-costs-on-opus-5-5/)

**Reviewer evidence**
- CodeRabbit on 13 known-bug cases: recall was Sonnet 5.5 46.2%, Opus 5.5 Standard 61.5%, Opus 5.5 Max 76.9%. Actionable precision was 41.2%, 66.7% and 52.0%. Sonnet cost about $0.47 per review; Opus cost was not reported. They are moving simple and moderate reviews to Sonnet and say Opus is "worth its extra tokens" on high-risk changes. — [CodeRabbit](https://www.coderabbit.ai/blog/sonnet-5-5-model-review) (small sample)

**Classification and subagent evidence**
- Anthropic recommends Haiku 5.5 for summaries, compaction, classification and narrowly scoped subagents, and says Sonnet and Opus "remain better choices for complex agentic coding". Haiku 5.5 scored 39.2% on Terminal-Bench 4.0 vs 70.6% for Sonnet 5.5. The page has no formal classification benchmark, only customer reports. — [Haiku 5.5 page](https://www.anthropic.com/claude-haiku-5-5)
- Artificial Analysis reportedly scores Haiku 5.5 at 34 for $0.05 per task at medium effort. — reported by [Beam](https://beam.ai/agentic-insights/claude-haiku-5-5-subagents) (secondary, not checked at source)
- Rates are five times higher above 100K tokens and reportedly apply to the whole request. Anthropic's tokenizer note says only "slightly more tokens per task"; Beam reports about 30% more than Haiku 4.5. — [Haiku 5.5 page](https://www.anthropic.com/claude-haiku-5-5); [Beam](https://beam.ai/agentic-insights/claude-haiku-5-5-subagents)
- The costs guide says Sonnet handles most coding and to reserve Opus for complex reasoning, and that agent teams in plan mode use about 7x the tokens. — [Costs](https://code.claude.com/docs/en/costs)

### Inferences
- **Builder:** default to Sonnet 5.5 at `medium`, move to `high` on stall, then escalate to Opus 5.5 in a fresh session after a failed attempt. Vendor coding scores are close while token prices differ by 2x, but the benchmarks disagree on the winner, so this is a starting policy.
- **Avoid `max` in unattended runs.** Both the failure examples above came from max or heavy subagent spawning, and Artificial Analysis shows cost rising about 2.4x from Xhigh to Max on Sonnet for a small score gain. Set `--max-budget-usd` with headroom.
- **Reviewer:** use Sonnet 5.5 for routine diffs and Opus 5.5 for high-risk changes. Pipe the diff into a new session rather than resuming the builder's context.
- **Classifier:** Haiku 5.5 with `--tools ""`, `--json-schema` and a prompt under 100K. In the test a call with this prefix cost about $0.0002 warm and $0.0007 cold (without `--json-schema`).
- **The April post's rule needs updating.** It says that at 100K context, switching from Opus to Haiku costs more than staying. At current list prices, reading 100K on Opus 5.5 is $0.02, against a 5-minute write of $0.25 on Sonnet 5.5 and $0.0625 on Haiku 5.5 above 100K, so the rule holds. On Haiku 5.5 just below 100K, the write is $0.0125, so on input alone it no longer holds (my arithmetic, ignoring tokenizer differences).
- **Measure cost per finished task yourself.** Log `total_cost_usd`, `modelUsage` and pass or fail by step, model and effort, counting failed attempts toward the eventual success. That data would decide routing better than any source here.

### Gaps
- No independent benchmark found that reports cost per completed task for builder, reviewer or classifier steps under Claude Code 2.1.x.
- No Opus cost per review, and no formal Haiku 5.5 classification accuracy study.
- Effort settings behind the Terminal-Bench and CursorBench Sonnet scores are not fully stated.
- Beam says Anthropic's docs do not state whether cached tokens count toward the 100K Haiku threshold. I did not confirm this against the pricing page.

## Does ordering prompts stable-first matter over stdin?

### Takeaway
Not for a single stdin prompt. In the test, stable-first gave no more cross-run reuse than volatile-first, because the prompt is cached as a whole, so move shared stable text to `--append-system-prompt-file`.

### Cited Findings
- Writes happen only at breakpoints, and the guidance is to put them on the last block that is identical across requests. — [API prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- Claude Code orders requests stable-first itself: system prompt and tools, then project context, then conversation. — [Prompt caching in Claude Code](https://code.claude.com/docs/en/prompt-caching)
- `cat file | claude -p "query"` is documented, and piped stdin is capped at 10MB. I found no statement of how stdin and the argument combine. — [CLI reference](https://code.claude.com/docs/en/cli-reference); [Headless](https://code.claude.com/docs/en/headless)
- Local test: with both given, the model reported the argument text first and stdin second, in all 7 runs. This is model-reported, not seen in a raw request.
- Local test, with about 10K stable tokens (`--tools ""`):

| Placement | First run read / write | Next run read / write | Next run cost |
|---|---|---|---|
| stdin, stable first, different tail | 649 / 13,861 | 3,104 / 11,408 | $0.00231 |
| stdin, volatile first, different head | 3,104 / 11,407 | 3,104 / 11,403 | $0.00246 |
| stdin, exactly identical text | n/a | 13,654 / 855 | $0.00031 |
| `--append-system-prompt-file` + different stdin | 658 / 13,861 | 13,474 / 1,045 | $0.00035 |

### Inferences
- Across sessions, about 7x cheaper in this test: put specs, conventions and schemas in `--append-system-prompt-file` (or CLAUDE.md) and send only the task over stdin.
- Inside one session, order within the first prompt should not matter for later turns, since the whole message is already in the cached prefix.
- Keep stable-first ordering anyway for readability, but do not expect savings from it. With `cat spec | claude -p "task"` the varying argument also comes first, so that form cannot share the spec.

### Gaps
- Not tested: `--input-format stream-json` with several content blocks, which could give block-level hits. I found no doc saying whether the CLI places a cache breakpoint between them.
- Tested only on Haiku with a subscription. The mechanism should be the same across models, but I did not confirm that.
