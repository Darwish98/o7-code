# Why the plan pipeline builds bad apps, and what to change

Written 2026-11-03 from the "3D Basketball game" run (13 tasks, $6.20 of a $20 limit, 2 Nov).

**Status:** points 1 to 7 below are built (see ADR-002-quality-loop.md, which also has the first real run's
numbers). Point 8, the measured comparison with one session, is `scripts/eval-quality.mjs` and has not been run on
the full idea yet.

## What came out

- All 102 tests pass and the build is clean.
- Played in a browser, the game is poor:
  - The first shot overshoots the hoop by a wide margin.
  - The hoop is a faint outline in empty space, with no court, floor or arena.
  - Nothing tells the player how to aim.
  - The planets are stretched.
- A person notices all of this in ten seconds. The pipeline never did.

## Root causes, worst first

### 1. Nobody ever looks at the product

- **Builders have no browser.** `withBrain` gives every builder only the docs server (`mcp: ['docs']`), never `browser` (`src/shared/patterns.ts:461`).
- **Builders can't start a dev server.** Their Bash refuses `&`, pipes and `&&`.
- **The prompt asks for something they can't do.** It tells them to use `check-in-browser`, and the skill says to admit it when it can't. Every builder did: "I did not check it in a browser, because no browser tool was available".
- **Browser checks were never run.** Every `Done when: ... in the browser ...` line in the plan went unchecked.
- **The reviewer is blind.** It has only `git diff` / `git log` / `git show` / `git status`. All 13 reviews say "I could not run the tests ... Bash was denied", then pass the work. Each review cost $0.04 to $0.09.
- **The plan rules out looking.** It lists "Playtest", "Judge the visuals" and "Measure the frame rate" under *Not part of this build loop*.

### 2. The app was cut into layers that blind agents built separately

- **The cut was by layer.** The tasks were physics, renderer, meshes, input, UI, audio and quality. Each was built in its own session, in parallel, with this instruction: "stay inside your tasks: do not start on, or restructure for, anything else".
- **The vision never reached the builders.** Each builder knew earlier work only as a two-sentence handoff. None was told to read OVERVIEW.md, the file that holds the vision.
- **Feel only exists at integration, and integration got almost nothing.** Game feel appears only when the pieces meet (tasks 8 and 10). Those two tasks got 3.7 and 2.6 minutes of Sonnet.
- **A landing failed on a conflict in `src/main.ts`.** Two parallel tasks both edited the shared entry point.
- **This is a known failure.** It is the one Cognition describes with a Flappy Bird built by subagents whose parts don't match ("Don't build multi-agents"). Their later advice is that agents may contribute, but writes stay single-threaded.

### 3. Tests became the definition of done

- **Tests are the target, not fun.** `spec-first` turns every "Done when" into a unit test, and the agents optimise for that.
- **The builder saw the design problem, and the test absorbed it.** The level-runner builder wrote that "the scoring window on level 1 is narrow ... the scripted test only scores when aimed about 0.1 m long". It tuned the test, not the game.
- **"Winnable" was proven for a bot, not a person.** The winnability check searches for an exact launch velocity that a person can't find.
- Tests are the floor. The pipeline treats them as the bar.

### 4. No model routing, and the strongest model is never used

- **The roles:**
  - Interviewer: Sonnet (`src/main/interview.ts:218`).
  - Planner: Sonnet (`patterns.ts:701`).
  - Builders: Sonnet (`patterns.ts:613`).
  - Reviewers: Sonnet.
  - Dependency reader: Haiku.
  - Opus: never used.
- **The highest-leverage calls run on the weaker model.** Those are the vision, the architecture, the integration and the judging.
- **Lead and workers should differ.** Anthropic's research system uses an Opus lead with Sonnet workers. It reports beating a single Opus agent by 90% on its research eval.

### 5. The budget is a ceiling, never turned into quality

- **The ceiling never bit.** The run spent $6.20 of $20.
- **Builders stopped early.** Each builder could spend $3 and stopped after 1.6 to 3.7 minutes, as soon as the tests passed.
- **No step spends what is left.** Nothing uses the remaining budget to play, critique and polish the result, so a higher limit can't buy a better app.

### 6. Token-saving levers that cut quality

Kept, because they cost nothing in quality:

- the stable system prompt file (caching);
- chain grouping (P8). It even helps coherence.

Cutting quality:

| Lever | Effect |
|---|---|
| `leanTools` gives builders only Read, Glob, Grep, Bash, Edit, Write, ToolSearch, Skill | No WebSearch, WebFetch, subagents or browser |
| "Read only what the task needs" | Builders never read the vision in OVERVIEW.md |
| Two-sentence handoff | Later tasks don't know what exists or why |
| Bash without pipes, `&&`, redirects or background | No dev server; heredocs refused (a whole LESSONS rule exists to work around it) |
| Reviewer limited to git and a $0.60 cap | A review that can't run anything |
| Sonnet for every role | See 4 |

### 7. The interview pinned the engineering, not the experience

- **The interview asked engineering questions.** It asked about engine, physics, levels and persistence.
- **No task owns the player's experience.** The plan has no task for:
  - camera framing;
  - an arena or court;
  - teaching the player to aim;
  - aim sensitivity or shot assist;
  - art direction;
  - a first-minute experience.
- **"Ultra realistic" got no target.** It became "stylised-realistic, procedural", with no reference look to aim at.

## How Lovable-style builders differ

- **One agent with the whole context does the writes.** It isn't a crowd of agents that each see a slice.
- **Something runnable and visible exists from the first turn**, then it is improved.
- **The agent sees the running app.** A build, an error or a console log goes back into the loop until the app works.
- **A strong default design system** carries the look; it doesn't come from the model's taste alone.

## What to build

1. **Give every UI step eyes.**
   - The engine starts and owns the project's dev server and passes its URL in.
   - Builders and reviewers get the Playwright server.
   - After each build, take a screenshot and collect console errors, and feed both to the reviewer.
   - The reviewer may run the tests and the build.
2. **Route models by role.**
   - Opus for the interview, plan, architecture, first slice, integration and QA judging.
   - Sonnet for well-specified feature tasks.
   - Haiku for classification.
   - A task that fails review or tests twice is retried on Opus.
3. **Build a vertical slice first.**
   - Task 1 is always "the smallest version a user can use end to end". One Opus session builds it, with full context.
   - Feature tasks come after it and are cut by feature, not by layer.
   - Anything that touches the shared shell (entry point, app shell, routing) runs one at a time.
4. **Judge the experience, not only the code.**
   - Each plan item says what the user sees and does.
   - A QA agent (Opus) uses the app through Playwright against OVERVIEW's must-haves. It scores *works / looks / feels* and files fix tasks.
5. **Turn leftover budget into polish.**
   - Once every task lands, run rounds of QA, then fixes, then QA again, until the rubric passes or the limit is reached.
   - Offer a quality setting: Fast, Balanced or Best.
6. **Give builders context, not just a slice.**
   - Every builder reads OVERVIEW.md and DESIGN.md.
   - A living `planning/STATE.md` (what exists, conventions, how to run it) replaces the two-sentence handoff.
   - Restore WebSearch and WebFetch, and allow a normal shell inside the worktree.
7. **Add a design-direction step to the interview.** It sets a reference look, palette and type. For games it also sets camera, feel and the first minute.
8. **Prove it with an eval.**
   - Run 3 to 5 fixed prompts through each of three ways: one Opus Claude Code session, the current pipeline, and the new pipeline.
   - Judge screenshots and scripted play with a rubric, plus the founder's eye.
   - If the pipeline doesn't beat the single session, the app should default to the single session.

## Costs to be honest about

- Opus and real browser checks cost more per run. On a Pro or Max plan, they use the usage allowance faster. This run already hit "You've hit your session limit" once.
- Quality mode has to say this plainly.

## Sources

- Cognition, "Don't Build Multi-Agents": https://cognition.ai/blog/dont-build-multi-agents
- Cognition, "Multi-Agents: What's Actually Working": https://cognition.com/blog/multi-agents-working
- Anthropic, "How we built our multi-agent research system": https://www.anthropic.com/engineering/multi-agent-research-system
- Beam, "Agentic apps" (the build, run, inspect errors, iterate loop): https://www.beam.cloud/blog/agentic-apps
