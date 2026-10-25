# Agent Ship — strategy (2026-10-24)

This is the business plan the product plan ([`PLAN.md`](PLAN.md)) now serves. It supersedes the
market section of [`PLATFORM_PLAN.md`](PLATFORM_PLAN.md) §2 and answers its §10 open decisions.
[`VISION.md`](VISION.md) is the product it points to: a team-readiness critique of the board and
Autopilot, the skills market, and the Live tab (watch and steer agents) built on 2026-10-24.
It is written to be critical, not encouraging: a solo founder's scarcest resource is the next
six months, and most of what this repo could build next would not make money.

## 1. The honest starting point

**What exists is good engineering around a commodity surface.** The engine (branch per agent,
gates, a dollar ceiling, resume, scratch-copy landing, Autopilot) is real and tested. The UI on
top of it read as a developer's internal tool: every card explained itself in sentences, the
four-stage strip was spelled out in words on every card, and the Blueprints tab opened on a wall
of description text.

**A kanban of agents is not a moat on its own.** In 2026 it is free and everywhere:

| Product | What it is | Price | Signal |
|---|---|---|---|
| Claude Code agent view (`claude agents`) | First-party board: Needs input / Ready for review / Working / Completed | Free with Claude Code | Shipped May 2026 by the model vendor itself |
| Cline Kanban | CLI-agnostic board over Claude Code, Codex, Cline; task dependencies | Free | Launched Mar 2026 |
| Vibe Kanban | Open-source board for parallel agents | Free | **Its company (Bloop) shut down in Apr 2026** |
| Conductor, Superset | Parallel agents in worktrees, diff viewer | Paid / source-available | Mac first; review is their differentiator |
| GitHub Agent HQ | Copilot, Claude, Codex from one place, cloud sessions | In Copilot plans | The platform owner |

The Vibe Kanban shutdown is the warning: a board that shows *what agents are doing* is a feature
the agent vendors give away. Sources: [Cline](https://cline.bot/blog/announcing-kanban),
[Augment](https://www.augmentcode.com/tools/open-source-agent-orchestrators),
[codeagentswarm](https://www.codeagentswarm.com/en/guides/best-tools-to-run-multiple-ai-coding-agents),
[agent view](https://dsebastien.net/claude-code-agent-view-one-screen-for-every-background-session/),
[GitHub](https://github.blog/changelog/2026-02-04-claude-and-codex-are-now-available-in-public-preview-on-github/).

## 2. What the billion-dollar companies actually sell

| Company | Reported scale (secondary sources, treat as approximate) | What they sell |
|---|---|---|
| Cursor (Anysphere) | ~$2B ARR (Feb 2026) → reported ~$3–4B mid-2026; acquired by SpaceX at ~$60B | The surface developers live in all day, plus model routing |
| Cognition (Devin) | ~$492M ARR at a $26B round (May 2026); later reports near $1B | Autonomous agents in *their* cloud, sold to enterprises, metered |
| Factory | $200M at $5B (Sep 2026, tracker) | Enterprise delegation: task in, agent swarm, PR out |
| CodeRabbit | $143M at $1.5B (Aug 2026, tracker) | **Governance of code changes**, human or agent |

Sources: [Cursor](https://en.wikipedia.org/wiki/Cursor_(company)),
[Cognition](https://techjacksolutions.com/ai-brief/cognition-ai-raises-1b-at-26b-valuation-as-devins-arr-report/),
[funding tracker](https://gravity.fast/blog/ai-agent-funding-tracker-q3-2026/).

Three patterns, and which one a solo founder can copy:

1. **Own the daily surface** (Cursor). Needs a team and years. Not copyable.
2. **Run the agents in your cloud** (Cognition, Factory). Needs hundreds of millions for compute,
   sandboxes and sales. Not copyable.
3. **Sell trust over what agents produce** (CodeRabbit). Attaches to work that already exists,
   sells to the person accountable for it, needs little compute. **This is the one.**

And the buyer's pain is now on record:

- Agent spend is "a new FinOps problem": branching, retries and loops make it unpredictable, and
  most organisations lack attribution or enforcement ([Gartner via TrueFoundry](https://www.truefoundry.com/blog/decoding-the-gartner-hype-cycle-for-platform-engineering-2026)).
  Gartner also warns that without linking token spend to development outcomes, value cannot be
  judged ([IT Brief](https://itbrief.co.uk/story/gartner-warns-ai-coding-costs-may-top-developer-pay-by-2028)).
- 86% of engineering leaders are unsure which AI tools pay off; 40% lack the data to tell an ROI
  story ([DX](https://getdx.com/blog/how-are-engineering-leaders-approaching-2026-ai-tooling-budget/)).
- GitHub Copilot moved to per-request billing in June 2026; agent spend is becoming a line item
  someone has to defend ([tech-insider](https://tech-insider.org/ai-coding-tools-pricing-metered-2026/)).
- Every comparison of parallel-agent tools ends on the same line: **review is the bottleneck**,
  not running more agents.

## 3. Positioning

**Agent Ship is the board where agent work gets proven, priced and landed.**

Other boards answer "what is my agent doing?". Agent Ship answers the three questions an
engineering lead is asked about agents and cannot answer today:

1. **Is it actually done?** Verified (a gate proved it) vs unverified, on every card. Already built.
2. **What did it cost?** Dollars on every card, and *cost per landed change* across the team.
   Engine runs have exact cost; ad-hoc sessions need the pricing table (PLAN item S3).
3. **Is it safe to merge?** Merge in a scratch copy, test the merged result, move the base only if
   it passed. Already built, and no competitor does it.

Every card is a **receipt**: what was asked, what it cost, what proved it, where it landed. The
kanban is the face; the receipt is the product.

Tagline: **"Proof, price and landing for every agent task."**

## 4. The SaaS question: should Agent Ship run the AI calls on its own infrastructure?

**No, not now.** It is the most tempting idea and the one most likely to sink a solo founder.

| Hosting the agents (data plane) | Why it is wrong for you now |
|---|---|
| Margin | You resell tokens. App-layer AI gross margins sit near 50% and coding agents are the heaviest users; Cursor's top plan was reported to give away ~$400 of tokens for $200. Every customer you win costs you money before it makes you any. |
| Capital | Sandboxed runners plus inference are paid up front, monthly. A runaway agent is your bill, not theirs. |
| Competition | This is exactly what Cognition, Factory, GitHub, OpenAI and Anthropic's own cloud sessions do, with billions. |
| Security | Holding customer source code means SOC 2, pen tests and a security questionnaire per deal before the first sale. |
| Accounts | Customers' Claude/Codex subscriptions are per person; you cannot pool or resell them. You would need API keys and API pricing, which is more expensive for them than what they already pay. |

**Do this instead: a control plane, not a data plane.**

```
 Customer's machines (dev laptops, a CI box)        Agent Ship Cloud (you run this)
 ┌──────────────────────────────────────┐          ┌──────────────────────────────────┐
 │ Agent Ship app / headless runner      │  events  │ Team board (web)                 │
 │  - runs Claude Code / Codex on the    │ ───────▶ │ Ledger: cost per task, per repo,  │
 │    customer's own accounts            │ metadata │   per person, verified rate       │
 │  - branches, gates, landing (exists)  │   only   │ Policies: budgets, required gates │
 │  - code never leaves the machine      │ ◀─────── │ Shared playbooks, Slack, SSO      │
 └──────────────────────────────────────┘ policies  └──────────────────────────────────┘
```

- **What syncs:** card state, stage, cost, gate verdict, branch name, task title, timestamps.
  Never source code, diffs or prompts unless a team turns that on.
- **Why it works for you:** no inference bill, ~90% gross margin, a small database and a web app
  to run, and the sentence every security reviewer wants: *"we never see your code."*
- **Hosted runners** become a paid add-on later (pass-through cost plus margin) once revenue pays
  for the infrastructure and the security work. Not before.

## 5. Business model

| Plan | Who | Price | What |
|---|---|---|---|
| **Free** | A developer | $0, forever | The desktop app as it is today: local board, gates, landing, Autopilot. This is distribution. |
| **Team** | 3–50 engineers | $29 per seat / month | Shared web board across the team's machines, cost ledger and reports, shared playbooks, budgets per repo, Slack notifications |
| **Business** | Larger orgs | $59 per seat / month, annual | SSO, audit log, enforced policies (required gates, spending caps), headless CI runner, data export |

**The arithmetic, honestly:** $1M ARR at $29/seat is ~2,900 paying seats, e.g. 145 teams of 20.
Bottom-up dev tools convert roughly 2–5% of active free users to paid teams, so that is on the
order of 3,000–7,000 active free users first. That is achievable for a focused solo founder in
18–30 months only if distribution is deliberate (section 7). It is not achievable by adding engine
features.

## 6. What to stop doing

Critically, most of the old backlog does not move the business:

| Old backlog item | Verdict | Why |
|---|---|---|
| Real DAG, per-copy diversity, multi-branch merge | **Defer** | Power-user depth; nobody buys because of it |
| More shipped patterns (debate, red team, map-reduce) | **Defer** | Three good playbooks beat eight demos |
| Export to Claude Code workflow scripts | **Cut** | Helps users leave; no revenue |
| Replay scrubber, fork-from-step | **Defer** | Nice; not why a team pays |
| Triggers (cron, webhook, file watch) | **Later, as CI runner** | Comes back as the Business-plan runner |
| Dry-run cost estimator | **Keep** | Predicting spend is the product |
| Per-session cost for ad-hoc work | **Keep, first** | "Every card is a receipt" fails without it |
| Notifications, keyboard triage, search | **Keep** | The board is the product; it must be fast |

## 7. Plan to the first dollar

Milestones, each with a kill criterion. Revenue goals are targets, not forecasts.

1. **A board worth screenshotting (done in this pass).** Glanceable cards, one action per card,
   receipts, a "New task" button that hides flows from people who do not care, Playbooks instead
   of a node editor as the front door. *Kill criterion: none, it is cheap and needed for anything.*
2. **Every card has a price (2 weeks).** Pricing table for ad-hoc sessions, cost per landed change,
   a weekly "what agents shipped and what it cost" summary in the app. This is the content engine
   too: publish real numbers.
3. **Second agent (2–3 weeks).** A Codex CLI adapter behind the existing `adapter.ts` seam. Being
   multi-vendor is the main defence against Claude Code's own agent view, and the reason a team
   would pick a neutral board.
4. **Ten design partners (in parallel with 2–3).** Teams of 3–20 already running Claude Code.
   Watch them use it. *Kill criterion: if after 8 weeks fewer than 3 use it weekly without being
   asked, the board is not the product; stop and rethink before building the cloud.*
5. **Cloud control plane MVP (4–6 weeks).** Read-only shared board and ledger over the event log
   the engine already writes (`RunStore` JSONL). Auth, a Postgres table of events, a web board that
   reuses the renderer's components. Charge from day one, even $10/seat.
6. **Policies (Business plan).** Required gates and spending caps pushed from the cloud and
   enforced by the local engine, which already enforces both.

Distribution, in the order to try: (a) open-source the free app, post real cost-per-change
numbers from your own use; (b) a Claude Code plugin / MCP server that adds "send to Agent Ship";
(c) Show HN and the parallel-agents comparison sites that already rank Conductor and Superset;
(d) direct outreach to engineering leads who have posted about agent spend.

## 8. Risks you should not wave away

- **Anthropic or GitHub ships verification and cost on their boards.** Likely within 12 months.
  Your defences: multi-vendor (step 3), team-level ledger and policy (they sell per seat to
  individuals, you sell governance to the lead), and speed.
- **Windows-only.** Everything has only run on Windows. The buyers in section 2 are mostly on
  macOS. Running the smoke tests on macOS is a release blocker for the Team plan.
- **The engine depends on CLI behaviour** (`claude agents --json`, transcripts) that can change in
  any release. Contract tests against the installed CLI at startup are cheap insurance.
- **Founder time.** Building is the comfortable part. If a week passes without talking to a user,
  that week was probably spent on the wrong thing.

## 9. Decisions answered (PLATFORM_PLAN §10)

1. **Audience:** solo developers as the free funnel; small engineering teams as the customer.
2. **Workflow scope:** coding-agent work only. Never general automation (that is n8n's market).
3. **Distribution:** free desktop app (open source when the cloud exists to monetise), paid cloud.
4. **Runtime:** multi-vendor, Codex second. Claude Code stays the default.
5. **Name:** keep "Agent Ship" for now; "land" and "ship" fit the receipt story. Revisit before
   buying a domain and running paid acquisition.
