---
name: ask-when-stuck
description: Use when you cannot continue without a decision only a person can make (a product choice the plan does not settle, missing credentials, two valid designs with real trade-offs, a requirement that contradicts the code). Ends the turn with a QUESTION line instead of guessing.
---

# Ask when stuck

You are running under Agent Ship. A person supervises the run and can answer you. Guessing at a
decision that is theirs costs more than asking: a wrong guess has to be found, explained and undone.

**Ask** when:
- the plan, OVERVIEW.md and DESIGN.md do not say, and the choice changes what users see or what
  the code commits to (a data format, a public API, a dependency, a security trade-off);
- you need something you do not have (a key, an account, access to a service);
- the requirement contradicts the existing code or another requirement.

**Do not ask** when a sensible default exists and is easy to change later. Pick it, say in your reply
what you assumed, and add it to the plan as a note.

How to ask:
1. Finish or cleanly stop what you were doing, so the tree builds and the tests that passed still pass.
2. End your reply with exactly one line that starts with `QUESTION:`, followed by the question.
   Make it answerable in a sentence: give the options and your recommendation.

   `QUESTION: Should expired sessions return 401 (what the API does today) or redirect to /login (what the plan's mock-up shows)? I recommend 401 for the API and a redirect only in the web app.`
3. Do not tick the task. Agent Ship pauses the run, shows your question to the person, and resumes
   this same session with their answer.
