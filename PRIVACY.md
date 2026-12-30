# Privacy

o7 Code is a desktop app. It has no server and no account, and it collects nothing about you: no analytics,
no crash reports, no usage statistics. Whoever publishes o7 Code never receives your code, your prompts or anything
else from the app.

Some things do leave your computer. Each one is listed below, with who receives it and how to turn it off.

## What goes where

| What | Goes to | When | Can you turn it off? |
| --- | --- | --- | --- |
| Your prompts, plans and the code agents read or write | **Anthropic** (Claude Code) or **OpenAI** (Codex), whichever you chose | While agents work, and for a few small helper calls (below) | Don't run agents. This is the core of the app. |
| A version check: your IP address and the app's version | **GitHub** (Microsoft, USA) | Once, shortly after the app starts | Yes: Settings, Privacy, *Check for new versions* |
| A version check for Claude Code and Codex: your IP address | **npm registry** (GitHub, USA) | When the app starts and when you open Settings, Models; at most every 6 hours | Yes: the same switch, *Check for new versions* |
| The names of the code libraries an agent looks up, and what it asks about them | **Context7**, a free docs service run by Upstash (USA) | While an agent builds, when it needs current library docs | Yes: Settings, Privacy, *Look up library docs online* |
| Package downloads | **npm registry** (GitHub, USA) | When a project's dependencies are installed, and the first time a helper tool (Context7, the browser tool) is used | Partly: turning off Context7 removes one of them |
| A download of the speech model: your IP address and your language's model | **Hugging Face** (USA) | Once, when you press *Download* after the mic button | Don't press it. Your voice is written down on this computer and never sent. |
| Pull requests, comments and repository details | **GitHub**, through your own `gh` login | Only when you press a button that asks for it (open a pull request, create a repository) | Don't press those buttons |
| Web pages the browser tool opens | The site being opened, usually your own app on this computer | When an agent checks a page it built | No. Only steps that need the browser tool use it. |

### The AI company you chose

o7 Code runs the `claude` or `codex` program already installed on your computer, signed in to your own account.
What those programs send, and how Anthropic or OpenAI store and use it, is covered by your agreement with them, not
by o7 Code. Read their terms if you work on code you aren't allowed to share with them.

o7 Code also makes a few small calls of its own through your account:

- **Usage check:** about every 15 minutes while nothing is running, a one-word message ("Reply with the single word
  OK.") to see how much of your plan is left. It contains nothing of yours.
- **Plan checks:** when you plan, Claude reads the tasks' titles and descriptions to work out which depend on which.
- **Reviews:** steps that check an agent's work read the code and plan involved.

## What stays on your computer

- **Your projects.** Agents work in git worktrees next to your project. Nothing is uploaded except as listed above.
- **App data:** settings, plans, run history, privacy choices (`privacy.json`), in o7 Code's data folder.
- **Agents.** o7 Code adds a hook to `~/.claude/settings.json` so Claude Code tells it what each session is
  doing. That goes from Claude Code to o7 Code over this computer only. Turn it off in Settings, Privacy,
  *Show Claude Code sessions in Agents*: the hook is removed at once. That screen and steering then stop working.
- **Demo videos and pictures.** The video and the picture in Launch are each designed by an agent (so what it reads,
  your own picture of the app included, goes to the AI company you chose), then made and saved on this computer, in
  o7 Code's data folder. The page each is made from cannot reach the network or any file outside its own folder.
  Nothing is posted.
- **Try it and X-ray.** Your app runs on 127.0.0.1 and is shown inside o7 Code. What X-ray measures stays here.

## Uninstalling

On Windows, uninstalling removes o7 Code's hook from `~/.claude/settings.json` and leaves the rest of the file as
it was. On macOS and Linux, turn the hook off in Settings, Privacy before you delete the app, or run
`npm run uninstall-hooks` from a copy of the source. o7 Code's data folder (named `Agent Ship` if you used the app under that name) is left in place; delete it to remove
your plans and history too.

## Your controls, in one place

Settings, Privacy has a switch for each thing above that isn't the AI company you chose. All three are on when you
first install o7 Code. With the update check off, you can still check by hand: Settings, Updates, *Check again*.

## Questions

Open an issue at <https://github.com/Darwish98/Agent-ship/issues>.
