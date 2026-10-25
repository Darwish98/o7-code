---
name: verify-before-done
description: Use before ticking a plan task, before saying something works, and before ending your turn. Requires fresh evidence (commands run now, output read) instead of belief that the work is done.
---

# Verify before done

Claiming done without evidence is the most expensive mistake an agent makes: a person or a
reviewer has to find it later. Before you tick a task's box or reply that it works:

1. **Run the real checks now**, not from memory:
   - the project's test command, in full;
   - the task's own `Check:` command if it has one;
   - the build or type check, if the project has one (`npm run build`, `tsc --noEmit`, `cargo build`).
2. **Read the output.** "Exit 0" with zero tests run proves nothing. Look for the count of tests run
   and failed. A warning about a missing file or a skipped suite is a failure until explained.
3. **Compare with the contract.** Go through the task's `Done when:` line clause by clause and point
   at the evidence for each one (a test name, a command's output, a file).
4. **Only then tick the box**, changing `- [ ]` to `- [x]` and nothing else on that line.

Your reply says what you verified and how, in one or two sentences, for example: "Added rate
limiting; `npm test` runs 42 tests, all pass, including `login.test.ts › returns 429 after 5 tries`."

If you could not verify something (no browser, no network, a service that is not running), do not
tick the box. Say exactly what is unverified, and use the `ask-when-stuck` skill if a person must
decide.
