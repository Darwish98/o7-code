// The blueprint file format. A blueprint is a plain JSON file kept in the repo
// (`<repo>/.agentship/flows/<name>.flow.json`), so it is diffable, reviewable
// and shareable. Everything that reads one goes through `parseBlueprint`, so
// a hand-edited or foreign file can never reach the editor half-valid.
import { z } from 'zod'
import { SCHEMA_VERSION } from './blueprint'
import { CLAUDE, EFFORTS } from '../../../config/models'

export const budgetSchema = z.object({
  /** Enforced between steps: a step that ends over this stops the run. */
  maxTokens: z.number().int().positive().optional(),
  /** Enforced natively (`--max-budget-usd`) per model call. The CLI checks it
   *  after each call, so a run stops within one call of the cap. */
  maxUsd: z.number().positive().optional(),
  maxMinutes: z.number().positive().optional(),
  maxRetries: z.number().int().min(0).max(100).optional()
})

/** A tier Agent Ship no longer offers (Fable) reads as the one that replaced it, so a flow saved with it still loads. */
const unretire = (v: unknown): unknown => (typeof v === 'string' && Object.hasOwn(CLAUDE.retired, v) ? CLAUDE.retired[v] : v)
const modelSchema = z.preprocess(unretire, z.enum(['default', ...CLAUDE.tiers]))

/** Ask the router (shared/models/router.ts) instead of naming a model: it picks model and effort for this
 *  role and task, climbs on each retry, and steps routine work down when the limit is close. */
const routeSchema = z.object({
  role: z.enum(['interview', 'director', 'planner', 'build', 'review', 'qa', 'merge', 'classify']),
  quality: z.enum(['fast', 'balanced', 'best']).optional(),
  kind: z.enum(['slice', 'core', 'feature', 'ui', 'polish', 'integration', 'mechanical']).optional(),
  size: z.enum(['S', 'M', 'L']).optional(),
  dependents: z.number().int().min(0).max(1000).optional(),
  floor: z.object({ model: z.preprocess(unretire, z.enum(CLAUDE.tiers)), effort: z.enum(EFFORTS) }).optional()
})
export type RouteConfig = z.infer<typeof routeSchema>

const triggerConfig = z.object({ type: z.literal('manual') })

const agentConfig = z.object({
  /** A plan file (a repo-relative path, may be `{{plan}}`) whose `- [ ]` items this step keeps working through: when the
   *  agent finishes one and ticked it, the engine asks the SAME session for the next, instead of ending the step. */
  continuePlan: z.string().max(500).optional(),
  /** At most this many items in one session (default 8). */
  maxRounds: z.number().int().min(1).max(40).optional(),
  /** Stop continuing, so the next step starts a fresh context, once the session has used this many tokens (default 400,000). */
  rotateTokens: z.number().int().positive().optional(),
  role: z.string().max(80),
  model: modelSchema.default('default'),
  /** May contain `{{variable}}` placeholders, see `templateVars`. */
  prompt: z.string().max(20_000),
  /** Run in its own git worktree/branch. Parallel writers must. */
  worktree: z.boolean().default(false),
  /**
   * Agent Ship starts the project's app (in a scratch copy, with its dependencies) before the step, and tells the
   * agent where it runs ({{running}} in the prompt): an agent that cannot install or start anything (Codex's
   * sandbox) can still use the real thing. Stopped when the step ends.
   */
  serve: z.boolean().optional(),
  /**
   * The plan tasks this step builds, ticked by Agent Ship once it succeeds if the agent did not tick them (some
   * agents forget): the plan file and the task numbers, both templates ("{{plan}}", "{{ids}}").
   */
  tick: z.object({ plan: z.string(), ids: z.string() }).optional(),
  /** read = may only look. edit = may modify files in its working directory
   *  (Claude Code's acceptEdits mode). Containment comes from the worktree. */
  access: z.enum(['read', 'edit']).default('read'),
  /** Tool allow-list. Empty = the session's normal permission behaviour. */
  tools: z.array(z.string().max(120)).max(50).default([]),
  /** JSON Schema (as text) the result must satisfy. Empty = free text. */
  outputSchema: z.string().max(10_000).default(''),
  /** Load Agent Ship's brain into this step: skills (test first, verify before done, ask when stuck,
   *  learn from mistakes...), a second-look helper agent and a hook that refuses edits switching tests off (agents/toolkit). */
  brain: z.boolean().optional(),
  /** MCP servers from Agent Ship's vetted catalogue (shared/toolkit.ts): docs = Context7, browser = Playwright. */
  mcp: z.array(z.enum(['docs', 'browser'])).max(4).optional(),
  /** Instructions that are the same for every task. Sent in the system prompt, so later tasks read them from cache. */
  system: z.string().max(20_000).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  /** Offer this edit step only the tools a builder uses: unused tool definitions are the largest cost in every request. */
  leanTools: z.boolean().optional(),
  /** When set, the router picks model and effort for every attempt, and `model` / `effort` are ignored. */
  route: routeSchema.optional()
})

const fanoutConfig = z.object({
  count: z.number().int().min(2).max(16).default(3)
})

const joinConfig = z.object({
  strategy: z.enum(['all', 'first', 'quorum', 'best']).default('all'),
  quorum: z.number().int().min(1).max(16).default(2),
  /** What makes one contender better than another. Used by `best`, whose
   *  judge is an agent that reads each passing branch's diff. */
  criteria: z.string().max(2_000).default('')
})

const gateConfig = z.object({
  check: z.enum(['command', 'human', 'agent', 'plan']).default('command'),
  /** Shell command; exit 0 = pass. Used when check = command. */
  command: z.string().max(2_000).default(''),
  /** A recognised test runner that ran ZERO tests fails the gate, even at exit 0
   *  (`--passWithNoTests`, "No test files found"). A gate that verifies nothing
   *  is not a gate. Unset means off: a project may deliberately have no tests. */
  requireTests: z.boolean().optional(),
  /**
   * check = command: a failure is only believed when it is real. One test command at a time per project, a failure is
   * run once more (a test that passes the second time was flaky), and a merged result that fails is compared with the
   * base branch on its own.
   */
  steady: z.boolean().optional(),
  /** check = command: first bring the branch up to date with this one (may be `{{base}}`). Conflicts go to the step that built it. */
  freshBase: z.string().max(200).optional(),
  /** Used when check = plan: the plan file whose `- [ ]` / `- [x]` items are counted (a
   *  repo-relative path, may be `{{plan}}`). Passes when none is left unticked. No agent, no cost. */
  planFile: z.string().max(500).optional(),
  /** What the reviewer should look at. Used when check = human. */
  instructions: z.string().max(2_000).default(''),
  /** What to judge, and how to answer. Used when check = agent: an agent
   *  reads whatever it needs (the repo, a file, an earlier node's result) and
   *  must reply pass/fail - this is the loop primitive "keep working until
   *  X" is built from, reusing the gate's own retry cap as the loop's cap. */
  agentPrompt: z.string().max(20_000).default(''),
  agentModel: modelSchema.default('default'),
  /** Tool allow-list for the judging agent (Read/Glob/Grep are always on). */
  agentTools: z.array(z.string().max(120)).max(50).default([]),
  /** check = agent: the router picks the judge's model and effort, and `agentModel` is ignored. */
  agentRoute: routeSchema.optional(),
  /** check = agent: MCP servers the judge may use, e.g. a browser to look at what was built. */
  agentMcp: z.array(z.enum(['docs', 'browser'])).max(4).optional(),
  /** check = agent: Agent Ship starts the app for the judge, as `serve` does for an agent step ({{running}}). */
  agentServe: z.boolean().optional(),
  /** check = agent: a "not done" goes back to the step before as a REPAIR (its own session resumes with
   *  the reason), instead of starting it afresh. A reviewer, rather than a loop's stopping test. */
  repairOnFail: z.boolean().optional(),
  /** check = human: only stop when the step before ended with a `QUESTION:` line. The person's answer is
   *  sent back to that step's own session; with no question the gate passes at once, for free. */
  askOnly: z.boolean().optional()
})

const mergeConfig = z.object({
  baseBranch: z.string().max(200).default('main'),
  resolveConflicts: z.boolean().default(true),
  /** Brief for the agent that lands the branches and resolves conflicts. */
  resolverPrompt: z.string().max(20_000).default(''),
  /** The merge commit's message. Plan tasks put their number in it, so any line of code can be traced to its task. */
  message: z.string().max(2000).optional(),
  /** What the work is for, told to an agent that has to settle conflicts with it. */
  about: z.string().max(4000).optional()
})

const landConfig = z.object({
  /** The branch that is advanced to the tested merge result. */
  baseBranch: z.string().max(200).default('main')
})

const nodeBase = {
  id: z.string().min(1).max(64),
  label: z.string().max(80).default(''),
  position: z.object({ x: z.number(), y: z.number() }),
  budget: budgetSchema.optional()
}

export const nodeSchema = z.discriminatedUnion('kind', [
  z.object({ ...nodeBase, kind: z.literal('trigger'), config: triggerConfig }),
  z.object({ ...nodeBase, kind: z.literal('agent'), config: agentConfig }),
  z.object({ ...nodeBase, kind: z.literal('fanout'), config: fanoutConfig }),
  z.object({ ...nodeBase, kind: z.literal('join'), config: joinConfig }),
  z.object({ ...nodeBase, kind: z.literal('gate'), config: gateConfig }),
  z.object({ ...nodeBase, kind: z.literal('merge'), config: mergeConfig }),
  z.object({ ...nodeBase, kind: z.literal('land'), config: landConfig })
])

export const edgeSchema = z.object({
  id: z.string().min(1).max(140),
  from: z.string().min(1).max(64),
  to: z.string().min(1).max(64),
  /** What travels along the edge. */
  type: z.enum(['artifact', 'branch', 'verdict', 'control']).default('artifact'),
  /** Only meaningful out of a gate: follow on pass, on fail, or always. */
  condition: z.enum(['always', 'pass', 'fail']).default('always')
})

export const inputSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,40}$/),
  label: z.string().max(80).default(''),
  required: z.boolean().default(true)
})

export const blueprintSchema = z.object({
  schemaVersion: z.number().int().default(SCHEMA_VERSION),
  name: z.string().min(1).max(80),
  description: z.string().max(500).default(''),
  /** Bumped by the author when the flow's meaning changes (not on every
   *  autosave); a run records the version it executed. */
  version: z.number().int().min(1).default(1),
  defaultBudget: budgetSchema.default({}),
  inputs: z.array(inputSchema).max(20).default([]),
  nodes: z.array(nodeSchema).max(200),
  edges: z.array(edgeSchema).max(600)
})

export type Budget = z.infer<typeof budgetSchema>
export type BlueprintNode = z.infer<typeof nodeSchema>
export type BlueprintEdge = z.infer<typeof edgeSchema>
export type Blueprint = z.infer<typeof blueprintSchema>
export type NodeKind = BlueprintNode['kind']

export type ParseResult = { ok: true; blueprint: Blueprint } | { ok: false; error: string }

/** Older files are upgraded here. Version 1 is the first, so this is the seam
 *  where a future migration goes rather than something that does work today. */
function migrate(raw: unknown): unknown {
  return raw
}

export function parseBlueprint(raw: unknown): ParseResult {
  const parsed = blueprintSchema.safeParse(migrate(raw))
  if (parsed.success) {
    if (parsed.data.schemaVersion > SCHEMA_VERSION) {
      return {
        ok: false,
        error: `Made by a newer Agent Ship (schema v${parsed.data.schemaVersion}); this build reads v${SCHEMA_VERSION}.`
      }
    }
    return { ok: true, blueprint: parsed.data }
  }
  const issue = parsed.error.issues[0]
  const where = issue?.path.length ? ` at ${issue.path.join('.')}` : ''
  return { ok: false, error: `${issue?.message ?? 'Invalid blueprint'}${where}` }
}
