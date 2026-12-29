# Agents

Every agent Agent Ship runs is one file in this folder. Its instructions live here and nowhere else.

| Agent | Job (picks the model) | Changes files | When it runs |
| --- | --- | --- | --- |
| [interviewer](interviewer.md) | director, interview | no | Talks your idea through and writes the plan documents as it goes. |
| [planner](planner.md) | planner | yes | Closes the interview with the plan, fits in a task you add, follows a changed assumption. |
| [sorter](sorter.md) | classify | no | Finds which tasks wait for which, and which share a part of the app, so unrelated ones build at the same time. |
| [builder](builder.md) | build | yes | Builds a task in its own branch, test first, and looks at it in a browser. |
| [orchestrator](orchestrator.md) | review | no | While agents build side by side, decides which of them must hear what the others did. |
| [reviewer](reviewer.md) | review | no | Judges the builder's branch with fresh eyes. It never wrote the code. |
| [judge](judge.md) | review | no | Picks the best of several copies that all passed. |
| [merger](merger.md) | merge | yes | Settles merge conflicts and repairs a merged result whose tests fail. |
| [checker](checker.md) | review | no | Tells Autopilot whether the whole plan is really built. |
| [tester](tester.md) | qa | no | "Try it out": uses the finished product like a demanding first-time user. |
| [stand-in](stand-in.md) | review | no | In Hands-off, answers a builder's questions from what you already picked. |
| [launcher](launcher.md) | planner | no | Works out how to start your app for the App screen. |
| [filmmaker](filmmaker.md) | director | yes, in a folder of its own | Makes the demo video in Launch. |
| [poster](poster.md) | director | yes, in a folder of its own | Designs the picture to share in Launch, around a real picture of the app. |
| [second-look](toolkit/agents/second-look.md) | (inside a session) | no | A helper a builder can call to check its own work before ticking a task. |

The job decides which model and effort an agent gets (`config/router.ts`). Flows you build yourself in the
Playbooks editor have their own agents, written in the flow.

## How a file works

```text
---
name: judge                 the file's name
title: Judge                what the app calls it
job: review                 its model job
access: read                read, or edit
runs: ...                   one sentence: when it runs
---

<!-- part: main -->
The instructions. An agent can have several parts (the builder has one for a plan
task and one for Autopilot), and small pieces that are put in when they apply.
```

`{{name}}` is filled in when the agent starts: by the code that calls it (the task, the plan file) or by
the run engine (`{{plan}}`, `{{test}}`, `{{branch}}`). A line holding only `{{name?}}` is left out when
there is nothing to put there.

The files are compiled into the app (`src/shared/crew.ts` reads them), so a change shows up after a
rebuild. `npm test` checks that every file reads correctly.

## toolkit/

What builders and the tester carry into their own Claude Code session. It is a Claude Code plugin, so it
keeps Claude Code's layout. In code and saved flows it is called the brain.

- `skills/`: ways of working, each read when it fits: spec-first, verify-before-done, debug-systematically,
  current-docs, check-in-browser, design-taste, make-it-feel-good, free-assets, learn-from-mistakes.
- `hooks/guard-tests.js`: refuses any edit that switches tests off.
- `agents/second-look.md`: the helper above.

Codex has no plugins, so a Codex step gets a list of the skills and reads the ones that fit.

## film-kit/

`film.js`, the small motion library the filmmaker gets a copy of: easing, a camera, a pointer, typing, and scenes
played as a function of time, so Agent Ship can film any moment of the page exactly.
