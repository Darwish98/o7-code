# Shrink the prefix before routing models

The biggest saving in a headless plan is what each spawned agent loads before it does any work: an explicit `--tools` list cut one request from about 34k to about 9k tokens in a local test. That prefix is written to cache on every spawn and re-read on every turn, so it multiplies across a plan. Next come stable text in `--append-system-prompt-file`, Sonnet 5.5 as the default builder with Opus 5.5 for hard or high-risk work, a short handoff note in place of a transcript, and filtered test output. Skills are already on-demand and cost little until invoked. Fresh sessions per task cost more in tokens than batching (10-34% in the one direct experiment), but they isolate retries and keep reviewers unanchored, so they remain the sensible default for unrelated tasks. The evidence is thin: no independent benchmark reports cost per finished task for any of these techniques under Claude Code, so the numbers below set a starting policy that your own logs must confirm. "Local test" throughout means runs on one machine on 2026-11-01 (CLI 2.1.310, Haiku, subscription auth, usually one or two runs per setup), so the token counts are specific to that machine.

## An explicit tool list removes about 25k tokens per spawn

Local ablation of a single "Reply with OK" request shows where the startup cost sits. On a machine with many plugins, tools dwarf everything else, and account-gated tools can add load without warning, which makes an allow-list safer than a deny-list.

| Flags (cumulative) | Tokens | Change |
|---|---:|---:|
| `claude -p` | 41,785 | |
| `--strict-mcp-config` | 39,102 | -2,683 |
| `--disable-slash-commands` | 34,221 | -4,881 |
| `--tools "Bash,Read,Edit,Write,Grep"` | 8,755 | -25,466 |

**At Sonnet 5.5 rates, that 25k cut saves about $0.14 on a 30-turn task** (my arithmetic: one 5-minute write plus 29 cached reads, using [list prices](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) and Haiku's token counts). Replacing the system prompt saves only about 3k more and drops built-in guidance, so leave it alone. The cleaner option, `--bare`, is [recommended for scripted calls and slated to become the `-p` default, but it needs an API key](https://code.claude.com/docs/en/headless) because it never reads OAuth. Subscription-driven orchestrators need the flag stack instead.

A sensible starting spawn looks like this, with the budget value as a placeholder:

```bash
claude -p --model sonnet --effort medium \
  --tools "Bash,Read,Edit,Write,Grep,ToolSearch" \
  --strict-mcp-config --disable-slash-commands \
  --exclude-dynamic-system-prompt-sections \
  --append-system-prompt-file conventions.md \
  --max-budget-usd 5 --output-format json < task.md
```

**MCP has one trap: leaving `ToolSearch` out of `--tools` [silently loads every schema upfront](https://code.claude.com/docs/en/mcp).** A synthetic 30-tool server added 952 tokens with it and 6,688 without, and listing `ToolSearch` with no server attached cost nothing, so always include it (local test). The test server had no real server instructions, so real servers cost more. The docs still [prefer CLIs such as `gh`](https://code.claude.com/docs/en/costs), which add no per-tool listing.

**Skills cost about 75 tokens each per request, not their full text.** [Only names and descriptions load until a skill is invoked](https://code.claude.com/docs/en/skills), and a 10-skill plugin added about 750 tokens in the local test, which contradicts [one audit's claim](https://aiweekly.co/alerts/claude-code-skills-waste-23k-tokens-per-session) that full bodies load at startup. Three details matter in practice. An invoked body [stays for the rest of the session](https://code.claude.com/docs/en/skills), so a skill suits work one task needs, not reference material every task reads. `skillOverrides` [does not reach plugin skills](https://code.claude.com/docs/en/skills), so the working controls are `--disable-slash-commands` or a per-role `--plugin-dir` with `--setting-sources ""`; check the latter still loads the project instructions you want, since CLAUDE.md was not measured. A skill's `model` frontmatter [counts as a model switch](https://code.claude.com/docs/en/prompt-caching) and misses the cache. Keep CLAUDE.md [under 200 lines and move workflow detail into skills](https://code.claude.com/docs/en/costs).

## Stable text belongs in the system prompt, not over stdin

Caching needs no setup in `-p`, but it [matches an exact prefix, with no per-file caching](https://code.claude.com/docs/en/prompt-caching), and reads are far cheaper than writes: 0.05x input on Opus and Sonnet 5.5 against [1.25x for a 5-minute write and 2x for a 1-hour write](https://platform.claude.com/docs/en/build-with-claude/prompt-caching). That makes a write 25-40x the price of a read, so raw token totals mislead.

**Ordering a stdin prompt stable-first gave no cross-run reuse in the local test, because the prompt behaves as one block.** With about 10k stable tokens, the next run cost $0.0023 stable-first and $0.0025 volatile-first, against $0.00035 with the same text in `--append-system-prompt-file`, roughly 7x cheaper. Send only the task over stdin.

The common cache breakers are [a model change, including `opusplan`, fallback and skill frontmatter; a different directory; compaction; and a CLI upgrade](https://code.claude.com/docs/en/prompt-caching). Pin the CLI with `DISABLE_AUTOUPDATER=1` during a batch. Worktrees need care, because the docs call the cache "effectively scoped to one machine and directory". The local test was less bleak: a second directory still read 26k of about 49k tokens, rising to 38k with `--exclude-dynamic-system-prompt-sections` and a shared append file, which [moves the dynamic text to a user message at the cost of slightly less weight](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts). Those runs used non-git scratch directories and ran once, and real worktrees and the [git status snapshot effect](https://code.claude.com/docs/en/prompt-caching) remain untested, so check `cache_creation_input_tokens` on each task's first request.

TTL [defaults to 1 hour on subscriptions and 5 minutes on API keys, with subagents, compaction and forks at 5 minutes either way](https://code.claude.com/docs/en/prompt-caching). On API keys, the [multipliers](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) favour 1 hour when one reuse falls after 5 minutes (2.05x against 2.5x), and favour 5 minutes when all reuse falls inside that window (1.30x against 2.05x). A session idle past its TTL, such as one waiting on human review, reprocesses everything when resumed, so start fresh from a handoff instead.

## Route models between sessions and effort within them

Set `--model` per step and start a new session when it changes. [Effort changes keep the cache on the 5.5 models with an API key or subscription](https://code.claude.com/docs/en/prompt-caching) (local test agreed), though not on Bedrock or Google Cloud, so effort can vary inside a session. A stray [`CLAUDE_CODE_EFFORT_LEVEL` overrides `--effort`](https://code.claude.com/docs/en/model-config), and `--fallback-model` [only covers overload and outages](https://code.claude.com/docs/en/model-config), so it is not a routing tool.

| Step | Starting choice | Evidence |
|---|---|---|
| Builder | Sonnet 5.5 at `medium`, then `high` on a stall, then Opus 5.5 in a fresh session after a failure | [Vendor scores split](https://www.anthropic.com/claude-sonnet-5-5): Terminal-Bench 70.6% vs 66.4%, CursorBench 55.5% vs 57.8%, at [half the price](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) |
| Reviewer | Sonnet 5.5 for routine diffs, Opus 5.5 for high-risk | [CodeRabbit, 13 cases](https://www.coderabbit.ai/blog/sonnet-5-5-model-review): recall 46.2% vs 61.5% (Standard) and 76.9% (Max) |
| Classifier | Haiku 5.5 with `--tools ""` and `--json-schema`, under 100k tokens | [Anthropic recommends it for narrow work](https://www.anthropic.com/claude-haiku-5-5), but with no formal classification benchmark; [rates are 5x higher above 100k](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) |

**Avoid `max` effort in unattended runs.** In a secondhand report of a small test, [Sonnet passed 15/15 at $14.09 and Opus 13/15 at $22.07, with both Opus misses spending all 128,000 output tokens on thinking](https://www.lindy.ai/blog/sonnet-5-5-vs-opus-5-5). Anthropic also reports [Sonnet scoring lower at Max than Xhigh because subagent spawning caused timeouts and out-of-scope edits](https://www.anthropic.com/claude-sonnet-5-5).

Log `total_cost_usd`, `modelUsage` and pass or fail by step, model and effort, counting failed attempts toward the eventual success. Three accounting traps apply: [`total_cost_usd` is already cumulative on resume, and `usage` excludes subagents](https://code.claude.com/docs/en/agent-sdk/cost-tracking), while [`--max-budget-usd` ignores restored totals and spend can pass it](https://code.claude.com/docs/en/cli-reference).

## Default to fresh sessions, with a six-part handoff

The only direct experiment is small and unreviewed: 12 tasks, six runs per policy. [Resetting after every task cost $2.17, 33.5% above the $1.62 minimum at every 3 tasks, and one long session cost 9.7% above it](https://hackernoon.com/an-experimental-comparison-of-six-ai-agent-session-reset-policies). The "3" was picked after the runs and tells you nothing about quality, so do not copy it. The premium comes from re-writing the startup prefix, which is one more reason to shrink it first (inferred, not measured).

Take the premium for unrelated tasks, parallel work and anything that may need retrying or discarding. Keep one session only for consecutive, tightly coupled tasks in one directory, where the later task reads what the earlier one read. Reviewers should start clean: [Cognition reports its loop works best when the reviewer sees only the diff](https://cognition.com/blog/multi-agents-working) (vendor claim).

No study compares handoff formats by tokens per finished task, so this synthesis is untested and its "few hundred tokens" target is a suggestion. It combines [Anthropic's harness of JSON feature list, progress file, commits and `init.sh`](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) with [Factory's sections](https://factory.com/news/evaluating-compression). Factory's evaluation scored its own method highest, and found **file tracking the weakest dimension for every summarizer (2.19-2.45 out of 5)**, so generate that part in the orchestrator.

| Item | Source |
|---|---|
| Task id and status | Plan state the agent cannot freely rewrite |
| Commit SHA and `git diff --stat` | Orchestrator, not model recall |
| Decisions and changed interfaces, with reasons | Agent; dependent tasks only |
| Known failures and approaches that failed | Agent; dependent tasks only |
| Verify command and result | Orchestrator |
| Paths and transcript location | Orchestrator; pointers rather than content |

If later tasks re-read the same files or undo decisions, the note is too thin. Cognition's [earlier argument for sharing full traces](https://cognition.com/blog/dont-build-multi-agents) is the counterview, and it applies most to tasks with heavy implicit design decisions; continue or fork the session there.

## Filter logs before the limit and send subagents only on big reads

**A failing command's output is [cut to a 10,000-character head-and-tail excerpt with no file path](https://code.claude.com/docs/en/tools-reference), which can remove the failure itself.** In a local test with a synthetic 23k-character log, the raw failing run gave a wrong answer, while a `PreToolUse` grep rewrite answered correctly. On the passing run, the rewrite cut peak context from 18,292 to 8,492 tokens. A `PostToolUse` filter failed on a 300k-character log, because it [received output already truncated](https://code.claude.com/docs/en/hooks) and reported that the command printed nothing. Rewrite the command before it runs, tee the full log to a file and return its path. Preserve the real exit status too: the [docs' `grep | head` example](https://code.claude.com/docs/en/costs) returns the status of `head`. The third-party RTK proxy [claims 60-90%](https://code.morphllm.com/rtk-ai/rtk/raw/branch/master/README.md), but [only intercepts Bash, and one issue estimates about 25%](https://github.com/rtk-ai/rtk/issues/538).

Inside long tasks, prefer `/clear` or a handoff when continuity is unnecessary, since [`/clear` is free while `/compact` reads what it summarizes](https://code.claude.com/docs/en/costs). Copilot traces, a different harness, reportedly show [compaction dropping cache hit rate by a median 66 points](https://codex.danielvaughan.com/2026/09/01/agentic-coding-wild-github-copilot-production-traces-kv-cache-codex-cli/) (secondary source). Treat Anthropic's [84% reduction from clearing tool results](https://claude.com/blog/context-management) as a web-search result over 100 turns, not a coding one. Repo maps remain an experiment, since the available figures are [per-read](https://docs.rs/crate/gitsem/0.5.0/source/BENCHMARKS.md) rather than per-task.

Subagents pay when [tens of thousands of tokens of exploration return as 1,000-2,000](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents), the parent has many calls left, and a cheaper model can do the reading. They lose on small reads, when the parent re-reads the files anyway, or near the end of a task (my reasoning, no measured threshold), because a subagent's [first request does not read the parent's cache, while a fork does](https://code.claude.com/docs/en/prompt-caching). Keep writes single-threaded, as [Cognition's experience with read-only subagents suggests](https://cognition.com/blog/multi-agents-working). [Agent teams in plan mode use about 7x the tokens](https://code.claude.com/docs/en/costs). The `Agent` tool definition alone cost about 2,200 tokens locally, so drop it from roles that do not delegate.

## Conclusion

The token-saving question is mostly a prefix-engineering and logging question, not a model-choice one. Because a smaller prefix also lowers the premium for fresh sessions, the two main levers reinforce each other: trimming makes the safer isolation policy cheaper. Spawn configuration is therefore the first thing to fix in an orchestrator, though the effect of removing tools on task quality was not measured, so watch for it when you tighten each role's list.

The next useful result is one you can generate yourself: tokens per merged task, split by cache write, cache read, output and subagent, with retries included. None of the sources here report that. A week of those logs across your own plans would settle the open choices here (reset cadence, Sonnet versus Opus, clearing and repo maps) better than any source cited above.
