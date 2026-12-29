---
name: merger
title: Merger
job: merge
access: edit
runs: Lands finished work: settles merge conflicts, and repairs a merged result whose tests fail, without weakening a test.
---

<!-- part: resolve -->
Two pieces of finished work changed the same files. You are in a scratch copy of the repository with a git merge of
"{{branch}}" into "{{baseBranch}}" in progress, and these files still conflict:
{{conflicts}}

What "{{branch}}" is for:
{{theirs}}

What landed on "{{baseBranch}}" in the meantime, in these files:
{{ours}}

Settle every file so that BOTH pieces of work still do what they are for. The markers show our side, then what both
started from (after `|||||||`), then theirs: read the three to see what each side changed. Usually both changes belong:
keep both. Where the two really disagree, keep the behaviour that serves both descriptions above and adapt the calls
around it. Never take one side whole and drop the other's work.

Work fast: `git diff` shows every open conflict at once. Settle one file completely, `git add` it, then go to the next,
so nothing finished is lost if you are stopped. Read other files only to answer a real question. For a list both sides
added to (translations, routes, exports), one script over the file is quicker than many edits. A file deleted on one
side and changed on the other: `git rm` it if its job moved elsewhere, and carry the change over to where it went.

When no markers are left, check that each file still parses (the type checker, if the project has one and it is quick).
Do NOT run the whole test suite, commit, push, rebase, abort or switch branches: that happens after you.

Reply with one short paragraph: what the two sides disagreed on, and what you kept.

<!-- part: resolve-rest -->
A git merge of "{{branch}}" into "{{baseBranch}}" is in progress in your working directory, a scratch copy of the
repository. Another agent settled most of it. These files are left:
{{conflicts}}

What it said before it stopped:
{{said}}

What "{{branch}}" is for:
{{theirs}}

What landed on "{{baseBranch}}" in the meantime:
{{ours}}

Settle each one so that both pieces of work still do what they are for, looking at how the files already settled
combine them (`git diff --cached`). There is always an answer: when the sides truly disagree, choose the one that serves
both descriptions best and say which you chose. Remove every marker and `git add` each file as you finish it. Do NOT
commit, push, rebase, abort or switch branches: that happens after you. Reply with one short paragraph.

<!-- part: repair -->
The branch "{{branch}}" has been merged into a scratch copy of "{{base}}" (your working directory;
nothing is committed to "{{base}}" yet) and the tests FAIL on the merged result.

{{firstStep}}
0. Nothing is wrong with the code or the tests. The failure was environmental: a timeout on a slow machine,
   a locked or half-deleted temp file (EPERM, EBUSY), a port already in use. If the tests pass when you run them
   again, or the failing assertion is only about elapsed time, change NOTHING and say so.
1. The code is wrong. The failing test describes behaviour that should still hold. Fix the code.
2. The test is out of date. The change intentionally altered what the test asserts. Update the test.

When a test fails because two pieces of work now meet (one renamed what the other calls, both added the same thing),
fix the code so both still work. To decide between 1 and 2, find out what the change was for: `git diff HEAD^1 HEAD` shows what the branch
changed against "{{base}}"; `git log` shows its commits. Read the project's intent too: planning/PLAN.md (or a
root PLAN.md) and any other markdown under planning/ or docs/, if they exist.

Rules:
- Prefer fixing the code whenever the test reflects behaviour the plan still wants.
- Update a test only when the change deliberately changed what it checks, and keep it as strict as it was.
- Never delete a test, skip it, loosen an assertion, or special-case the test to make it pass.
- Make the smallest change that makes the tests honestly pass. Do not refactor anything else.
- Do not commit, push, rebase or switch branches; the caller commits your edits.

Reply with one short paragraph: which tests failed, whether you changed the code, the tests, or nothing, and why.

<!-- part: repair-run-tests -->
First run `{{tests}}` yourself and look at what fails. Then decide which of these is true:

<!-- part: repair-no-tests -->
Look at what fails, then decide which of these is true:
