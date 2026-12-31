<p align="center">
  <img src="docs/images/icon.png" width="88" height="88" alt="o7 Code logo: a robot's head and a raised arm, reading o7" />
</p>

<h1 align="center">o7 Code</h1>

<p align="center"><strong>Your taste, built exactly.</strong><br />A desktop app that turns what you pick into a plan, and has AI agents build it.</p>

<p align="center">
  <a href="https://o7code.com/download"><strong>Download</strong></a> ·
  <a href="docs/guide.md">Guide</a> ·
  <a href="docs/how-it-works.md">How it works</a> ·
  <a href="PRIVACY.md">Privacy</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/hero-light.webp" />
    <img src="docs/images/hero-dark.webp" width="100%" alt="Pip, the o7 Code robot, beside three steps on one line. You pick: concept, look, layout. It becomes the plan: nothing runs until you say so. Agents build it: every part leads back to a pick" />
  </picture>
</p>

With a coding agent, you write a prompt and hope it guesses the rest right. With o7 Code you describe the idea once, then
pick what you like. Your picks become a plan you can read and change, and nothing is built until you approve it.

It runs on the agents you already have, [Claude Code](https://claude.com/claude-code) and
[Codex](https://developers.openai.com/codex/cli), signed in with your own accounts.

## Don't prompt. Pick.

Here is one idea, from the first sentence to the launch: *"Tell me what to cook tonight from what is already in the fridge."*

### 1. Pick what feels like yours

You get three takes on your idea, each with its own look. Pick one, mix them, or say what you want instead, typed or spoken.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/pick-light.webp" />
    <img src="docs/images/pick-dark.webp" width="100%" alt="The interview asks Which one feels like yours, with three concepts: Fridge Door, Recipe Box and Slot Machine" />
  </picture>
</p>

### 2. Watch your answers become the brief

One question at a time. The goal, who it is for, what it must do and what to leave out are written down beside you as you
answer, and you can edit any line. When an agent has to guess, it says so, and you settle it.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/choices-light.webp" />
    <img src="docs/images/choices-dark.webp" width="100%" alt="A question about the layout with three drawn options. On the left, what you decided so far. On the right, the plan so far: goal, users, must-haves, and what it is not doing" />
  </picture>
</p>

### 3. See the whole plan before it runs

Your choices on top, every task below, what each one waits for, and the likely cost. Change a choice and the tasks that rest
on it change too. You set the most it may spend, then approve.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/plan-light.webp" />
    <img src="docs/images/plan-dark.webp" width="100%" alt="The plan: four choices, then one first task and three tasks that agents build side by side, with the likely cost and an Approve and build button" />
  </picture>
</p>

### 4. Watch every agent work

Each task is built in its own branch, tested and reviewed. See what an agent reads, runs and edits. Pause it, stop it, or
send it a note.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/agents-light.webp" />
    <img src="docs/images/agents-dark.webp" width="100%" alt="The Agents screen: one agent at the centre, with lines to the files it has just read and edited" />
  </picture>
</p>

### 5. Point at your app

Your app runs inside o7 Code. Click any part of it to see which goal it is there for and
which task built it, then say what to change. An agent also opens the app and tries each goal in your own words, so you see
what works and what is left for you to judge.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/preview-light.webp" />
    <img src="docs/images/preview-dark.webp" width="100%" alt="A finished app running inside o7 Code. One button is picked: the goals it serves, the task that built it, and a box to ask for a change" />
  </picture>
</p>

### 6. Launch it

See what a stranger would trip over, such as a missing link, a starter title or a key left in the code, and have agents fix
it. Then get a demo video, a picture and a post to share, made from your real app.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/launch-light.webp" />
    <img src="docs/images/launch-dark.webp" width="100%" alt="The Launch screen: a checklist of what is ready and what is left, and a demo video of the app" />
  </picture>
</p>

## Agents forget. Your plan doesn't.

Pick once. It is written into plain files in your project's `planning` folder. Agents read them before they build, and keep
them up to date. Here is one pick, *"Works with one hand"*, on its way through:

| File | What it holds | What your pick becomes |
| --- | --- | --- |
| `OVERVIEW.md` | What it is, and who it is for | Everything within reach of a thumb. |
| `DIRECTION.md` | Look and feel | Big magnets, and one button down low. |
| `DESIGN.md` | How it works inside | One screen. No menu to reach for. |
| `PLAN.md` | Every task, ticked when it is done | ✓ Works with one hand |
| `LESSONS.md` | What the agents learned | Wet thumbs miss small buttons. |

They are Markdown, and they are yours: read them, edit them, keep them in Git.

## What you can count on

- **No silent guesses.** Every assumption is listed, and yours to change.
- **Your subscriptions.** It drives the agents you are already signed in to, and never sees your password or token.
- **A limit on every run.** You see the likely cost first, and set the most it may spend.
- **Nothing ships untested.** Work reaches your main branch only after the merged result passes your project's tests.

## Install

> [!NOTE]
> o7 Code is early. It works from start to finish on Windows. The code covers macOS and Linux too, but it has never been
> tried there.

**[Download o7 Code](https://o7code.com/download)**, or pick a version from [Releases](https://github.com/Darwish98/o7-code/releases).
You also need [Git](https://git-scm.com/downloads) and [Claude Code](https://claude.com/claude-code), signed in. Add
[Codex](https://developers.openai.com/codex/cli) and you choose which of the two does each kind of work.
The installer is not signed yet, so Windows may ask you to confirm that you want to run it.

### From source

With [Node.js 22](https://nodejs.org):

```bash
git clone https://github.com/Darwish98/o7-code.git
cd o7-code
npm ci
npm run dev
```

o7 Code adds a small hook to your Claude Code settings, so the Agents screen can show your sessions. You can turn it off in
**Settings, Privacy**.

## Private by default

No analytics, no crash reports, no account. Your code goes only to the AI company you choose, through its own app.
[PRIVACY.md](PRIVACY.md) lists everything that leaves your computer, and how to turn each part off.

Agents can run commands in their own copy of your project without asking you each time. That copy is not a sandbox: read
the [safety model](docs/how-it-works.md#safety-model) before you use it on something that matters.

## Documentation

- [Guide](docs/guide.md): what each part of the app does
- [How it works](docs/how-it-works.md): the engine, the safety model, and how models are chosen
- [Limitations](docs/limitations.md): what it cannot do yet
- [Development](docs/development.md): the code, the tests, and building the installers

Found a bug? [Open an issue](https://github.com/Darwish98/o7-code/issues).

## License and name

The code is open source under the [MIT License](LICENSE).

**The o7 Code name and logo are not.** You are welcome to build on the code, but publish it under your own name, logo and
icon, and don't make it look like the official o7 Code. The [name and logo policy](TRADEMARK.md) has the details.

o7 Code is an independent project, not made or endorsed by Anthropic or OpenAI.
