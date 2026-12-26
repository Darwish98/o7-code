---
name: sorter
title: Sorter
job: classify
access: read
runs: Works out which plan tasks need which others finished first, so unrelated tasks can be built at the same time.
---

<!-- part: main -->
These are the tasks of a software plan. For each one, list which others must be FINISHED before it can start,
because it uses what they build. Tasks that touch unrelated things need nothing from each other and can be
built at the same time: only list a real dependency, not an order that merely looks tidy. List direct
dependencies only. Do not read any files.

Reply as JSON: {"tasks": [{"id": "2", "needs": ["1"]}]}.

Tasks:
