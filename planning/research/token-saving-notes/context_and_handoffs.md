# Context scoping and handoffs between tasks for coding agents (as of 2026-11-01)

Evidence labels: **[Independent]** third-party measurement; **[Solo]** one practitioner, not peer-reviewed; **[Vendor]** claim by a company about its own product or platform; **[Docs]** vendor documentation of how a mechanism works (more reliable than a vendor benefit claim).

## One long session across tasks versus a fresh session per task: what is the measured cost and quality difference? When does each win?

### Takeaway
There is little controlled evidence. The only direct experiment found is small and unreviewed: strict one-task-per-session cost about 34% more than the cheapest policy, which reset every 3 tasks, and one session for all 12 tasks cost about 10% more. The cost is driven by cache writes versus cache reads, so the answer depends on stable prefix size, cache lifetime and how related the tasks are, not on a universal rule.

### Cited Findings
- **Direct experiment [Solo]:** 12 coding tasks, claude-sonnet-5 in Claude Code, policies of a new session every 1, 2, 3, 4 or 6 tasks or a single session, 6 runs per policy. Cost was modeled from real token counts at list price. — [HackerNoon](https://hackernoon.com/an-experimental-comparison-of-six-ai-agent-session-reset-policies)
  - Reset after every task: $2.17 per run, 33.5% above the minimum (p = 0.002; 0.011 after Holm correction).
  - Reset every 3 tasks: $1.62 per run, the cheapest, with a plateau from 3 to 6 tasks per session.
  - One session for all 12: 9.7% above the minimum, not significant after correction.
- **Mechanism in the same experiment [Solo]:** cache writes fell from about 253k to 88k tokens as sessions lengthened, while context per call rose from about 38k to 71k tokens. — [HackerNoon](https://hackernoon.com/an-experimental-comparison-of-six-ai-agent-session-reset-policies)
- **Quality in the same experiment [Solo]:** all tests passed in all runs, but the agent wrote its own tests and every-task runs wrote more of them, so some extra cost may be extra work. The "3 tasks" comparison point was chosen after the runs, and it is not peer-reviewed. No quality difference can be concluded. — [HackerNoon](https://hackernoon.com/an-experimental-comparison-of-six-ai-agent-session-reset-policies)
- **Where the money goes [Solo]:** the same author's log study of 722 sessions and 150,902 calls put over 85% of modeled cost in cache reads plus writes. — [HackerNoon](https://hackernoon.com/an-experimental-comparison-of-six-ai-agent-session-reset-policies)
- **Production traces [Independent, though Microsoft studying GitHub Copilot]:** within-turn cache hit rate is about 90%, falling to about 55% across turn boundaries, and hit rates are "drastically invalidated" by model switches and compaction. — [Liu et al., arXiv:2608.00101](https://arxiv.org/abs/2608.00101)
- **Detail from a secondary write-up of that paper (not checked against the full text):** median per-call prompt 68K versus median completion 247 tokens; hit rate 0-5% after more than 10 minutes idle; 8% after a model switch; compaction drops hit rate by a median 66.1 points; compacted sessions are 7.8% of sessions but 44.2% of prompt tokens; prompts are 48% history, 28% tool messages, 14% system prompt, 10% repo instructions. — [Vaughan](https://codex.danielvaughan.com/2026/09/01/agentic-coding-wild-github-copilot-production-traces-kv-cache-codex-cli/). Discrepancy: this write-up gives 44.9T prompt tokens and 760.5M calls; the abstract gives 95T total tokens and 761M calls. These may measure different things, unresolved.
- **Vendor guidance [Docs]:** clear between unrelated tasks; "long sessions that were never cleared" and Opus left as default are named as the usual causes of unexpectedly high spend; `/clear` costs nothing while `/compact` reads what it summarizes. — [Claude Code costs](https://code.claude.com/docs/en/costs)
- **Cache scope, directly relevant to orchestrators [Docs]:** sessions in different directories build different prefixes and miss each other's cache. Parallel sessions in the same directory can share. Sequential sessions share the prefix only when the git status snapshot at startup matches. — [Claude Code prompt caching](https://code.claude.com/docs/en/prompt-caching.md)
- **Cache lifetime [Docs]:** default main-conversation lifetime is 1 hour within a subscription plan's usage and 5 minutes on API key, cloud provider or usage credits; `promptCacheTtl` overrides it. A first message after the lifetime reprocesses the full context. — [Claude Code prompt caching](https://code.claude.com/docs/en/prompt-caching.md)
- **Pricing ratio [Solo, quoting list price]:** for Sonnet 4.6, cache read is 10% of base input, 5-minute write 125%, 1-hour write 200%. — [dev.to](https://dev.to/recca0120/does-a-long-claude-code-session-waste-tokens-a-cost-model-most-people-get-wrong-20f7)
- **Modeled carrying cost [Solo, arithmetic not measurement]:** 30K of stale cached context costs about $0.009 per turn, so carrying irrelevant history is cheap per turn but compounds with call count. — [dev.to](https://dev.to/recca0120/does-a-long-claude-code-session-waste-tokens-a-cost-model-most-people-get-wrong-20f7)
- **Reviewer fresh-context result [Vendor]:** Cognition reports its review loop works best when the reviewer starts with clean context and sees only the diff, avoiding anchoring on the coder's reasoning; about 2 bugs found per Devin-written PR, roughly 58% severe. — [Cognition](https://cognition.com/blog/multi-agents-working)
- **Long-running work via fresh sessions [Vendor]:** Anthropic's harness runs one feature per fresh session and calls that incremental approach critical to stopping one-shot attempts and premature "done" claims. It gives no token or cost comparison. — [Anthropic](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

### Inferences
- Do not hard-code either policy. Good default: group closely related consecutive tasks (same subsystem, later task reads what the earlier one read) into one session and reset at unrelated boundaries. The "every 3 tasks" number should not be copied; it reflects one setup.
- Fresh-per-task has non-token reasons that can outweigh a 10-30% token premium: retries and parallelism are isolated, a failed task can be discarded, and the review stays unanchored. The token premium is only measured for sequential tasks.
- The premium for fresh sessions is roughly the startup prefix times the write price, so shrinking that prefix (CLAUDE.md, tools, skills) directly moves the break-even toward fresh sessions. This follows from the cited mechanism and was not measured directly.
- Orchestrators using one git worktree per task should expect no cross-task cache sharing by default, since each worktree is a different directory. Commits between sequential tasks may also change the git snapshot. Check the Agent SDK guidance on [improving caching across machines](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts.md#improve-prompt-caching-across-users-and-machines) (linked from the docs, page not read here) and measure `cache_creation_input_tokens` on each task's first request.
- Avoid idle gaps longer than the cache lifetime in a long session, for example waiting on human review. Starting fresh with a handoff is likely cheaper than resuming a large cold context.

### Gaps
- No peer-reviewed or replicated comparison of fresh versus long sessions on merged-task quality was found.
- No published measurement of reset policy under parallel execution or with worktrees was found.
- A search summary cited a 2026 study of eight frontier models on SWE-bench Verified (4.17M tokens per task, up to 30x variance on the same task). The primary was not located, so treat it as unverified. Such variance would mean small savings need many runs to detect.

## What should a handoff between tasks contain instead of a full transcript? Any published formats or results?

### Takeaway
No study was found that compares handoff formats by tokens per finished task. The best-supported pattern is durable repo state plus a small structured note: goal, files changed, decisions, next steps, how to verify. File lists deserve special handling, because every summarizer tested was weakest at tracking them.

### Cited Findings
- **Published format [Vendor, no token numbers]:** Anthropic's long-running harness hands off through a JSON feature list where agents may only flip `passes` (JSON chosen because the model is less likely to overwrite it wrongly than Markdown), `claude-progress.txt`, descriptive git commits, and `init.sh`. Each session starts by reading these and running a basic end-to-end test to catch bugs left behind, and ends with a commit and progress update. — [Anthropic](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- **Compaction evaluation [Vendor, Factory's own method won]:** probes over hundreds of compression points in 36,611 messages from production coding sessions, judged by GPT-5.2 on a 0-5 scale. Overall scores: Factory 3.70, Anthropic 3.44, OpenAI 3.35; compression 98.6%, 98.7%, 99.3%. Artifact trail was weakest for all (2.19-2.45). Factory's sections: session intent, file changes, decisions, next steps. — [Factory](https://factory.com/news/evaluating-compression)
- **Limits of that evaluation:** no confidence intervals or human-rater agreement are reported, Factory summaries came from production while others came via API, and scores are not linked to task success. The source itself is the vendor, so these limits come from reading its method. — [Factory](https://factory.com/news/evaluating-compression)
- Conflicting scores exist on mirrors (4.8 / 3.9 / 3.2), but the primary post gives 3.70 / 3.44 / 3.35, so use the primary. — [Factory](https://factory.com/news/evaluating-compression)
- **Vendor claim that lost detail is costly:** Factory argues lost details force re-fetching, so total task tokens matter more than per-request compression. — [Factory](https://factory.com/news/evaluating-compression)
- **What Claude Code keeps on compaction [Vendor]:** architectural decisions, unresolved bugs and implementation details are kept, redundant tool outputs are dropped, and the five most recently accessed files are re-attached. — [Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- **Counterview [Vendor, June 2025, no benchmarks]:** Cognition argued to "share full agent traces, not just individual messages" because actions carry implicit decisions, with subagents otherwise making conflicting assumptions. — [Cognition 2025](https://cognition.com/blog/dont-build-multi-agents)
- **Its 2026 refinement [Vendor]:** forking a primary's full context to an adviser was a reasonable 80/20 approach, and transferring context without overwhelming the receiver remains an open problem. — [Cognition 2026](https://cognition.com/blog/multi-agents-working)
- **Skeptical design guidance [Independent book-length paper, evidence not fully read]:** section titles include "Restart from the current specification" and "Let observed failures determine what compaction preserves"; figures note that material removed by in-place rewrite cannot be restored. — [Jarmak, arXiv:2608.13867](https://arxiv.org/html/2608.13867)

### Inferences
Suggested handoff, to be tested; this is a synthesis, not a published standard. Aim for a few hundred tokens:
1. Task id and status, from plan state the agent cannot rewrite freely (JSON-style, per Anthropic).
2. Commit SHA and `git diff --stat`, generated by the orchestrator rather than recalled by the model, since artifact trail is the weakest summary dimension.
3. Decisions that a later task must respect and why, including public interfaces changed. This addresses Cognition's implicit-decisions concern at low cost.
4. Known failures, unfinished items and things tried that failed.
5. Exact verify command and its result.
6. Pointers rather than content: file paths and the location of the full transcript so the next agent can fetch more if needed.

Also:
- Only pass items 3 and 4 to tasks that depend on the earlier task. Unrelated tasks need only the spec and current repo state.
- Measure the handoff by re-fetching: if next tasks re-read the same files or undo decisions, the note is too thin.
- Dependent tasks with heavy implicit decisions (same module, shared design) are the case for continuing the session or forking, rather than handing off.

### Gaps
- No published A/B test of handoff content (summary versus diff stat versus transcript) against tokens per finished task or task success was found.
- No published target size for a task handoff was found. "A few hundred tokens" is my suggestion.
- The relevant body chapters (14, 15) of Jarmak's paper were not read; only structure and captions. A search snippet indicates it says evidence does not establish an expected token reduction or success gain from compaction for coding agents; verify before quoting.

## How much do these matter: own spec only, limiting tools, compaction, clearing old tool results, repository maps, subagents for reading-heavy work? When do subagents cost more than they save?

### Takeaway
Ranked by strength of evidence and action value: keep the startup prefix small and scope the task; filter tool output; clear old tool results rather than summarizing where possible; use read-only subagents only when exploration output far exceeds their overhead. Repository-map savings are mostly unproven in end-to-end runs. Parallel writers and broad fan-out are the clearest ways to spend more.

### Cited Findings
**Own spec only**
- Vague requests trigger broad scanning, while specific requests with a named file and function minimize reads [Vendor guidance, no number]. — [Claude Code costs](https://code.claude.com/docs/en/costs)
- Everything in a teammate's spawn prompt adds to its context from the start; it loads CLAUDE.md, MCP servers and skills anyway [Docs]. — [Claude Code costs](https://code.claude.com/docs/en/costs)
- Repo instructions were about 10% and system prompts about 14% of prompts in Copilot traces (secondary source). — [Vaughan](https://codex.danielvaughan.com/2026/09/01/agentic-coding-wild-github-copilot-production-traces-kv-cache-codex-cli/)

**Limiting tools and startup context**
- MCP tool definitions are deferred by default, so only names and server instructions load until used. CLIs such as `gh` remain more context-efficient as they add no per-tool listing. Keep CLAUDE.md under 200 lines and move workflow detail to on-demand skills [Docs]. — [Claude Code costs](https://code.claude.com/docs/en/costs)
- Tool definitions sit at the top of the prefix; with tool search off, changing them invalidates everything. With tool search on, the first request's list holds for the conversation [Docs]. — [Claude Code prompt caching](https://code.claude.com/docs/en/prompt-caching.md)
- `/usage` can show rows such as a CLAUDE.md costing tokens on each request, and attributes usage to subagents, skills, plugins and MCP servers [Docs]. — [Claude Code costs](https://code.claude.com/docs/en/costs)

**Filtering tool output**
- A hook that greps a 10,000-line log for errors can cut context from tens of thousands of tokens to hundreds [Vendor example, not a benchmark]. — [Claude Code costs](https://code.claude.com/docs/en/costs)
- Code intelligence plugins can replace a grep plus several file reads with one go-to-definition [Vendor claim, no number]. — [Claude Code costs](https://code.claude.com/docs/en/costs)

**Clearing old tool results**
- Anthropic reports 84% lower token consumption in a 100-turn web search evaluation, and completion of workflows that otherwise failed from context exhaustion. Separately, in an internal agentic search evaluation, 29% better performance with context editing and 39% with memory added [Vendor; search workload, not coding; set size and baseline not given]. — [Anthropic](https://claude.com/blog/context-management)
- Anthropic calls clearing "one of the safest" light forms of compaction, since deep tool results are rarely needed again [Vendor]. — [Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Clearing and compaction both count as cache rebuilds in Claude Code [Docs]. — [Claude Code costs](https://code.claude.com/docs/en/costs)

**Compaction**
- `/compact` is cheap with a warm cache and most costly on an old resumed session, when history is reprocessed uncached. Docs advise compacting at natural breaks and using `/rewind` to abandon a path, which returns to an already cached prefix [Docs]. — [Claude Code prompt caching](https://code.claude.com/docs/en/prompt-caching.md)
- `/clear` costs nothing; prefer it when continuity is not needed [Docs]. — [Claude Code costs](https://code.claude.com/docs/en/costs)
- Copilot traces (secondary source): compaction drops cache hit by a median 66.1 points, and 34.3% of events wipe out 90% or more of the existing cache. — [Vaughan](https://codex.danielvaughan.com/2026/09/01/agentic-coding-wild-github-copilot-production-traces-kv-cache-codex-cli/)

**Repository maps**
- Aider's own write-up describes the map as AST and call-graph analysis tailored to the chat, and gives no token-saving figure in what I saw. — [Aider](https://aider.chat/2024/05/22/swe-bench-lite.html)
- A competitor's benchmark reports 83% recall for Aider at a 4K budget and 90% at 8K on httpx, weaker results elsewhere, and 0-3% on Go, Java, Rust and C# [Vendor-like: tool author benchmarking a rival; treat cautiously]. — [Contextception benchmarks](https://gh.ali360.cloudns.ch/kehoej/contextception/blob/main/benchmarks)
- Another tool reports 86.4% token savings for signatures over raw reads on one repo [Tool author; per-read, not per-task]. — [gitsem](https://docs.rs/crate/gitsem/0.5.0/source/BENCHMARKS.md)
- An unreviewed post argues that single-call savings overstate multi-turn results. — [Reddit snapshot](https://reddit.sentinel-team.org/posts/1sklhug/snapshots/2026-04-18T01%3A10%3A06.838236Z)

**Subagents**
- A subagent may use "tens of thousands of tokens or more" exploring and return "often 1,000-2,000 tokens" [Vendor]. — [Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- A subagent's first request does not read the parent's cache and its default cache lifetime is 5 minutes; a fork inherits the parent's context and reads its cache; workflow fan-outs of same-prefix agents hold all but the first for up to 5 seconds so they can read the first agent's prefix [Docs]. — [Claude Code prompt caching](https://code.claude.com/docs/en/prompt-caching.md)
- A subagent's requests still draw on usage; pick a smaller model for simple ones [Docs]. — [Claude Code costs](https://code.claude.com/docs/en/costs)
- Agent teams use about 7x more tokens than standard sessions when teammates run in plan mode, and usage is roughly proportional to team size [Docs/Vendor]. — [Claude Code costs](https://code.claude.com/docs/en/costs)
- Multi-agent research used about 15x chat tokens versus about 4x for a single agent, and beat single-agent Opus 4 by 90.2% on an internal research eval. Anthropic also says most coding tasks have fewer truly parallelizable parts than research [Vendor, 2025]. — [Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)
- Cognition: read-only subagents such as code search are the most common working setup, writes should stay single-threaded, parallel-writer swarms still see little adoption, and children do not report back or share state by default [Vendor, April 2026]. — [Cognition 2026](https://cognition.com/blog/multi-agents-working)
- A June 2026 paper is reported as finding automatic multi-agent designs added 4.3-6.0 points at 1.9-2.5x cost, on a financial reasoning benchmark rather than coding (secondary source, primary not read). — [Vaughan](https://codex.danielvaughan.com/2026/07/03/illusion-multi-agent-advantage-codex-cli-subagent-decision-framework-single-agent-cot-sc/)

### Inferences
Practical order for an orchestrator:
1. **Measure first:** tokens per merged task, split into cache write, cache read, output and subagent, plus retries. Raw tokens mislead because price differs about 12-20x between writes and reads (calculated from the list-price ratios cited above).
2. **Trim the prefix:** CLAUDE.md, MCP servers and skills are paid on every call of every task, so they multiply across a plan.
3. **Pass one task's spec with exact files and a verify command,** not the whole plan.
4. **Filter verbose commands:** tests, builds and logs return failures only.
5. **Reset or `/clear` at unrelated boundaries; compact only when continuity is needed and at a task boundary;** do not compact a cold session if a handoff note can replace it.
6. **Enable tool result clearing for long tasks, but test it on coding.** The 84% figure is from web search over 100 turns; a coding task with few turns or often re-read files will save much less, and re-fetching gives some back.
7. **Treat repo maps as an experiment,** on end-to-end cost, not per-call savings.

Subagents cost more than they save when (my reasoning from the mechanics above, not a measured threshold):
- The read is small. The subagent pays its own startup prefix uncached by the parent, so a read of a few files costs less inline than a fresh system prompt, tools and CLAUDE.md plus the summary.
- The parent will need the detail anyway and re-reads those files after the summary, paying twice.
- Few turns remain in the parent. The saving is the avoided history times remaining parent calls at the cache read rate; near the end of a task there is little to save.
- Gaps between subagent calls exceed 5 minutes, or each subagent has a unique prefix, so nothing is reused.
- Work is fanned out to many agents on the same model tier for tightly coupled edits, which risks conflicts and rework as well as multiplied tokens.

Subagents are likely to save when output is large relative to the summary (Anthropic's tens of thousands to 1-2k ratio), the parent has many calls left, and a cheaper model can do the reading. A rough check: inline cost is about tokens read x (1 write + remaining parent calls x read price); subagent cost is about (its prefix + tokens read) x its own turns, plus the summary carried by the parent. Log both before making it a rule.

### Gaps
- No independent coding benchmark of tokens per finished task was found for subagents versus inline reading, for tool limiting, or for tool-result clearing.
- A vendor-affiliated claim of 72.2% versus about 65% on SWE-bench Verified for multi-agent teams appeared in search results with no checkable method, so it should not be relied on.
- Sourcegraph, Cline and Aider posts with coding-specific measurements for these techniques were not found in this pass; coverage of those teams is limited.
- `/compact`, subagent and agent-team behaviours are Claude Code specific; figures may not transfer to other harnesses and can change between versions.
