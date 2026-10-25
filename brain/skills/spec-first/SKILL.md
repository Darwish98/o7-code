---
name: spec-first
description: Use when starting any plan task or feature that has a "Done when" line or acceptance criteria. Turns the criteria into a failing test before writing the code, so the work is defined by something that can be run.
---

# Spec first

A task is done when its "Done when" line is true, not when the code looks finished. Make that line
executable before you build.

1. **Read the task's contract.** In the plan, find the task's `Done when:` line (and `Check:` if it
   has one). If the plan links to OVERVIEW.md or DESIGN.md, read the part it names. Read
   `planning/LESSONS.md` if it exists: those are mistakes this project already paid for.
2. **Write the test first.** One test per observable behaviour in the contract, named after the
   behaviour ("rejects an expired token with 401"), using the project's existing test framework and
   style. Look at a neighbouring test file before writing yours.
3. **Watch it fail, for the right reason.** Run only that test. It must fail because the behaviour is
   missing, not because of a typo, a bad import or a missing package. Fix the test until it fails
   the way you expect.
4. **Build the smallest thing that makes it pass.** Then run the whole test suite, not just yours.
5. **Tidy, then run everything again.**

Rules:
- A test that cannot fail is not a test. `expect(true)`, asserting what you just mocked, or a test
  with no assertion does not count.
- Never weaken, skip or delete an existing test to make yours pass. If an old test now describes
  the wrong behaviour because the task deliberately changes it, update its expectation and say so in
  your reply.
- For UI behaviour you cannot reasonably unit test, use the `check-in-browser` skill as the test,
  and still unit-test the logic underneath.
