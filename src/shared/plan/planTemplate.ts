// The one shape every project's planning takes. Four documents, each a fixed
// list of sections with a one-line hint of what belongs there. "Write a plan",
// "Paste a plan" and the interview all read this, so a project planned any of
// those ways looks the same and the Autopilot plan-check can rely on it.

/** The one folder every project keeps its planning in. */
export const PLANNING_DIR = 'planning'
export const OVERVIEW_FILE = `${PLANNING_DIR}/OVERVIEW.md`
export const DESIGN_FILE = `${PLANNING_DIR}/DESIGN.md`
/** The concept, look and feel every builder reads before touching anything. */
export const DIRECTION_FILE = `${PLANNING_DIR}/DIRECTION.md`
/** What the Board's Autopilot switch reads and writes by default. */
export const PLAN_FILE = `${PLANNING_DIR}/PLAN.md`
/** Where projects set up before the planning/ standard kept their plan. Still
 *  read, never written. */
export const LEGACY_PLAN_FILE = 'PLAN.md'

export type PlanDocId = 'overview' | 'direction' | 'design' | 'plan'

export interface PlanSection {
  /** Stable id: the interview tracks its progress per section by this. */
  id: string
  title: string
  /** One line: what belongs here. Shown to the person and to the agent. */
  hint: string
  /** A plan without this is not buildable; the interview must fill it (or mark an assumption). */
  required: boolean
}

export interface PlanDoc {
  id: PlanDocId
  file: string
  title: string
  /** What the document is for. */
  purpose: string
  sections: readonly PlanSection[]
}

export const PLAN_TEMPLATE: readonly PlanDoc[] = [
  {
    id: 'overview',
    file: OVERVIEW_FILE,
    title: 'Overview',
    purpose: 'The why, for a person to read: what this is, for whom, and where it is going.',
    sections: [
      { id: 'goal', title: 'Goal', hint: 'What this is and the problem it solves, in a few sentences.', required: true },
      { id: 'users', title: 'Users', hint: 'Who uses it and what they are trying to do.', required: true },
      { id: 'must-haves', title: 'Must-haves', hint: 'What has to work for this to be worth shipping, as a numbered list. Start each with a short plain name of what a person can do, in bold, then a colon (**Add a to-do:** …). Plan items name them M1, M2 … in this order.', required: true },
      { id: 'non-goals', title: 'Non-goals', hint: 'What this deliberately will not do. The boundary of the first version.', required: true },
      { id: 'done-when', title: 'Done when', hint: 'Observable, checkable criteria for the whole project being finished.', required: true },
      { id: 'roadmap', title: 'Roadmap', hint: 'Phases in order, each independently useful.', required: true },
      { id: 'assumptions', title: 'Assumptions', hint: 'Anything decided without being told, so it can be corrected. Each one with a real alternative is a line like "- A1 Currency: € | $ | £": the option in use first, then the alternatives, and "(me and a partner needs A3 = synced)" when an option forces another. One the person picked or confirmed starts with "✓" ("- ✓ A2 Adding tags: inline #tags | a separate field"), its option first; never write "(chosen)".', required: false }
    ]
  },
  {
    id: 'direction',
    file: DIRECTION_FILE,
    title: 'Direction',
    purpose: 'What makes this one worth using: the concept, the look and the feel that everything built must match.',
    sections: [
      { id: 'concept', title: 'Concept', hint: 'The idea in one line, and what makes it different from every other one like it.', required: true },
      { id: 'moments', title: 'Signature moments', hint: 'The three to five moments people will remember, described as they happen, as a list. Start each with a short plain name that says what happens, in bold, then a colon (**Ticking draws an ink line:** …, not a poetic title like **The pen stroke:**). Plan items name them D1, D2 … in this order.', required: true },
      { id: 'look', title: 'Look', hint: 'Mood, palette (hex), type, lighting and materials, and references by name.', required: true },
      { id: 'feel', title: 'Feel', hint: 'How it answers every action: motion, feedback, sound, pacing.', required: true },
      { id: 'first-minute', title: 'First minute', hint: 'What a newcomer sees and does first, and how they learn without a manual.', required: true },
      { id: 'assets', title: 'Assets', hint: 'Where visuals and sounds come from: drawn in code, free licensed assets (named sources), or both.', required: false }
    ]
  },
  {
    id: 'design',
    file: DESIGN_FILE,
    title: 'Design',
    purpose: 'The mechanism: how the pieces fit, what was chosen and why. Proportional to the idea.',
    sections: [
      { id: 'stack', title: 'Stack', hint: 'Languages, frameworks, services and tools, and why these.', required: true },
      { id: 'mechanism', title: 'How it works', hint: 'The main pieces and how they fit together.', required: true },
      { id: 'constraints', title: 'Constraints', hint: 'Budget, platform, performance, compatibility, deadlines.', required: false },
      { id: 'risks', title: 'Risks and open questions', hint: 'What could go wrong or is still undecided, honestly.', required: false }
    ]
  },
  {
    id: 'plan',
    file: PLAN_FILE,
    title: 'Plan',
    purpose: 'What is left, in build order. The agents build from it, one task at a time.',
    sections: [
      { id: 'items', title: 'Items', hint: 'Numbered, independently buildable and landable, earlier items unblocking later ones.', required: true },
      { id: 'out-of-loop', title: 'Not part of this build loop', hint: 'Things that need a person, not a build/test/land cycle.', required: false }
    ]
  }
]

export function planDoc(id: PlanDocId): PlanDoc {
  return PLAN_TEMPLATE.find((d) => d.id === id)!
}

/** The format every PLAN item follows. The `- [ ]` box is how Autopilot tracks
 *  progress (it ticks `- [x]` when an item lands, and stops when none is left); the
 *  "Done when" line is what the final plan-check reads to confirm an item is real. */
export const PLAN_ITEM_FORMAT = [
  '- [ ] 1. **Short title.** What to build, naming real files, commands and behaviour.',
  '      Why: one line, or a link to the section of OVERVIEW/DIRECTION/DESIGN it comes from.',
  '      Done when: one concrete condition a test can check (a command that passes, a behaviour it observes).',
  '      In the app: what a person does and sees when it works.',
  '      Covers: M1, M2',
  '      Rests on: A1',
  '      Kind: slice · Size: M',
  '      Area: all',
  '      Needs: none'
].join('\n')

/**
 * How a plan is cut into items. The interview, "Write a plan" and every planner
 * follow these, because how the work is cut decides what the builders can make.
 */
export const PLAN_RULES = [
  'How to write the plan\'s items:',
  '1. Item 1 is the first usable version (Kind: slice): the must-haves that only make sense together, working end to',
  '   end in their simplest form, with the look from DIRECTION.md already started. A person handed only item 1 can',
  '   use it for what they asked for. Not scaffolding and not one module. In a small idea that is every must-have. In',
  '   a larger one, a must-have that stands on its own once that works (another provider, sharing, an installer, more',
  '   languages) gets its own item straight after, needing only item 1: more than about six separate parts in item 1',
  '   is too much for one agent to do well in one session. What is costly to add later (the text in string files, a',
  '   layout that can mirror) is still prepared in item 1.',
  '2. Order the items by what a person would miss most: must-haves first, then the signature moments, then the',
  '   finish. The build can stop after any item, when its money runs out, and what has landed by then must be the',
  '   most useful product that money could buy. Nothing a person asked for waits behind a refinement.',
  '3. Write as few items as the idea needs. Every item costs a fresh agent, a review and a landing before any',
  '   building starts, so a small idea is 2 to 4 items and even a large one rarely needs more than 8. Put small',
  '   related things for the same goal in one item instead of giving each its own. Small things for different',
  '   goals belong in item 1.',
  '4. Cut by what a person gets, not by technical layer. Each item adds something a person can see or do, with its',
  '   logic, its interface and its tests together. Never "physics module", "renderer module", then "wire it',
  '   together".',
  '5. The signature moments and the finish are part of the build, not extras (Kind: polish): the feedback, motion,',
  '   sound and details that make it feel good. Group them into one or two items after the must-haves.',
  '6. Each item is small enough for one agent in one session, and has a "Done when" line a test can check, an',
  '   "In the app" line saying what a person does and sees, a line with "Kind:" (slice, core, feature, ui, polish,',
  '   integration or mechanical) and "Size:" (S, M or L), an "Area:" line and a "Needs:" line (rule 7).',
  '   Size is the work, not its importance: S is a few files a developer would finish in an hour or two (a whole',
  '   calculator or to-do list, one form), M a screen or system with several parts, L many files or a hard system.',
  '7. "Needs:" is only for what an item cannot be built without: it uses what the other makes. When the other fails,',
  '   this one is stuck, so never use it for a tidy order. Items that only change the same part of the app say so',
  '   with "Area:" instead: one or two short names for the parts they change (map, sign-in, export), the same names',
  '   throughout the plan, "all" for item 1 and for what goes across everything. Items in one area take turns, and one',
  '   agent can build several of them in a session. Items in different areas are built at the same time.',
  '   Plan for that: item 1 gives each later goal a place of its own (its own component, layer, panel or module, wired',
  '   in where it will show) and names those files, so that later items mostly work in their own. When the items end',
  '   up in one long queue, each waiting for the one before, look again: aim for two or three areas side by side.',
  '8. "Not part of this build loop" is only for what truly needs a person (accounts, payments, publishing). Trying',
  '   the result out and judging how it looks happen in the loop.',
  '9. Every item says why it exists and what it depends on. "Covers:" names the must-haves (M1, M2 … in the order of',
  '   OVERVIEW.md) and signature moments (D1, D2 … in the order of DIRECTION.md) it delivers. "Rests on:" names the',
  '   assumptions (A1, A2 …) it would change with if a person flipped one, or says "none". Together they let a',
  '   person point at any part of the app and see why it is there, and see what a changed decision would touch.',
  '10. Each goal gets its own row on the person\'s board, so after item 1 every item covers exactly one goal: one',
  '   must-have (M) or one signature moment (D) on its "Covers:" line. Item 1 is the foundation and may cover many.',
  '   When two goals need the same thing and it does not fit in item 1, give it to the goal that comes first and',
  '   let the other goal\'s item need it. An item that delivers no goal (a chore) says "Covers: none".',
  '11. AI models, libraries and services move faster than what you remember. Never name an exact version from memory:',
  '   look it up (WebSearch, the company\'s own docs), or, where you cannot, name the family ("the newest Claude',
  '   Sonnet") and say the builder takes its current id from the docs.'
].join('\n')

/** The empty document, headings and hints only: what "Paste a plan" and a
 *  person starting by hand begin from. */
export function templateMarkdown(id: PlanDocId, projectName = ''): string {
  const doc = planDoc(id)
  const head = `# ${projectName ? `${projectName} - ` : ''}${doc.title}\n\n${doc.purpose}\n`
  if (id === 'plan') {
    return `${head}\n## Items\n\n${PLAN_ITEM_FORMAT}\n\n## Not part of this build loop\n\n_${planDoc('plan').sections[1].hint}_\n`
  }
  const body = doc.sections.map((s) => `## ${s.title}\n\n_${s.hint}_\n`).join('\n')
  return `${head}\n${body}`
}

/** The template described in words, for an agent's prompt. */
export function templateForPrompt(): string {
  const lines: string[] = []
  for (const doc of PLAN_TEMPLATE) {
    lines.push(`${doc.file} - ${doc.purpose}`)
    for (const s of doc.sections) lines.push(`  - ${s.title}${s.required ? '' : ' (optional)'}: ${s.hint}`)
    if (doc.id === 'plan') {
      lines.push('  Each item follows this format:')
      for (const l of PLAN_ITEM_FORMAT.split('\n')) lines.push(`    ${l}`)
    }
  }
  return lines.join('\n')
}
