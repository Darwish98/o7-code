---
name: check-in-browser
description: Use after building or changing anything a user sees in a web page (a component, a page, a form, styles), before ticking the task. Opens the app in a real browser and clicks through the change, because passing unit tests do not prove a page works.
---

# Check it in a browser

Unit tests can pass while the page is blank, the button does nothing, or the layout is broken.
When the task changes something a user sees:

1. **Start the app** with the project's own dev command (look in `package.json` scripts: `dev`,
   `start`, `preview`). Run it with the Bash tool's `run_in_background` option, never with `&`, then
   read its output for the URL it prints (wait a few seconds if it has not printed one yet). Pass a
   fixed port when the tool allows (`npm run dev -- --port 5173 --strictPort`), so you know where to
   look. If that port is taken, pick another; do not stop someone else's server.
2. **Open it with the browser tools** (`mcp__playwright__...`, found with ToolSearch): navigate to
   the URL. Pages must be served over http; `file:` URLs are blocked.
3. **Use it like the task says a user would**, following its "In the app" line. Click the button,
   fill the form, drag, play. Take a screenshot and look at it as a stranger would: is the thing you
   built there, in the right state, and does it look and read well? Use the accessibility snapshot to
   find elements, and screenshots to judge how it looks.
4. **Check the console** for errors the page logged.
5. **Fix what is wrong, then check again.** Then run the tests.
6. **Stop the server with the TaskStop tool.** Your session cannot end while a background task
   runs: it waits until the server times out, and your reply becomes a note about the server.

In your reply, say what you checked in the browser and what you saw, in one sentence.

If no browser tools are available, say that the UI was not checked in a browser, so a person or
the reviewer knows. Do not claim it.
