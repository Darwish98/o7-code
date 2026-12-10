# Token overhead of skills, plugins, MCP and tool definitions in headless Claude Code

Evidence labels: linked claims come from the cited page. "[Local test]" means I measured it on 2026-11-01 with Claude Code v2.1.310 on Windows, using `claude -p --model haiku --no-session-persistence --output-format json|stream-json` from an empty scratch directory. Token figures are `input + cache_creation + cache_read` from the result's `usage`. Most runs were done once, so treat small differences (under about 200 tokens) as noise. Third-party blog figures (AI Weekly, Kunal Ganglani, DEV Community) were read as search excerpts, not full pages. The default tool set includes tools tied to this desktop account, so it will differ on other machines.

## What should an orchestrator do? (short list)

### Takeaway
Pass an explicit `--tools` list. It is the largest lever by far, cutting one request from about 34k to about 9k tokens in my test. Add `--strict-mcp-config` and `--disable-slash-commands` unless the run needs them, include `ToolSearch` whenever MCP is on, and filter test logs before they reach the tool result limit.

### Cited Findings
Ablation, one request, prompt "Reply with OK" [Local test]:

| Flags (cumulative unless noted) | Tokens | Change |
|---|---:|---:|
| none (`claude -p`) | 41,785 | |
| `--strict-mcp-config` | 39,102 | -2,683 |
| + `--disable-slash-commands` | 34,221 | -4,881 |
| + `--tools "Bash,Read,Edit,Write,Grep"` | 8,755 | -25,466 |
| + `--system-prompt "You are a coding agent."` | 5,689 | -3,066 |
| `--strict-mcp-config --disable-slash-commands --tools ""` (no tools) | 4,169 | floor |
| `--safe-mode` alone | 33,695 | built-in tools stay |

- Cost of that one request as reported by the CLI on Haiku: $0.0084 for the default run, $0.0018 for the 5-tool run [Local test].
- `--bare` is documented as the recommended mode for scripted calls and "will become the default for `-p` in a future release", but it needs `ANTHROPIC_API_KEY` or an `apiKeyHelper` because it never reads OAuth or the keychain — [Headless docs](https://code.claude.com/docs/en/headless). Bare mode also drops system reminders and background tasks, and Claude is not told when a file it read changes on disk — [Headless docs](https://code.claude.com/docs/en/headless).
- Without `--bare`, a `-p` session runs hooks from a project's `.claude/settings.json` and connects its `.mcp.json` servers, with no trust dialog — [Headless docs](https://code.claude.com/docs/en/headless).
- Each spawned subagent builds its own cache and its first request does not read the parent's cache. Subagents get a 5-minute TTL by default, even on a subscription — [Prompt caching docs](https://code.claude.com/docs/en/prompt-caching).
- The `system/init` event reports tools, MCP servers and plugins, so a run can be checked programmatically — [Headless docs](https://code.claude.com/docs/en/headless). `/context` and `/doctor` give a per-category view — [Skills docs](https://code.claude.com/docs/en/skills).

### Inferences
Suggested default spawn, in priority order:
1. `--tools "<only what this role needs>"`. Add `ToolSearch` if any MCP server is attached.
2. `--strict-mcp-config`, plus `--mcp-config` only for servers this role uses. Prefer CLIs such as `gh` where possible.
3. `--disable-slash-commands` unless the role needs skills. Put role instructions in `--append-system-prompt` or the prompt.
4. `--exclude-dynamic-system-prompt-sections` when fanning out across worktrees.
5. Set `bashOutputMaxChars` or filter logs at the source (see the long output section).
6. Move to `--bare` where an API key is available. Under subscription auth it is not usable, so use the flags above.
7. Log `usage` and `system/init` per spawn, so a new account-level tool or an upgrade that inflates the prefix shows up immediately.

Overhead multiplies with spawn count: every fresh agent writes its prefix to cache, and that prefix is then re-read on every turn. A saving of 25k per spawn matters more for many short agents than for one long session.

Do not replace the system prompt by default. It saves about 3k, but the run loses Claude Code's built-in guidance and the git snapshot, and I did not measure the effect on task quality.

### Gaps
- `--bare` was not measured because no API key was used. Its savings should be close to the flag stack above, but that is unverified.
- CLAUDE.md and auto memory were not measured, because the scratch directory had no project CLAUDE.md. `--setting-sources ""` and `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` showed no difference there for that reason.
- Measured on Haiku 5.5 only. The system prompt and tool text may differ on Opus or Sonnet.
- Quality impact of removing tools (for example `Agent` or `Glob`) was not measured.

## How are skills loaded, and what does a plugin with several skills add per request?

### Takeaway
Only names and descriptions are sent on every request, at about 75 tokens per skill with a 230-character description. A plugin with 10 such skills costs about 750 tokens per request, and bodies cost nothing until invoked. After invocation a body stays in context for the rest of the session.

### Cited Findings
- Skill descriptions load so Claude knows what's available, and full content loads only when invoked. Every listed skill adds context on every turn, used or not — [Skills docs](https://code.claude.com/docs/en/skills).
- Once loaded, a body enters as one message and stays across turns. After compaction Claude Code re-attaches up to 5,000 tokens per skill and 25,000 in total, keeping the start of the file — [Skills docs](https://code.claude.com/docs/en/skills), [Context window docs](https://code.claude.com/docs/en/context-window).
- Each entry's `description` + `when_to_use` is capped at 1,536 characters (`skillListingMaxDescChars`). The listing budget scales at 1% of the model's context window (`skillListingBudgetFraction`, `SLASH_COMMAND_TOOL_CHAR_BUDGET`). On overflow, descriptions of the least-invoked skills are dropped but all names stay — [Skills docs](https://code.claude.com/docs/en/skills).
- `disable-model-invocation: true` takes the description out of context. `skillOverrides` can set `name-only` or `off`, but plugin skills are not affected by it and are managed through `/plugin` — [Skills docs](https://code.claude.com/docs/en/skills).
- Plugin skills, commands, agents and hooks never invalidate the cache, because their content is appended; plugin MCP servers follow the MCP rules — [Prompt caching docs](https://code.claude.com/docs/en/prompt-caching).
- A plugin root `CLAUDE.md` is not loaded as context — [Plugin reference](https://code.claude.com/docs/en/plugins-reference).
- Synthetic plugin, each skill with an approximately 230-character description, isolated with `--setting-sources "" --strict-mcp-config`, bundled skills disabled [Local test]:

| Skills added | Tokens added | Per skill |
|---:|---:|---:|
| 5 | 376 | 75 |
| 50 | 3,701 | 74 |
| 200 | 9,278 | 46 |

- `--disable-slash-commands` removed the plugin's cost entirely: 8,759 with a 10-skill plugin against 8,758 without [Local test].
- The `Skill` tool plus 3 remaining skills cost about 780 tokens [Local test].
- This machine's roughly 53 installed skills cost 4,881 tokens when removed from the default set, but about 8,470 when added to a 5-tool set. I could not explain the gap [Local test].
- Contradicted claim: one developer audit says every installed skill loads its full text at session start and wastes about 23k tokens — [AI Weekly](https://aiweekly.co/alerts/claude-code-skills-waste-23k-tokens-per-session). This conflicts with the [Skills docs](https://code.claude.com/docs/en/skills) and my measurement, where body size had no effect on the listing.

### Inferences
- The budget is not much protection on large-window models. 200 skills still cost over 9k tokens per request.
- Plugin authors should keep descriptions short and move detail into the body, since description length is the recurring cost.
- Because `skillOverrides` skips plugin skills, the realistic controls for a heavy plugin are disabling it or `--disable-slash-commands`.
- `--plugin-dir` with `--setting-sources ""` gives a per-role skill set rather than all-or-nothing.

### Gaps
- Exactly where overflow begins was not isolated. The drop to 46 per skill suggests it happened between 50 and 200 skills.
- Plugin agents' contribution to the `Agent` tool listing was not measured.

## What do MCP servers add per request, does tool search reduce it, and which flags restrict this?

### Takeaway
Tool search is on by default and cut a 30-tool server from about 6,690 to about 950 tokens in my test. The trap: a `--tools` list that omits `ToolSearch` silently loads every MCP schema upfront.

### Cited Findings
- By default only MCP tool names and server instructions load at session start — [MCP docs](https://code.claude.com/docs/en/mcp), [Costs docs](https://code.claude.com/docs/en/costs).
- If `ToolSearch` is denied or left out of `--tools`, MCP tools load upfront — [MCP docs](https://code.claude.com/docs/en/mcp). `--tools` doesn't affect MCP tools; use `--disallowedTools "mcp__*"` to deny them — [CLI reference](https://code.claude.com/docs/en/cli-reference).
- Measured with a local stdio server with 30 tools (about 200-character descriptions, 4 parameters each) on top of a 5-tool base [Local test]:

| Setup | Tokens added | Per tool |
|---|---:|---:|
| `ToolSearch` in `--tools` | 952 | 32 |
| `ToolSearch` omitted | 6,688 | 223 |
| `ENABLE_TOOL_SEARCH=false` | 6,690 | 223 |

- `ToolSearch` listed with no MCP server attached cost nothing (8,755 against 8,758) [Local test].
- `ENABLE_TOOL_SEARCH` accepts unset/`true` (deferred), `auto`, `auto:N`, `false`. Setting `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` or a HIPAA configuration keeps it off. Earlier models and Azure-hosted Foundry deployments load upfront — [MCP docs](https://code.claude.com/docs/en/mcp).
- Server-level `alwaysLoad: true` forces upfront loading, `false` keeps all tools deferred, including ones the author marked for upfront loading (v2.1.287+) — [MCP docs](https://code.claude.com/docs/en/mcp).
- Limits: server instructions and upfront tool descriptions are cut at 4,096 characters, deferred tool descriptions at 16,384 (`CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH`). Tool output warns at 10,000 tokens, is limited to 25,000 (`MAX_MCP_OUTPUT_TOKENS`), and text over 50,000 characters goes to a file — [MCP docs](https://code.claude.com/docs/en/mcp).
- Anthropic's API-level figures: a 5-server, 58-tool setup costs about 55k tokens, and tool search is reported to cut token usage by 85%; one internal setup hit 134k before optimization. Selection accuracy rose from 79.5% to 88.1% on Opus 4.5 — [Anthropic, advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use). These are not Claude Code measurements.
- Code execution with MCP: 150,000 to 2,000 tokens (98.7%) in a single illustrative workflow, with sandboxing costs not quantified — [Anthropic, code execution](https://www.anthropic.com/engineering/code-execution-with-mcp). Programmatic tool calling averaged 37% fewer tokens (43,588 to 27,297) on complex research tasks — [Anthropic, advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use).
- Docs still recommend CLIs like `gh` and `aws` over MCP because they add no per-tool listing — [Costs docs](https://code.claude.com/docs/en/costs).
- With tools deferred, the tool list is fixed from the first request, so a server connecting or dropping mid-session doesn't disturb the cache. Upfront loading means adding a tool invalidates it — [Prompt caching docs](https://code.claude.com/docs/en/prompt-caching).
- Single built-in tool cost, each measured against the 4,169 no-tools floor [Local test]: Agent 2,191; Bash 2,016; Grep 1,654; Read 1,085; WebSearch 952; WebFetch 789; Edit 728.
- The default set here had 29 tools. `--disallowedTools "Agent,WebFetch,WebSearch,NotebookEdit,Artifact"` cut 18,093 tokens and removed 7 tools; denying `Agent` alone cut 2,292 [Local test]. So a deny at launch does remove definitions.
- The docs state that when tool search is active a bare-name deny rule leaves tool definitions unchanged — [Prompt caching docs](https://code.claude.com/docs/en/prompt-caching). The docs appear to describe adding a rule mid-session, but my launch-time result differs, so don't rely on either without checking.
- Third-party baseline, secondhand: about 33k tokens pre-prompt for Claude Code against about 7k for OpenCode, with 27 tool schemas at about 99,778 characters — [Kunal Ganglani](https://www.kunalganglani.com/blog/opencode-vs-claude-code-token-overhead). It agrees in size with my 34k default.

Flag summary:

| Flag | Effect on tokens | Source |
|---|---|---|
| `--tools` | Largest cut; only built-ins | [CLI reference](https://code.claude.com/docs/en/cli-reference), [Local test] |
| `--strict-mcp-config` | Removes configured MCP; -2,683 here | [CLI reference](https://code.claude.com/docs/en/cli-reference), [Local test] |
| `--disable-slash-commands` | Removes skill listing and `Skill` tool; -4,881 here | [CLI reference](https://code.claude.com/docs/en/cli-reference), [Local test] |
| `--exclude-dynamic-system-prompt-sections` | Barely changes size (-186); improves cache sharing | [CLI reference](https://code.claude.com/docs/en/cli-reference), [Local test] |
| `--bare` | Skips hooks, skills, plugins, MCP, memory, CLAUDE.md; needs API key | [Headless docs](https://code.claude.com/docs/en/headless) |
| `--setting-sources ""` | No change in an empty directory; isolates host config | [Local test] |
| `--safe-mode` | Customizations only; 33,695 here | [Local test] |

- `--exclude-dynamic-system-prompt-sections` across two directories, 2-tool run: second-directory cache read rose from 3,109 of 6,923 tokens to 4,580 of 6,737 [Local test]. The flag is ignored with `--system-prompt` — [CLI reference](https://code.claude.com/docs/en/cli-reference).

### Inferences
- The Artifact family on this account looks like the single largest item, roughly 14k tokens, derived by subtraction. Any account-gated or desktop-inherited tool can silently add this much, so a whitelist is safer than a deny list.
- A `--tools` whitelist should add `ToolSearch` only for roles with MCP. It costs nothing otherwise, so it is safe to include always.
- Fixing the tool set at spawn time also protects the cache prefix.

### Gaps
- Real server instructions were not included in my synthetic server, so real servers will cost more than 32 tokens per deferred tool. The deferred cost also ignores the ToolSearch round trip and the schema load when a tool is used.
- Whether deny rules behave differently from launch versus mid-session was not tested directly.
- Accuracy of tool search on current models was not found. The published numbers stop at Opus 4.5.

## Long tool output (test logs, dependency installs): what reduces it, and are there measured results?

### Takeaway
The worst case is output just under the 30,000-character limit, which sits inline in every later request, and failing commands, whose output is cut to a 10,000-character excerpt that can remove the failure itself. Filtering failures with a `PreToolUse` rewrite halved peak context in my test and fixed a wrong answer. A naive `PostToolUse` filter gave a wrong answer on very long output.

### Cited Findings
- Bash limits: a valid result goes inline up to about 30,000 characters, then becomes a file path plus a 2,000-character preview. A failure goes inline up to about 10,000 characters, then a head-and-tail excerpt with no file path. Exit code 1 counts as a failure except for `grep`, `rg`, `find`, `diff`, `test`, `git diff` and a few others — [Tools reference](https://code.claude.com/docs/en/tools-reference).
- `bashOutputMaxChars` (up to 128,000) sizes the inline ceiling and the read-back window, and overrides `BASH_MAX_OUTPUT_LENGTH` (default 30,000, max 150,000) — [Tools reference](https://code.claude.com/docs/en/tools-reference). Setting either to 3,000 lowered the inline limit in my test [Local test].
- `PreToolUse` `updatedInput` can rewrite the command, and the docs show a test-filter hook using `grep -A 5 -E '(FAIL|ERROR|error:)' | head -100` — [Costs docs](https://code.claude.com/docs/en/costs). The docs' claim of "tens of thousands of tokens to hundreds" is an illustrative example, not a benchmark.
- `PostToolUse` `updatedToolOutput` replaces the result, must match the tool's output shape (`stdout`, `stderr`, `interrupted`, `isImage`), and a mismatch is silently ignored for built-ins — [Hooks docs](https://code.claude.com/docs/en/hooks).
- Hook `additionalContext` and stdout are capped at 10,000 characters, and the cap can't be raised — [Hooks docs](https://code.claude.com/docs/en/hooks).
- Docs also suggest delegating verbose work to subagents so only a summary returns — [Costs docs](https://code.claude.com/docs/en/costs). The subagent's own requests still count.

Measured with a synthetic test log containing one FAIL line; peak is the largest single request and sum is all requests in the run [Local test]:

| Scenario | Peak | Sum | Result |
|---|---:|---:|---|
| 23k chars, exit 0, raw | 18,292 | 26,497 | Correct |
| 23k chars, `PreToolUse` grep | 8,492 | 16,693 | Correct |
| 23k chars, `PostToolUse` filter | 8,396 | 16,599 | Correct |
| 23k chars, `bashOutputMaxChars=3000` | 9,846 | 27,514 | Correct, needed an extra Grep |
| 23k chars, exit 1, raw | 12,636 | 20,841 | **Wrong: FAIL line cut from the excerpt, model could not identify it** |
| 23k chars, exit 1, `PreToolUse` grep | 8,494 | 16,696 | Correct |
| ~300k chars, exit 0, raw | 9,914 | 27,608 | Correct, needed an extra Grep |
| ~300k chars, `PreToolUse` grep | 8,496 | 16,701 | Correct |
| ~300k chars, `PostToolUse` filter on `stdout` | 8,354 | 16,556 | **Wrong: reported that the command printed nothing** |

- Cause of the `PostToolUse` failure: the hook received `stdout` truncated at 30,000 characters along with a `persistedOutputPath` field, and the FAIL line was past the cut. Logged directly from the hook [Local test].
- A test log tokenizes poorly: 23.3k characters added about 9,800 tokens, about 2.4 characters per token [Local test].
- RTK (a third-party CLI proxy): the project claims 60-90% savings — [RTK README, mirror, search excerpt only](https://code.morphllm.com/rtk-ai/rtk/raw/branch/master/README.md). Its hook only intercepts Bash, so native Read, Grep and Glob bypass it, and one issue estimates realistic savings near 25%; the issue remains open — [rtk#538](https://github.com/rtk-ai/rtk/issues/538). A small independent test found modest savings — [DEV Community](https://dev.to/jangwook_kim_e31e7291ad98/i-tried-rtk-rust-token-killer-a-cli-proxy-that-cuts-llm-token-costs-60-90-15ia).

### Inferences
- Prefer `PreToolUse` rewriting or quiet reporter flags in the orchestrator's test command. The filter sees the entire output, before any tool limit.
- A `cmd | grep | head` pipeline returns the exit status of `head`, so a filter must preserve the real status, such as with `set -o pipefail`, or print it. Otherwise the agent can't see that tests failed from the exit code. The docs' example has this weakness. Not separately tested.
- Tee the complete log to a file and return its path, so the agent can dig further when a filter hides what it needs.
- If using `PostToolUse`, read `persistedOutputPath` when it is present, and never filter down to an empty result silently. Fall back to the tail or the path.
- A low `bashOutputMaxChars` reduces what is carried forward (9.8k against 18.3k peak) but cost an extra tool call, so its sum was no better in a 2-request run. It should pay off in longer sessions, because the 10k saved is re-sent on each later turn.
- For failures, 10,000 characters is both a cost and a blind spot. Reporters that print failures last or first are safer than verbose logs, since a head-and-tail excerpt keeps both ends only.

### Gaps
- No rigorous public benchmark of hook filtering on real test suites or installs was found. My numbers use a synthetic log, Haiku and few repetitions.
- Dependency installs were not measured, and I found no cited numbers. Quiet flags such as `npm ci --silent` are a reasonable guess, but unverified here.
- Real repository logs have failures with stack traces spread over many lines, so a grep filter may lose context that a synthetic one-line failure does not show.
- `PostToolUse` version requirements are not stated in the sections I read.
