# Limitations

What o7 Code cannot do yet, and what has not been tried.

- **Desktop apps in App.** An Electron project runs for real and its window is shown inside App. Tried on Windows only.
  Its own message boxes and right-click menus open as normal windows over o7 Code, and a date or colour picker
  that opens outside the page is not shown.
- **Desktop apps in "Try it out".** The tester's browser tools are connected to the real app, started with an empty
  data folder and off the screen. Its menus, messages and file questions are tabs the tester can answer; links and
  notifications are written to the console instead of opening. When the tester closes the app it opens again with the
  same data (ten times at most), so it can check what is saved. A question the app stands still for (Electron's
  `...Sync` dialogs) is answered "Cancel". While it runs, other programs on this computer could reach the app too.
- Claude Code and Codex. Every agent step goes through one interface (`src/main/engine/adapter.ts`), and
  `src/main/engine/dispatch.ts` picks the company. Codex 0.172 has run for real (edits, carrying a session on, structured answers, a plan change
  through the app); OpenAI accepts only strict JSON schemas, so the adapter makes each step's schema strict and the
  answer loose again. The Agents screen shows a Codex step from Codex's own session log (what it was asked, said and
  thought, each command and change, the files it touched) and can stop it by stopping its run; pausing, notes and
  allowing or refusing an action need Claude Code's hooks, so they are for Claude Code steps only. Codex's Windows
  sandbox runs commands as another user, which git distrusts, so each Codex step gets a git config of its own that
  includes the person's and trusts the folder (the person's own git config is never changed). The usage gauge and its
  wait are Claude's.
- Only Windows has been exercised. Process-tree killing and the hook command on macOS and Linux are written, not run.
- Dependencies are installed for Node projects (npm, pnpm, yarn). Python, Go and Rust projects run their
  tests with whatever is installed on the machine; nothing creates a virtualenv or fetches crates for them.
- Session state comes from what `claude agents --json` documents; "waiting for input" has never been seen on real
  output, only on the documented values.
- The Usage gauge is a local estimate, and context-window sizes are assumed per model.
- Hook-install logic exists twice: `src/main/live/hooks.ts` for the running app and `scripts/install-hooks.js` for the
  `postinstall` path, because `npm install` runs before there is a build.
