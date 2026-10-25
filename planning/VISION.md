# Agent Ship — the cockpit for an AI engineering team (2026-10-24, rev. 2)

Companion to [STRATEGY.md](STRATEGY.md) (the business) and [PLAN.md](PLAN.md) (what to build
next). This document is the critique you asked for, and the product it points to.

## 1. Will teams use the board? Not as it is.

The redesign made the board legible. It did not make it a team tool. Judged as a tool a team of
5–50 engineers would adopt, these are the problems, worst first:

| # | Problem | Why a team rejects it | Fix |
|---|---|---|---|
| 1 | **It lives on one laptop.** Nobody else can see your cards. | A board only a single person sees is a to-do list. The lead who pays cannot see anything. | Cloud control plane: cards sync as metadata (STRATEGY §4). |
| 2 | **Landing moves `main` locally.** | Teams land through pull requests: branch protection, CI and review are not optional. A tool that advances `main` around them gets banned. | "Land" opens a PR by default (via `gh`), with the receipt in the PR body; local landing becomes the solo option. |
| 3 | **No people.** No owner, no "started by", no assignee. "Needs you" means "needs whoever is at this machine". | In a team the question is *needs whom*. | Owner and assignee on every card; Needs-you per person; hand-off. |
| 4 | **Not connected to where work is defined.** Tasks are typed into a dialog. | Teams plan in GitHub Issues, Linear or Jira. A second backlog is never kept up to date. | An issue is the card's source: "Run on this issue", status written back. |
| 5 | **Every local branch shows up in "Ready to land".** | In a shared repo that is other people's work, and noise. | Only branches Agent Ship or its sessions made, unless asked. |
| 6 | **"Done" forgets after 24 hours.** | No history means no audit and no ROI story. | A permanent ledger (the Insights tab, §5). |
| 7 | **Cost only for flow runs.** Ad-hoc sessions are free-looking. | The lead's first question is "what did agents cost this week?" | PLAN T3. |
| 8 | **You can watch the result, not the work.** A card says "using Bash". | Trust comes from seeing *how* the agent got there and stepping in before it goes wrong. | The Live tab (§4), built in this pass. |

Verdict: the board is the right *front door*, and the receipts idea holds up. It becomes a team
product only with items 1–4, which are the cloud MVP. Without them it stays a very good solo tool.

## 2. Is Autopilot production-ready? No. Here is exactly why.

Autopilot (build the next plan item → test → merge → test the merge → land → repeat) is the most
ambitious thing in the app and the least production-ready.

1. **It grades its own homework.** The builder writes the code *and* the tests, then ticks its
   own box. The gate only requires that *some* test ran. A trivial test passes. The final
   "is the plan done?" agent reads the repo once at the very end.
2. **No review before code lands.** Each item lands on the base branch with no human and no
   independent reviewer seeing a diff. Fine for a toy project, unacceptable on a team repo.
3. **Runs blind for 45 minutes.** One builder session can work for 45 minutes with $5 a session.
   Until this pass you could not see what it was doing, or tell it anything, except Stop.
4. **When stuck, it stops instead of asking.** Stall detection ends the run ("two sessions that
   finished nothing"). A good engineer asks a question; Autopilot gives up silently.
5. **No eyes.** It cannot look at a UI it built. "Tests pass" says nothing about a broken page.
6. **Plans are prose.** "Done when" lines are sentences, not checks the engine can run.
7. **Weak containment.** The builder may run `npm *` (including install scripts) without asking.
   The worktree is the only fence, and a worktree is not a sandbox.
8. **It needs your laptop awake.** A run of hours dies with a closed lid. Teams want this on a
   runner (CI or a devbox), not a laptop.
9. **Proven on toy projects only** (PLAN item M is still open), on Windows only.

What makes it production-grade, in order of value: (a) a *separate* reviewer step per item that
reads the diff against the plan item before anything lands; (b) tests written first from the
item's "Done when" (the TDD discipline below); (c) "ask a human" as an outcome: the run parks in
Needs you with a question instead of stopping; (d) land through a PR; (e) the Live tab with
steering (done); (f) browser verification for UI items; (g) a headless runner mode.

## 3. Skills: what the market offers, and what helps Autopilot

Agent Skills (folders of instructions, optionally scripts, loaded on demand) are now the main
way people extend Claude Code and Codex. The SkillsMP directory indexes hundreds of thousands
of them; its curated picks are frontend-design, skill-creator, ui-ux-pro-max, brainstorming
(obra/superpowers), grill-me (mattpocock), agent-browser (Vercel), vercel-react-best-practices,
ppt-generation and browser-use. Across "best skills" lists, **obra/superpowers** is the one
consistently named first; Anthropic's own anthropics/skills is the other reference set.

The useful observation for Agent Ship: **the best skills encode exactly the discipline Autopilot
lacks.** Superpowers (MIT) ships:

| Skill | Fixes Autopilot weakness |
|---|---|
| test-driven-development (red, green, refactor) | #1, trivial self-written tests |
| verification-before-completion | #1, ticking a box without evidence |
| systematic-debugging | repair loops that change nothing |
| writing-plans / executing-plans | #6, prose plans |
| subagent-driven-development (a fresh agent per task, then spec and quality reviews) | #1 and #2, the missing reviewer |
| requesting-code-review / receiving-code-review | #2 |
| brainstorming | the planning interview |

Plus anthropics/skills `webapp-testing` and Vercel's `agent-browser` for #5 (a builder that can
look at the page it built).

**Today Autopilot cannot use any of them**: to keep each call lean, the engine starts every step
with `--disable-slash-commands` unless the step explicitly lists a `Skill` tool. That was the
right call for tokens and the wrong one for quality.

Recommendation, with the honest caveats:
- Let a playbook step declare skills (PLAN T9). The Autopilot builder gets TDD +
  verification-before-completion; a new per-item Reviewer step gets code review.
- **Vendor and pin** the few you use (copy into the app, record the commit), never fetch live.
  A skill can carry scripts: a third-party skill is a supply-chain risk like any dependency.
- Measure, do not assume: run the Autopilot live test with and without the skills and compare
  cost, time and how often the final check finds missing work. Skills are prompts; they help on
  average and cost tokens every time.
- A **Skills** tab later: what each project's agents have installed, which skills actually get
  used in sessions (visible in transcripts), vetted recommendations. Teams want to standardise
  this; it is a natural paid feature.

## 4. Inside the agent's mind, and taking the wheel

You described the product you want as *seeing and being inside the brain of the agent, and being
able to take control.* That is buildable today, on things Claude Code already provides, and this
pass builds the first version.

**What can honestly be seen.** Claude Code writes every session to a local transcript as it
happens: what it said, every tool call with its input, every result, its todo plan, the model and
context use. Its *reasoning* is mostly not there: on this machine 421 of 496 thinking blocks were
stored without their text. So the view shows the agent's **narration, plan, actions, results and
files**, and marks where it thought without showing the thought. It never pretends to read minds.

**What can be controlled.** Agent Ship's hook already runs on every tool call of every session,
including the engine's own `claude -p` steps. Claude Code lets a hook answer back. That gives
four real controls, without changing Claude Code:

| Control | Mechanism | Feels like |
|---|---|---|
| **Send a note** | the next hook returns `additionalContext`; the agent reads it after its current step and carries on | Codex-style "steer", which Claude Code users are asking for |
| **Pause** | the next `PreToolUse` hook holds the call open until you resume | the agent freezes before acting |
| **Approve / deny** the action it is paused on | `permissionDecision: deny` with your reason | a code review of one command |
| **Stop gracefully** | `continue: false` with a reason | ends its turn cleanly, session kept |

Limits, stated in the product: a note lands at the next tool boundary, not mid-thought; a pause
holds for at most 9 minutes (the hook's own timeout is 10), after which the agent is stopped, not
released; only sessions whose hooks reach this app can be controlled.

**Is it trending? Yes, and that is the risk as well as the opportunity.** Live watching and
steering of coding agents is clearly where the market is going: GitHub's Copilot Mission Control
lets you steer from session logs; Omnara sells "mission control" for Claude Code and Codex from
web and phone and reports 20,000+ developers; open-source harnesses (hangar, Hermes) are adding
steer/interrupt/approve; and steering mid-run is an open feature request on Claude Code itself.
So a live view alone will not be unique for long. **What is still unique is the combination**:
watch and steer the agent *while* it works, see the proof and the price of *what* it produced,
and land it safely, for a whole team, in one place.

## 5. The platform, reimagined: five tabs

| Tab | Question it answers | Status |
|---|---|---|
| **Board** | What needs me right now? | Built (rev. 1 of this redesign) |
| **Live** | What is each agent doing and thinking *this minute*, and do I need to step in? | **Built in this pass**: live stream, plan, files, notes, pause, approve/deny, stop |
| **Playbooks** | How does work run here? | Built |
| **Insights** | What did agents ship, what did it cost, what failed most? Cost per landed change, verified rate, spend by project, agent and model, failure hot spots | Next (PLAN T4); the screen a lead pays for |
| **Skills** | What do our agents know, and is it the same for everyone? | Later (PLAN T9–T10) |

Team settings (members, budgets, policies) arrive with the cloud plan, not as a tab before it.

## 6. The next level, honestly ranked

1. **Ship the Live tab to real users** and watch whether they steer. If nobody sends notes in two
   weeks, control is not the hook; proof and price are.
2. **PR-based landing** (`gh pr create` with the receipt in the body). This is the single change
   that makes the app acceptable in a team repo.
3. **Insights** (cost per landed change). The buyer's screen.
4. **Autopilot v8**: reviewer step, TDD and verification skills, "ask a human" instead of stall,
   PR landing. Then measure it on a real project (PLAN M) before calling it production-ready.
5. **Cloud control plane** with Live mirrored to the web and phone: approve a paused agent from
   your phone. This is where Omnara is, and why it must come after 1–4, which they do not have.

## 7. Autopilot v8 and the brain (2026-10-24, rev. 3)

You asked for planning like Lovable and a state-of-the-art "copilot brain". Research first, then
what was built. Sources at the end of this section.

### What the leading products do

| Practice | Who | What it means here |
|---|---|---|
| **Plan mode, then build mode.** Planning is read-only, asks clarifying questions, and code is written only after you approve the plan. | Lovable (Plan mode / Build mode), Claude Code and Cursor plan modes | The interview already plans read-only. v8 adds a **Plan view** where you review the tasks and approve before anything runs. |
| **Spec-driven development**: spec → plan → tasks → implement, each a Markdown file the next step reads; acceptance criteria up front ("sprint contracts"). | GitHub Spec Kit (115k+ stars), Kiro (requirements / design / tasks) | OVERVIEW (spec) → DESIGN (plan) → PLAN (tasks, each with *Done when*), shown in the Plan view as Spec / Design / Tasks. |
| **A separate evaluator**: self-grading skews positive, so a second agent grades the work. | Harness-engineering practice (Osmani), Superpowers' subagent-driven development | A **Reviewer** gate after the tests: a fresh, read-only agent compares the diff with the ticked tasks and the project's lessons. A rejection goes back to the *same* builder session as a repair. |
| **The ratchet**: every real mistake becomes a permanent rule (memory file, hook or reviewer check). | Harness engineering, AGENTS.md conventions | `planning/LESSONS.md`: the builder appends one rule per mistake it fixed; every step reads it; the reviewer enforces it. |
| **Self-verification in a real browser.** | Replit App Testing, Playwright MCP | Optional *browser* tool for the builder (Playwright MCP, headless and isolated), with a skill that says when and how to click through what it built. |
| **Up-to-date docs instead of guessed APIs.** | Context7, the most-cited MCP server for coding | The builder gets Context7 by default, with a skill saying to use it before calling an unfamiliar or fast-moving library. |
| **Tests as guardrails.** Agents must not be able to switch tests off. | Harness engineering | A hook in the brain refuses any edit that adds `.skip`, `.only`, `xit`, `--passWithNoTests` and similar; the agent is told why. |
| **Ask instead of guessing.** | Lovable's clarifying questions, Devin | A builder that needs a decision ends with `QUESTION:`; the run parks in Needs you with the question; your answer resumes the same session. |
| **Progressive disclosure via skills.** | Agent Skills | The brain is a Claude Code plugin of skills, loaded per step with `--plugin-dir`, so nothing is written into your repo and only the skill descriptions cost context until one is used. |

### What v8 is

```
Plan view (read-only, approve)          Build loop, per stretch of tasks
 Spec · Design · Tasks · Lessons   ──▶   Builder ─▶ Question? ─▶ Tests ─▶ Reviewer ─▶ Merge ─▶ Test merge ─▶ Land ─▶ Tasks left? ─▶ Final audit
 brain: skills, docs, browser            (brain)    (you answer)        (fresh agent)                                  │
 approve ─▶ run confirmation                 ▲          │ fail: repair the same session ◀───────────────────────────┘
```

**The brain** (`brain/`, a Claude Code plugin named `agent-ship`): skills `spec-first`,
`verify-before-done`, `debug-systematically`, `ask-when-stuck`, `learn-from-mistakes`,
`current-docs`, `check-in-browser`; a `reviewer` subagent the builder can call before it
finishes; the test-guard hook. All written for Agent Ship, MIT, no third-party content copied.

**Honest limits.** Skills and MCP are prompts and tools, not guarantees: they raise the odds and
cost tokens every call. Context7 and Playwright run through `npx` and download on first use;
Playwright also needs a browser it can install. Research on whether repository memory files
help is mixed (see the AGENTS.md studies cited above), so LESSONS.md is kept short and earned,
one line per real failure. The value of v8 over v7 has to be measured on a real project (PLAN M).

Sources: [Lovable plan mode](https://docs.lovable.dev/features/plan-mode),
[Spec Kit](https://github.github.com/spec-kit/), [Fowler on Kiro, spec-kit, Tessl](https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html),
[Replit App Testing](https://docs.replit.com/replitai/app-testing),
[harness engineering](https://addyosmani.com/blog/agent-harness-engineering/),
[MCP servers 2026](https://www.tembo.io/blog/best-mcp-servers),
[Claude Code plugins](https://code.claude.com/docs/en/plugins-reference).
