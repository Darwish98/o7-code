---
name: check-in-browser
description: Use after building or changing anything a user sees in a web page (a component, a page, a form, styles), before ticking the task. Opens the app in a real browser and clicks through the change, because passing unit tests do not prove a page works.
---

# Check it in a browser

Unit tests can pass while the page is blank, the button does nothing, or the layout is broken.
When the task changes something a user sees:

1. **Start the app** with the project's own dev command (look in `package.json` scripts: `dev`,
   `start`, `preview`) and note the URL it prints. Start it in the background if your tools allow,
   and stop it when you are done.
2. **Open it with the browser tools** (`mcp__playwright__...`): navigate to the page you changed.
3. **Use it like the task says a user would.** Click the button, fill the form, follow the link.
   Take the accessibility snapshot or a screenshot and read it: is the thing you built there, with
   the right text, in the right state?
4. **Check the console** for errors the page logged.
5. **Fix what is wrong, then check again.** Then run the tests.

In your reply, say what you checked in the browser and what you saw, in one sentence.

If no browser tools are available, say that the UI was not checked in a browser, so a person or
the reviewer knows. Do not claim it.
