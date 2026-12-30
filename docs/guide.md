# Using o7 Code

What each part of the app does, in the order you meet it.

- [From an idea to a plan](#from-an-idea-to-a-plan)
- [Nothing guessed in silence](#nothing-guessed-in-silence)
- [Every goal, checked in your words](#every-goal-checked-in-your-words)
- [The Board](#the-board)
- [The rest of the app](#the-rest-of-the-app)

## From an idea to a plan

1. **Describe it.** A few sentences about what you want to build, in your own words.
2. **Pick a concept.** You get three genuinely different takes on your idea, each with a name, the moments people
   would remember, and a preview of its colours or flow. Pick one, mix them, or say what you want instead.
3. **Pick the details.** One question at a time, the one that matters most next: the look, the screen layout, how it
   flows, who it is for, what to leave out. Where a choice is something you can see, each option shows a small
   picture, so you pick by looking. Had enough? **Write the rest for me** and the planner completes the gaps.
4. **See the plan.** A line to follow, like a metro map: every task, what it waits for, which of your goals it
   finishes, and the likely cost. Where the line parts, agents build different parts of the app side by side.
   Scroll to zoom and drag to move. Change anything, choose how much you hand over (**Hands-off**, **Guided** or
   **Hands-on**), and set the quality and the most it may spend. The branch, the test command and how many agents
   work at once are worked out for you. Nothing runs until you approve.
5. **Watch each goal get built and checked.** Agents build each task in its own branch, tests and a reviewer check
   it, and only tested work lands. Then an agent uses the running app and checks each goal in your own words.
   Anything that needs a person comes to you. **Stop** pauses every task where it is; **Continue** picks up the
   same run.
6. **Launch it.** See what a stranger would trip over (no link, a starter title, a key left in the code), have agents
   fix it, and have one design a demo video of your real app (1080p MP4) and a picture to share, both of which you
   change in words. A first post comes from your own plan. o7 Code posts nothing: it opens a draft.

Every pick is a decision the AI does not have to guess. Your choices are written word for word into the plan
(`planning/OVERVIEW.md`, `DIRECTION.md`, `DESIGN.md`, `PLAN.md`), and the builders read it before they touch
anything.

## Nothing guessed in silence

When the AI does have to assume something, it says so, and you can change it.

- **Settle every guess.** When the interview is done, each assumption is marked as a guess. Keep it, pick another
  of its options, or say what you want instead; changes are applied to the plan together, in one short turn. A
  counter shows how many guesses are left, down to none if you want. What you settled is ticked in the plan, and
  the AI cannot change it back.
- **Decisions you can flip.** An assumption with a real alternative ("Currency: € | $ | £", "Data: this browser |
  synced") becomes a switch on the plan. Try another option and the plan shows which tasks it would touch, before
  anything is written. Keep it, and a planner rewrites the tasks not built yet; if built work rested on it, one task
  is added to change it.
- **Builders report their guesses.** When a builder has to decide something the plan does not say, it says what
  it built and the real alternatives ("Lists are: private | shared with a link"). Each one waits on the Board,
  never blocking the build. **Keep** writes it into the plan as yours; **Change** adds one small
  task to change it.
- **Answered from your picks, with the quote.** In Hands-off, an agent answers a builder's guess only when
  something you already picked decides it, and it quotes that pick (in the plan and in the commit). Taste, and
  anything your picks do not decide, stays with you.
- **Every task says why it exists.** Which of your goals it delivers, and which decisions it rests on.
- **Point at the built app.** Open it inside o7 Code, pick any part of the page, and see the task that built it,
  the words it was asked for in, and the decisions it rests on. **Change this** sends that part, with a picture, to a
  builder.
- **Your edits are final.** A section of the plan you wrote yourself is never overwritten by the AI.

## Every goal, checked in your words

Your goals are the must-haves in `OVERVIEW.md` and the signature moments in `DIRECTION.md`. When a goal's tasks
have landed, an agent opens the running app and tries that goal exactly as you wrote it, then says what it saw:
"I typed 'call mum #home' and pressed Enter; the line appeared and the writing line stayed focused." It says
**pass**, **fail**, or that it could not try it. A goal must also hold wherever your plan says the whole app must work
(a phone width, keyboard alone). Signature moments are taste, so they are always yours to judge.

- **Check my goals** checks every goal of a finished plan in one look, after you say yes to its cost (at most $3;
  a small to-do app took $0.43). Nothing is changed.
- **An old check says so.** When a task for a goal lands after it was checked, the goal shows **Check
  again** instead of a pass that no longer holds.
- **How much you hand over**, per project:

| Mode | What happens |
| --- | --- |
| **Hands-off** (default) | Guesses your picks decide are answered, with the quote. Each goal is checked as it lands; a failed check gets a fix, then a new check, up to 3 fixes. You judge taste. |
| **Guided** | Guesses wait for you, and fixes are suggested for you to pick. |
| **Hands-on** | As Guided, and each finished, reviewed task waits for you to press **Land it**. |

The estimate before you approve includes checking and fixing each goal, and so does the proposed limit.

## The Board

Every project on one screen, two ways. `/` searches, `N` starts a new task, `j` and `k` move up and down.

**Goals** gives each of your goals a row: planned, being built, built, and whether an agent has seen it work. The first
usable version comes first, with the goals it builds folded under it. Drag goals to change what is built next, drop one
you no longer want (built work stays), or add something you want. What needs you is above the rows.

**Tasks** sorts every card by what you should do next:

| Column | What is in it |
| --- | --- |
| **Needs you** | Waiting on a person, or failed and saying why |
| **Planned** | In the plan, not started |
| **Building** | Agents at work |
| **Ready to ship** | Finished work on a branch |
| **Shipped** | On your base branch |

Each card shows what was asked, how far it got, whether a check verified it, what it cost, and at most one next action.

**New task** is the one place work starts: into the plan, **Verified** (tests must pass, then a review), **Best of 3**
(three try, the best one is kept), **Quick** (a plain session, no checks), or one of your playbooks.

## The rest of the app

- **Agents.** Every agent at work, and one up close: what it was asked, what it says, each tool call, its own todo list
  and the files it touched. **Send it a note**, **pause** it before its next action and allow or refuse it, or
  **stop** it. Works for sessions you started yourself in Claude Code too.
- **Ship.** A branch is merged in a scratch copy and the merged result is tested (an agent repairs a failure) before
  your base branch moves. Or open a pull request for it, and merge it on GitHub yourself.
  o7 Code never force-pushes.
- **Quality and cost.** Fast, Balanced or Best: a router picks each step's model and effort. The cost is estimated
  before you approve, and every run has a spending limit.
- **Usage.** What is left of your Claude plan's 5-hour and weekly windows, and Codex's own limits. When a window runs
  out, work waits for the reset and carries on by itself.
- **Models.** Choose which AI company does each job (builds, reviews, planning). **Second opinion** has a different
  company review each build than the one that built it.
- **Playbooks.** Repeatable orchestrations (agents, checks, fan-out, merge, land) saved as plain JSON in
  `<repo>/.o7/flows/`, so a team shares them, with a node editor that lights up while one runs.
- **Any folder.** One with no git becomes a repository with a first commit and a `.gitignore` that keeps secrets out.
  A folder already in a repository is never touched.
