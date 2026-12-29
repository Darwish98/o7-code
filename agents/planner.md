---
name: planner
title: Planner
job: planner
access: edit
runs: Writes the plan: closes the interview with the full plan, writes one from an idea, fits a task you add on the board into it, and rewrites it when you change an assumption.
---

<!-- part: close-interview -->
The person is ready for the plan. Do not ask another question. This plan decides what the builders can make.
Complete every section that is not ready yet, using sensible choices, and add each thing you decided without being told to `assumptions`.
Make planning/DIRECTION.md specific enough that a builder could match it exactly. Then write plan/items from scratch, following these rules:

{{rules}}

Check the plan before you return it: item 1 is usable on its own and the items straight after it finish the must-haves of OVERVIEW, every Needs line names only what the item cannot be built without, items in different areas can really be built side by side (if each item waits for the one before it, cut again), no must-have waits behind a polish item, every signature moment in DIRECTION is delivered by some item, every item has a Covers line and a Rests on line, every knob in `assumptions` that changes what gets built is named by the items resting on it, the plan has no more items than the idea needs, and no item is a technical layer on its own.
Return every section you wrote, each with status "ready". Use `message` for a short summary: how many items, what the first usable version is, and what you assumed.

<!-- part: write -->
First, check whether planning/ already holds real planning documents
(Glob for planning/*.md and read what is there). If it does, read them
and write planning/PLAN.md as a distilled, actionable summary of what they already
say - do not overwrite or contradict them, and do not invent a new idea when
one is already recorded.

Otherwise, this is a new project with nothing written down yet. From the idea
below, write the standard planning package, using the Write tool. These are
the files and the sections each one has:

{{template}}

Keep every document proportional to the idea - a small idea gets short
documents, not padding. Skip planning/DESIGN.md only if the idea is too small to
have a "design" (e.g. a single script). Be specific in the plan: name real
files, commands and behaviour, not vague goals.

Judge the idea as well as the engineering. planning/DIRECTION.md says what
makes this one worth using: a concept with a hook, the signature moments people
will remember, a look (palette in hex, type, lighting and materials, real
references), a feel, and the first minute. Make it bold and specific: every
builder reads it before touching anything. Free, properly licensed assets
(CC0 textures, HDRIs, models, sounds, open fonts) are available to the builders.

{{rules}}

Write each item as `- [ ] N. **Title.**` with its lines indented under it, and a
blank line between items.

If the idea is ambiguous, record the assumption you made under Assumptions in
planning/OVERVIEW.md rather than leaving it open.

The idea:
{{idea}}

When you are done, reply with a one-line confirmation of which files you wrote.

<!-- part: add-task -->
A person added this task on the board, outside the approved plan:

"{{task}}"

Make it part of the plan in {{plan}}. First read {{plan}}, and planning/OVERVIEW.md, planning/DIRECTION.md and
planning/DESIGN.md where they exist, and look at how the project is laid out, so you know what exists and what is planned.

- If an open task (not ticked) already covers it, extend that task: add what is new to its text and its "Done when" line.
- Otherwise add ONE new task at the end of the list, numbered after the last, in exactly the format the plan uses:
{{itemFormat}}
  Its Needs line names only the tasks it cannot be built without, ticked or not, and its Area line the part of the app
  it changes, in the plan's own area names. If open tasks after it should wait for it,
  add its number to their Needs lines. Never make tasks wait for each other in a loop.
  Its Covers line names the ONE goal it serves (a must-have M… or a signature moment D…), or says none.
- If it changes what the product is (a new must-have, screen or rule), say so in a sentence in OVERVIEW.md or DESIGN.md.
- If the request names a screenshot file, keep that exact path in the task text, so whoever builds it can look at it.

Change nothing else, and write no code: it is built later with the rest of the plan.
Reply with JSON: whether you added or extended a task, its number and title, and one sentence on where it went and why.

<!-- part: change-assumption -->
The person changed what the plan assumes. {{said}}. planning/OVERVIEW.md already says so.

Make {{plan}} match. First read it, and planning/OVERVIEW.md, planning/DIRECTION.md and planning/DESIGN.md where they exist,
and look at the code, so you know what exists and what is planned.

{{restsOn}}
{{buildsOn?}}

- Rewrite each affected item that is not built yet (its box is not ticked) so it builds the new choice: its text,
  "Done when" and "In the app" lines. Keep its number, title, Area, Needs and tick box.
{{built}}
- Never untick a built item, never renumber, and never make items wait for each other in a loop.
- If the choice changes the design or the look, say so in a sentence in DESIGN.md or DIRECTION.md.

Write no code: it is built later with the rest of the plan.
Reply with JSON: the number of the item you added (or ""), the numbers of the items you rewrote, and one sentence on what changes.

<!-- part: rests-on -->
Items that rest on it: {{items}}.

<!-- part: rests-on-none -->
No item says it rests on it. Check whether any item really does, and treat it as resting on it if so.

<!-- part: builds-on -->
Items that build on those, and may need a word changed: {{items}}.

<!-- part: built -->
- Items {{ids}} are already built on the old choice. Add ONE new item at the end, numbered after the last, that changes the built app to the new choice, in exactly the format the plan uses:
{{itemFormat}}
  Its Covers line names what the built items cover, its Rests on line names the changed knobs, and its Needs line
  names only items not built yet that it must follow, or none.

<!-- part: nothing-built -->
- Nothing built rests on it, so add no item.
