# Development

Models, prices, routing tables, cost estimates, the AI companies and every limit live in [`config/`](../config/):
data only, a comment on each value, checked by the typecheck and `config/config.test.ts`. Its README says what to
change when a new model comes out. A person can change most of them in the app too (**Settings**, the gear at the
foot of the rail, **Advanced**): saved apart, checked, and applied on the next start.

```bash
npm ci                 # exactly the versions in package-lock.json
npm run dev            # Electron + Vite with HMR
npm run typecheck
npm test               # unit and integration tests (fake CLI, real git repositories)
npm run build
```

## Where things are

| Folder | What is in it |
| --- | --- |
| `agents/` | Every agent o7 Code runs, one file each, and `toolkit/`, what builders carry into their session, and `film-kit/`, what the filmmaker animates with. See `agents/README.md`. |
| `src/main/` | The Electron main process, by what the person is doing: `plan/` (interview, plan runs, landing), `preview/` (the app and X-ray), `live/` (watching sessions, the hook server), `accounts/` (sign-in and usage per company), `film/` (the demo video and the picture to share: their agents, the camera, the encoder), `projects/`. `engine/` runs the CLIs. `ipc/` answers the window, one file per area. `index.ts` starts the app and holds its live objects (`appContext.ts` is what the rest may reach of them). |
| `src/renderer/src/` | The window (React), one folder per screen, each with its own stylesheet: `board/`, `plan/` (the plan and the interview), `preview/` (App), `launch/` (showing it to people), `live/` (Agents), `rail/` (the bar beside every screen), `runs/`, `blueprint/` (Playbooks), `settings/`, `voice/`. `components/` and `lib/` are shared; `base.css` (colours, type, corners) and `shell.css` style every screen; `feel.css`, loaded last, is how things move and answer a click. |
| `src/shared/` | Plain logic both sides use, with no Electron in it, so it is tested on its own. Grouped like `src/main/`: `plan/`, `preview/`, `live/`, `models/` (routing and providers), `flows/` (playbooks and runs), `film/`. `crew.ts` reads `agents/`. |
| `src/preload/` | The bridge between the two (`window.agentShip`), and `film.ts`, the hidden window that encodes a demo video. |
| `src/bridge/` | The small program Claude Code's hooks run, so the app sees every session (the Agents screen, and your notes to it). |
| `config/` | Models, prices, routing and limits, as data. |
| `scripts/` | Installing the hook for the Agents screen (`npm install` does it), and in `checks/` the smoke and end-to-end tests below. |
| `docs/` | What people read: the guide, how it works, this page. |
| `planning/` | o7 Code's own plan and strategy, in the layout it gives every project; `decisions/` (ADRs) and `notes/`. |
| `build/` | What the installer needs: icons, and the uninstall step that takes the hook back out. |

`out/` (the built app) and `dist/` (installers) are made by `npm run build` and `npm run dist:*`, and are not in git.

Opening `http://localhost:5173` in a plain browser during `npm run dev` loads the renderer with sample data
(`src/renderer/src/lib/devMock.ts`) and a scripted interview, with no engine behind it.

## Tests that drive the real app

Build first with `npm run build`. Run them one at a time: each opens a window, and some share a port.

```bash
npm run smoke                       # the real Electron app, a fake CLI: the Board, a run, shipping
npm run smoke:parallel              # tournament, resume after closing, resume after a hard kill
npm run smoke:models                # Settings, Models: a job given to Codex reaches Codex (fake claude and codex)
npm run e2e:codex                   # a whole plan task built, reviewed and landed by the REAL Codex CLI (spends Codex usage)
npm run smoke:voice                 # talking instead of typing: a pretend microphone, the real speech model (downloads 35 MB)
npm run smoke:packaged -- <dir>     # an unpacked installer
npm run smoke:tryit                 # Try it: the app starts behind the proxy, X-ray picks a part (fake CLI)
npm run smoke:film                  # Launch: a demo video is written, repaired, filmed, played and changed, and the picture to share (fake CLI)
npm run e2e:plan -- --journey sample   # the real app and the REAL claude CLI build a plan on a scratch project (spends usage)
npm run probe:tokens                # what each headless step costs before it works (spends a little usage)
AGENT_SHIP_LIVE=1 npx vitest run   # opt-in tests against the real CLI (spends usage)
AGENT_SHIP_LIVE=1 npx vitest run src/main/control.live.test.ts   # the real CLI acts on a note and a refusal (~$0.01)
```

## Building the installers

Releases and updates: pushing a tag `v<version>` (it must match the version in `package.json`) builds every installer
and publishes them as a GitHub release of `Darwish98/o7-code`, with the update files installed copies read. The rail's version chip
opens **Updates**: this version and the newest release, one button to update (Windows and Linux update in place; on
macOS, where an app that is not code-signed cannot replace itself, it opens the release page), and a switch to update
by itself when o7 Code starts. The app looks for a newer version once, a little after it starts. Installed apps can
only read the releases of a public repository.

```bash
npm run dist:win     # -> dist/*.exe   (must run on Windows)
npm run dist:mac     # -> dist/*.dmg   (must run on macOS)
npm run dist:linux   # -> dist/*.AppImage
```

Or push a `v*` tag to trigger `.github/workflows/build.yml`.

## The old name

The app was called Agent Ship until 30 December 2026. Its data folder, and the branches, playbooks and landings made under
that name, go on working (`src/shared/ownNames.ts`, `src/main/dataDir.ts`). Some names inside the code were kept on
purpose, `window.agentShip` and the `AGENT_SHIP_*` variables among them.
