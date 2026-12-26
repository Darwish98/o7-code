import { useEffect, useState, type JSX } from 'react'
import type { FlowSummary } from '../../../preload'
import { flowLevels, slugify, usdCeiling } from '../../../shared/flows/blueprint'
import { emptyBlueprint, fromPattern, PATTERNS } from '../../../shared/flows/patterns'
import { formatUsd } from '../../../shared/flows/runs'
import type { Blueprint } from '../../../shared/flows/schema'
import { Icon, type IconName } from '../components/Icon'
import { formatAgo } from '../lib/agentColor'
import { useNav } from '../nav'
import { STATUS_LABEL } from '../runs/RunDetail'
import { useRuns } from '../runs/RunsProvider'
import { KIND_ICON } from './BlueprintNodeView'

/** The shipped playbooks, most useful first, with the one line that sells each. */
const TEMPLATES: { pattern: Blueprint; icon: IconName; tagline: string }[] = [
  { pattern: PATTERNS[4], icon: 'zap', tagline: 'Works through your plan item by item: build, test, land, repeat.' },
  { pattern: PATTERNS[2], icon: 'shield', tagline: 'A builder in its own branch until your tests pass, then a reviewer signs off.' },
  { pattern: PATTERNS[3], icon: 'trophy', tagline: 'Several agents race the same task. A judge keeps the best passing branch.' },
  { pattern: PATTERNS[0], icon: 'bot', tagline: 'One lead agent that splits your brief across sub-agents of its own.' },
  { pattern: PATTERNS[1], icon: 'flag', tagline: 'Merge a branch in a scratch copy, test the result, then move the base.' }
]

const ICON_BY_NAME = new Map(TEMPLATES.map((t) => [t.pattern.name, t.icon]))

/** What a playbook guarantees, read from its shape rather than its description. */
export function traitsOf(bp: Blueprint): { label: string; tone: 'ok' | 'run' | 'muted' }[] {
  const out: { label: string; tone: 'ok' | 'run' | 'muted' }[] = []
  const has = (pred: (n: Blueprint['nodes'][number]) => boolean): boolean => bp.nodes.some(pred)
  const fan = bp.nodes.find((n) => n.kind === 'fanout')
  if (fan && fan.kind === 'fanout') out.push({ label: `${fan.config.count} in parallel`, tone: 'run' })
  if (has((n) => n.kind === 'agent' && n.config.worktree)) out.push({ label: 'Own branch', tone: 'muted' })
  if (has((n) => n.kind === 'gate' && n.config.check === 'command')) out.push({ label: 'Tests must pass', tone: 'ok' })
  if (has((n) => n.kind === 'gate' && n.config.check === 'human')) out.push({ label: 'Your approval', tone: 'ok' })
  if (has((n) => n.kind === 'join' && n.config.strategy === 'best')) out.push({ label: 'Judge picks', tone: 'run' })
  if (has((n) => n.kind === 'gate' && (n.config.check === 'agent' || n.config.check === 'plan'))) out.push({ label: 'Loops', tone: 'run' })
  if (has((n) => n.kind === 'land')) out.push({ label: 'Lands itself', tone: 'muted' })
  if (!has((n) => n.kind === 'gate')) out.push({ label: 'No gate', tone: 'muted' })
  return out
}

interface LibraryProps {
  options: { value: string; label: string }[]
  projectId: string
  onAddProject: () => Promise<void>
  flows: FlowSummary[]
  error: string
  onProject: (id: string) => void
  onOpen: (slug: string) => void
  onDelete: (f: FlowSummary) => void
  /** Saves a copy into the project and opens it in the editor. */
  onCreate: (b: Blueprint) => void
}

/** The Playbooks front page: what you can run, what each one guarantees, and
 *  what it costs at worst. The node editor is one click further, not the front door. */
export function Library({ options, projectId, onAddProject, flows, error, onProject, onOpen, onDelete, onCreate }: LibraryProps): JSX.Element {
  const nav = useNav()
  const runs = useRuns()
  const [loaded, setLoaded] = useState<Map<string, Blueprint>>(new Map())

  // The summaries carry no graph; the cards draw one, so read each file.
  useEffect(() => {
    let live = true
    void Promise.all(flows.filter((f) => !f.error).map(async (f) => [f.slug, await window.agentShip.loadFlow(projectId, f.slug)] as const)).then((all) => {
      if (!live) return
      setLoaded(new Map(all.flatMap(([slug, r]) => (r.ok ? [[slug, r.blueprint] as const] : []))))
    })
    return () => {
      live = false
    }
  }, [flows, projectId])

  const runTemplate = async (pattern: Blueprint): Promise<void> => {
    const slug = slugify(pattern.name)
    // Saved once; a copy already in the repo (maybe edited) is what runs.
    await window.agentShip.saveFlow(projectId, slug, fromPattern(pattern), null)
    nav.requestRun(projectId, slug)
  }

  const savedSlugs = new Set(flows.map((f) => f.slug))

  return (
    <div className="pb">
      <header className="pb-head">
        <div>
          <h1>Playbooks</h1>
          <p>Repeatable ways to put agents to work. Each one is a file in the repo, so your whole team runs the same one.</p>
        </div>
        <div className="pb-project">
          <label>
            <Icon name="folder" size={14} />
            <select value={projectId} onChange={(e) => onProject(e.target.value)} disabled={!options.length} aria-label="Project">
              {!projectId && <option value="">Choose a project…</option>}
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-ghost btn-icon" onClick={() => void onAddProject()} title="Add a project" aria-label="Add project">
            <Icon name="plus" size={16} />
          </button>
        </div>
      </header>

      {error && <div className="bp-error">{error}</div>}

      {!projectId ? (
        <div className="pb-empty">
          {options.length
            ? 'Choose a project. Playbooks are saved inside its repository.'
            : 'No projects yet. Add a git repository, or run claude inside one and it appears here.'}
        </div>
      ) : (
        <>
          {flows.length > 0 && (
            <section className="pb-section">
              <h2>
                In this project <span>{flows.length}</span>
              </h2>
              <ul className="pb-grid">
                {flows.map((f) => {
                  const bp = loaded.get(f.slug)
                  const last = runs.runFor(projectId, f.slug)
                  const ceiling = bp ? usdCeiling(bp) : null
                  return (
                    <li key={f.slug} className="pb-card">
                      <div className="pb-card-head">
                        <span className="pb-icon">
                          <Icon name={ICON_BY_NAME.get(f.name) ?? 'playbook'} size={18} />
                        </span>
                        <div className="pb-card-title">
                          <strong>{f.name}</strong>
                          <span>{f.error ? `Can't read this file: ${f.error}` : `${f.slug}.flow.json`}</span>
                        </div>
                        <button type="button" className="btn btn-ghost btn-icon pb-delete" onClick={() => onDelete(f)} aria-label={`Delete ${f.name}`} title="Delete this playbook from the repo">
                          <Icon name="trash" size={14} />
                        </button>
                      </div>
                      {bp && <StepChain bp={bp} />}
                      {bp && <Traits bp={bp} />}
                      <div className="pb-card-foot">
                        <span className="pb-stat">
                          {last ? (
                            <>
                              <span className={`pb-run-dot pb-run-${last.status}`} />
                              {STATUS_LABEL[last.status]} {formatAgo(last.endedAt ?? last.startedAt)} · {formatUsd(last.spentUsd)}
                            </>
                          ) : (
                            limitText(ceiling)
                          )}
                        </span>
                        <button type="button" className="btn btn-sm" onClick={() => onOpen(f.slug)} disabled={Boolean(f.error)}>
                          <Icon name="pencil" size={12} /> Edit
                        </button>
                        <button type="button" className="btn btn-sm btn-primary" onClick={() => nav.requestRun(projectId, f.slug)} disabled={Boolean(f.error)}>
                          <Icon name="play" size={11} /> Run
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          <section className="pb-section">
            <h2>Templates</h2>
            <ul className="pb-grid">
              {TEMPLATES.map(({ pattern, icon, tagline }) => {
                const ceiling = usdCeiling(pattern)
                const inRepo = savedSlugs.has(slugify(pattern.name))
                return (
                  <li key={pattern.name} className="pb-card pb-template">
                    <div className="pb-card-head">
                      <span className="pb-icon pb-icon-template">
                        <Icon name={icon} size={18} />
                      </span>
                      <div className="pb-card-title">
                        <strong>{pattern.name}</strong>
                        <span>{tagline}</span>
                      </div>
                    </div>
                    <StepChain bp={pattern} />
                    <Traits bp={pattern} />
                    <div className="pb-card-foot">
                      <span className="pb-stat">{limitText(ceiling)}</span>
                      <button type="button" className="btn btn-sm" onClick={() => onCreate(fromPattern(pattern))} title="Save an editable copy into this repo and open it">
                        Customize
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => void runTemplate(pattern)}
                        title={inRepo ? 'Runs the copy already saved in this repo' : 'Saves it into this repo, then shows exactly what will run'}
                      >
                        <Icon name="play" size={11} /> Run
                      </button>
                    </div>
                  </li>
                )
              })}
              <li className="pb-card pb-blank">
                <button type="button" onClick={() => onCreate(emptyBlueprint())}>
                  <Icon name="plus" size={20} />
                  <strong>Start from scratch</strong>
                  <span>An empty canvas with a trigger.</span>
                </button>
              </li>
            </ul>
          </section>
        </>
      )}
    </div>
  )
}

/** A playbook at a glance: one tile per step, coloured by kind, in run order.
 *  Steps that run side by side stack; names are on hover, not on the card. */
function StepChain({ bp }: { bp: Blueprint }): JSX.Element {
  const columns = flowLevels(bp)
  const steps = bp.nodes.filter((n) => n.kind !== 'trigger').length
  return (
    <div className="pb-chain" aria-label={`${steps} steps`}>
      {columns.map((col, i) => (
        <span key={i} className="pb-chain-col">
          {i > 0 && <span className="pb-chain-link" aria-hidden />}
          <span className="pb-chain-stack">
            {col.map((n) => (
              <span key={n.id} className={`pb-chain-step bp-k-${n.kind}`} title={n.label || n.kind}>
                <Icon name={KIND_ICON[n.kind]} size={12} />
                {n.kind === 'fanout' && <span className="pb-chain-count">×{n.config.count}</span>}
              </span>
            ))}
          </span>
        </span>
      ))}
      <span className="pb-chain-total">
        {steps} step{steps === 1 ? '' : 's'}
      </span>
    </div>
  )
}

/** The worst case, unless it is so large that only the limit you set means anything. */
function limitText(ceiling: number | null): string {
  if (ceiling === null) return 'No spending limit set'
  return ceiling > 50 ? 'Stops at your limit' : `At most ${formatUsd(ceiling)} a run`
}

function Traits({ bp }: { bp: Blueprint }): JSX.Element {
  return (
    <span className="pb-traits">
      {traitsOf(bp).map((t) => (
        <span key={t.label} className={`pb-trait pb-trait-${t.tone}`}>
          {t.label}
        </span>
      ))}
    </span>
  )
}
