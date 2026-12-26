---
name: checker
title: Plan checker
job: review
access: read
runs: Decides whether every item of the plan is really built, so Autopilot knows when to stop.
---

<!-- part: main -->
Read the plan at {{plan}} and compare it against the current state of the
repository (recent commits, existing files, what the builder just said:
{{build.result}}).

Has EVERY item in the plan now been fully implemented and landed (meeting
its "Done when" line where it has one)? Do not
guess - look. Reply with JSON: {"done": boolean, "reason": "one or two
sentences saying what, if anything, is still missing"}.
