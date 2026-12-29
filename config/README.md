# config

Everything that changes when models, prices or judgement calls change, in one place. Each file holds only data,
with a comment on every value; the code under `src/` reads it and holds the logic. A typo fails the typecheck, and
`config.test.ts` catches an edit that would break routing, pricing or a limit (`npx vitest run config`).

| File | What is in it | Change it when |
|---|---|---|
| [`models.ts`](models.ts) | Claude's tiers, names, fallbacks and context windows; the models fixed for small jobs (judge, reader, dependencies, sign-in check); OpenAI's ladder (which family is small, frontier, premium), its reasoning efforts and prices | A company releases a model, a family or new prices |
| [`router.ts`](router.ts) | Which model and effort each role and kind of task gets at Fast, Balanced and Best; how size changes effort; the ceilings; when a run short of money steps routine work down | Routing should spend more or less somewhere |
| [`estimate.ts`](estimate.ts) | What a task of each kind is expected to cost, and each model's, effort's and size's factor | Real runs cost differently from the estimate |
| [`providers.ts`](providers.ts) | The AI companies (CLI, install, sign-in, ready or coming) and the MCP servers a step can be given, each pinned to a version | A company is added or a CLI's commands change; an MCP server is updated on purpose |
| [`limits.ts`](limits.ts) | Money caps, timeouts, how much runs at once, tries and rounds, QA rounds and the score that ships | Real use says a limit is too tight or too loose |

## Changing them without a new build

**Settings (the gear at the foot of the rail), Advanced** shows the values a person may change: which model and
effort each role and kind of task gets, the models for small jobs, the limits, the cost estimate, OpenAI's prices
and the context windows. Changes are kept apart from these files, in `config-overrides.json` in Agent Ship's data
folder, as `path -> value`, and applied over them when Agent Ship starts (the main process first thing, the window
from its preload bridge), so they take effect on the next start: Settings offers **Restart now**. Each value is
checked against its field (a real model and effort, a number in range, two values that must stay in order), and one
that does not fit is left out, never half applied. `src/shared/configEdit.ts` lists the fields; a value not listed
there (OpenAI's ladder patterns, the companies, the MCP pins) changes only here.

## When a new model comes out

- **Claude:** usually nothing. Agent Ship asks Claude Code for a tier by alias (`--model opus`) and Claude Code runs
  that tier's latest model it knows. Put the model and the first Claude Code that runs it in `CLAUDE.newest`
  (Settings, Models then offers the update to people whose Claude Code is older), and its context window if it differs.
- **OpenAI:** a new model of a known family (Luna, Terra, Sol, Astra) needs only its price in `models.ts`
  (`OPENAI.prices`, most specific first). A new family needs a rung (`OPENAI.rungs`) and a price. Codex's own list
  decides which models an account may use, and Agent Ship never picks one Codex marks legacy while a current one is
  offered.
- **A new tier** (beyond Haiku, Sonnet, Opus) touches every table: add it to `CLAUDE.tiers`, then let the
  typecheck list each place that needs a value for it.
