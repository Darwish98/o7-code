---
name: debug-systematically
description: Use when a test, build or command fails, or behaviour is wrong, especially after a first fix did not work. Finds the root cause through reproduction and evidence instead of trying changes until something passes.
---

# Debug systematically

Random changes until the test goes green create new bugs and teach nothing. Work in this order:

1. **Read the whole error.** The first failure, the file and line, the full message. The last line
   of a stack trace is rarely the cause.
2. **Reproduce it on purpose** with the narrowest command that shows it (one test file, one test).
   If it does not reproduce reliably, find out why before changing code (timing, order, state, env).
3. **Find what changed.** `git diff`, `git log -5 --stat`. Most failures were caused by the last change.
4. **Form one hypothesis and test it** with the smallest experiment: a log line, an assertion, a
   one-line change. Write down what you expect to see before you run it.
5. **Fix the cause, not the symptom.** Then add or keep a test that would have caught it.
6. **Stop after three failed hypotheses.** Step back: re-read the requirement, the error, and your
   assumptions. If it still makes no sense, the problem may be the environment or the plan, not the
   code: say so, and use `ask-when-stuck` if a person must decide.

Never: delete or skip the failing test, catch and swallow the error, add sleeps to "fix" timing,
or change a test's expectation to match wrong output.

When it is fixed, use `learn-from-mistakes` if the cause is something this project should never
repeat.
