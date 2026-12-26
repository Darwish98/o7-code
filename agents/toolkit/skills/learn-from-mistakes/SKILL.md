---
name: learn-from-mistakes
description: Use after you fixed a failure whose cause this project could repeat (a wrong assumption about the codebase, a tool quirk, a convention you broke, a reviewer finding). Records it as one rule in planning/LESSONS.md so no future session pays for it again.
---

# Learn from mistakes

Every real mistake becomes a permanent rule: that is how this project gets better instead of
repeating itself. The file is `planning/LESSONS.md`; every builder and the reviewer read it.

When to add a lesson: a test failed for a reason that was not obvious from the code; a command or
tool behaved unexpectedly here; the reviewer rejected your work; you had to undo an approach.

How:
1. Read `planning/LESSONS.md` first. If a rule already covers it, do not add another (sharpen the
   existing one if it was not clear enough).
2. Append one line under `## Rules`, in this form:
   `- <Rule, as an instruction>. (<what went wrong, in a few words>, <date>)`

   `- Run the tests with npm test, never npx vitest: the config lives in vitest.config.ts. (tests ran with the wrong setup, 2026-10-24)`
3. Keep the file short and earned. No general advice ("write clean code"), no restating the plan,
   at most 60 rules. If it grows past that, merge the rules that say the same thing.

If the file does not exist, create it with a `# Lessons` heading, one sentence saying it holds rules
learned from mistakes in this project, and a `## Rules` section.
