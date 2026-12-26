import { useEffect, useState, type JSX } from 'react'
import { CLAUDE, EFFORTS } from '../../../../config/models'
import {
  crossProblems,
  DEFAULTS,
  describeRouteValue,
  EFFORT_NAMES,
  FIELDS,
  GROUPS,
  problemWith,
  SECTIONS,
  type Field,
  type FieldValue,
  type GroupId,
  type Overrides,
  type Section
} from '../../../shared/configEdit'
import { QUALITIES, type Quality } from '../../../shared/models/router'
import { Icon, type IconName } from '../components/Icon'

const same = (a: Overrides, b: Overrides): boolean => {
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k])
}
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
const QUALITY_NAME: Record<Quality, string> = { fast: 'Fast', balanced: 'Balanced', best: 'Best' }
const GROUP_ICON: Record<GroupId, IconName> = { models: 'bot', limits: 'shield', rounds: 'retry', costs: 'receipt' }
const ROUTED = new Set(['plan', 'build', 'check'])
const groupOf = (f: Field): GroupId => SECTIONS.find((s) => s.id === f.section)!.group

type Put = (path: string, v: FieldValue) => void

/**
 * Settings, Advanced: the values in config/, in four pages (Models, Limits, Rounds, Costs) and a search across them.
 * Changes are saved apart from config/ (config-overrides.json in Agent Ship's data folder) and take effect when
 * Agent Ship next starts. A changed value is marked, and goes back to the built-in one in one click.
 */
export function AdvancedSettings(): JSX.Element {
  const running = window.agentShip.configRunning ?? {}
  const [saved, setSaved] = useState<Overrides | null>(null)
  const [draft, setDraft] = useState<Overrides>({})
  const [rejected, setRejected] = useState<string[]>([])
  const [group, setGroup] = useState<GroupId>('models')
  const [quality, setQuality] = useState<Quality>('balanced')
  const [query, setQuery] = useState('')

  useEffect(() => {
    void window.agentShip.savedConfig().then((s) => {
      setSaved(s)
      setDraft(s)
    })
  }, [])

  const value = (f: Field): FieldValue => draft[f.path] ?? DEFAULTS[f.path]
  const put: Put = (path, v) =>
    setDraft((d) => {
      const next = { ...d }
      if (v === DEFAULTS[path]) delete next[path]
      else next[path] = v
      return next
    })
  const reset = (paths: readonly string[]): void =>
    setDraft((d) => {
      const next = { ...d }
      for (const p of paths) delete next[p]
      return next
    })

  if (!saved) return <div className="adv">Loading…</div>

  const changes = Object.keys(draft).length
  const unsaved = !same(draft, saved)
  const restart = !unsaved && !same(saved, running)
  const cross = crossProblems(draft)
  const blocked = Object.keys(cross).length > 0
  const save = (): void => {
    void window.agentShip.saveConfig(draft).then((r) => {
      setSaved(r.saved)
      setDraft(r.saved)
      setRejected(r.rejected.map((x) => `${FIELDS.find((f) => f.path === x.path)?.label ?? x.path}: ${x.why}`))
    })
  }

  // What is on screen: the chosen page, or what matches the search across every page.
  const q = query.trim().toLowerCase()
  const matches = (f: Field, s: Section): boolean => !q || [f.label, f.hint ?? '', f.row ?? '', s.title].some((t) => t.toLowerCase().includes(q))
  const shown = SECTIONS.filter((s) => (q ? true : s.group === group))
    .map((s) => ({ s, fields: FIELDS.filter((f) => f.section === s.id && (ROUTED.has(s.id) ? f.col === quality : true) && matches(f, s)) }))
    .filter((x) => x.fields.length > 0)
  const routed = shown.some((x) => ROUTED.has(x.s.id))
  const changedIn = (g: GroupId): number => FIELDS.filter((f) => f.path in draft && groupOf(f) === g).length

  return (
    <div className="adv">
      <div className="adv-top">
        <div className="adv-groups" role="tablist" aria-label="Advanced settings">
          {GROUPS.map((g) => {
            const n = changedIn(g.id)
            const on = !q && g.id === group
            return (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={on}
                className={`adv-group${on ? ' adv-group-on' : ''}`}
                onClick={() => {
                  setGroup(g.id)
                  setQuery('')
                }}
              >
                <Icon name={GROUP_ICON[g.id]} size={14} />
                {g.title}
                {n > 0 && (
                  <i className="adv-count" aria-label={plural(n, 'change')}>
                    {n}
                  </i>
                )}
              </button>
            )
          })}
        </div>
        <label className="adv-find">
          <Icon name="search" size={13} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a setting" aria-label="Find a setting" />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear the search">
              <Icon name="x" size={12} />
            </button>
          )}
        </label>
      </div>

      <p className="adv-blurb">{q ? (shown.length ? `Settings matching “${query.trim()}”` : `No setting matches “${query.trim()}”.`) : GROUPS.find((g) => g.id === group)!.blurb}</p>

      {routed && (
        <div className="adv-quality">
          <span>Editing</span>
          <div className="adv-seg" role="radiogroup" aria-label="Quality">
            {QUALITIES.map((x) => {
              const n = FIELDS.filter((f) => f.col === x && f.kind === 'route' && f.path in draft).length
              return (
                <button key={x} type="button" role="radio" aria-checked={x === quality} className={x === quality ? 'on' : ''} onClick={() => setQuality(x)}>
                  {QUALITY_NAME[x]}
                  {n > 0 && <i className="adv-dot" aria-label={plural(n, 'change')} />}
                </button>
              )
            })}
          </div>
          <small>the quality you pick when you start a run</small>
        </div>
      )}

      {shown.map(({ s, fields }) => {
        const changed = fields.filter((f) => f.path in draft)
        return (
          <section key={s.id} className="adv-sec">
            <h4>
              {s.title}
              {changed.length > 0 && (
                <button type="button" className="adv-sec-reset" onClick={() => reset(changed.map((f) => f.path))}>
                  <Icon name="undo" size={11} /> Reset {changed.length > 1 ? `these ${changed.length}` : 'this'}
                </button>
              )}
            </h4>
            {s.id === 'prices' ? (
              <PriceTable fields={fields} value={value} put={put} draft={draft} />
            ) : (
              fields.map((f) => <Row key={f.path} f={f} v={value(f)} on={f.path in draft} put={put} cross={cross[f.path]} />)
            )}
          </section>
        )
      })}

      {rejected.length > 0 && <p className="adv-rejected">Not saved: {rejected.join('; ')}</p>}

      {(unsaved || restart || changes > 0) && (
        <div className={`adv-foot${unsaved ? ' adv-foot-unsaved' : restart ? ' adv-foot-restart' : ''}`} role="status">
          <Icon name={unsaved ? 'pencil' : restart ? 'check' : 'sliders'} size={14} />
          <span className="adv-said">
            {unsaved
              ? blocked
                ? 'Fix the value marked in red to save'
                : `${plural([...new Set([...Object.keys(draft), ...Object.keys(saved)])].filter((k) => draft[k] !== saved[k]).length, 'change')} not saved`
              : restart
                ? 'Saved. Restart Agent Ship to use them.'
                : `${plural(changes, 'setting')} changed from the built-in values`}
          </span>
          {unsaved && (
            <button type="button" className="btn btn-sm" onClick={() => setDraft(saved)}>
              Discard
            </button>
          )}
          {unsaved && (
            <button type="button" className="btn btn-sm btn-primary" onClick={save} disabled={blocked}>
              Save
            </button>
          )}
          {restart && (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void window.agentShip.relaunch()} title="Runs in progress stop where they are and can be resumed">
              <Icon name="retry" size={12} /> Restart now
            </button>
          )}
          {!unsaved && !restart && (
            <button type="button" className="btn btn-sm" onClick={() => reset(Object.keys(draft))} title="Every setting back to what Agent Ship comes with">
              <Icon name="undo" size={12} /> Reset all
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** One setting: its name and a few words on what it does, the control, and a way back to the built-in value. */
function Row({ f, v, on, put, cross }: { f: Field; v: FieldValue; on: boolean; put: Put; cross?: string }): JSX.Element {
  const [problem, setProblem] = useState<string | null>(null)
  const why = problem ?? cross ?? null
  const builtIn = DEFAULTS[f.path]
  const was = f.kind === 'route' ? describeRouteValue(builtIn) : f.kind === 'model' ? CLAUDE.names[builtIn as keyof typeof CLAUDE.names] : withUnit(f, shownNumber(f, builtIn))

  return (
    <div className={`adv-row adv-row-${f.kind}${on ? ' adv-on' : ''}${why ? ' adv-bad' : ''}`}>
      <div className="adv-name">
        <span className="adv-label">{f.kind === 'route' ? f.row : f.label}</span>
        <small>{why ? sentenceCase(why) : on ? `Built in: ${was}` : f.hint}</small>
      </div>
      {f.kind === 'route' ? (
        <>
          <ModelPick value={String(v).split('|')[0]} onPick={(m) => put(f.path, `${m}|${String(v).split('|')[1]}`)} label={f.row ?? f.label} />
          <EffortPick value={String(v).split('|')[1]} onPick={(e) => put(f.path, `${String(v).split('|')[0]}|${e}`)} label={f.row ?? f.label} />
        </>
      ) : f.kind === 'model' ? (
        <ModelPick value={String(v)} onPick={(m) => put(f.path, m)} label={f.label} />
      ) : (
        <Stepper f={f} v={v as number} put={put} onProblem={setProblem} />
      )}
      <button type="button" className="adv-reset" disabled={!on} onClick={() => put(f.path, builtIn)} title={on ? `Back to ${was}` : undefined} aria-label={`${f.label}: back to ${was}`}>
        <Icon name="undo" size={12} />
      </button>
    </div>
  )
}

const sentenceCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/** Haiku to Opus, cheapest first, as one row of buttons. */
function ModelPick({ value, onPick, label }: { value: string; onPick: (m: string) => void; label: string }): JSX.Element {
  return (
    <div className="adv-seg" role="radiogroup" aria-label={`${label}: model`}>
      {CLAUDE.tiers.map((t) => (
        <button key={t} type="button" role="radio" aria-checked={t === value} className={t === value ? 'on' : ''} onClick={() => onPick(t)}>
          {CLAUDE.names[t]}
        </button>
      ))}
    </div>
  )
}

/** How hard the model thinks: five bars, low to max, and the name of the one picked. */
function EffortPick({ value, onPick, label }: { value: string; onPick: (e: string) => void; label: string }): JSX.Element {
  const at = (EFFORTS as readonly string[]).indexOf(value)
  return (
    <div className="adv-effort">
      <div className="adv-bars" role="radiogroup" aria-label={`${label}: effort`}>
        {EFFORTS.map((e, i) => (
          <button key={e} type="button" role="radio" aria-checked={e === value} aria-label={EFFORT_NAMES[e]} title={EFFORT_NAMES[e]} className={i <= at ? 'on' : ''} style={{ height: 6 + i * 3.5 }} onClick={() => onPick(e)} />
        ))}
      </div>
      <span>{EFFORT_NAMES[value] ?? value}</span>
    </div>
  )
}

/** The value as shown: divided by its scale, with thousands separated (400,000). */
function shownNumber(f: Field, x: FieldValue): string {
  if (typeof x !== 'number') return String(x)
  const n = +(x / (f.scale ?? 1)).toPrecision(6)
  return Math.abs(n) >= 10_000 ? n.toLocaleString('en-US', { maximumFractionDigits: 6 }) : String(n)
}

/** What a person typed, as a number: separators and spaces allowed. */
const typed = (t: string): number => (t.trim() === '' ? NaN : Number(t.replace(/[,\s]/g, '')))

/** "$10", "30 min", "400000 tokens". */
const withUnit = (f: Field, n: string): string => (f.unit === '$' ? `$${n}` : f.unit ? `${n} ${f.unit}` : n)

/** A number with - and + either side, typed over when that is quicker. A value out of range is said, never kept. */
function Stepper({ f, v, put, onProblem, compact }: { f: Field; v: number; put: Put; onProblem?: (p: string | null) => void; compact?: boolean }): JSX.Element {
  const scale = f.scale ?? 1
  const [text, setText] = useState(shownNumber(f, v))
  useEffect(() => setText(shownNumber(f, v)), [v]) // eslint-disable-line react-hooks/exhaustive-deps
  const saveOf = (shown: number): number => +(shown * scale).toPrecision(12)
  const problem = !Number.isFinite(typed(text)) ? 'a number is needed' : problemWith(f.path, saveOf(typed(text)))
  useEffect(() => onProblem?.(problem), [problem]) // eslint-disable-line react-hooks/exhaustive-deps

  const shown = v / scale
  const step = f.step ?? (f.integer ? 1 : Math.abs(shown) >= 10 ? 1 : Math.abs(shown) >= 1 ? 0.5 : 0.05)
  const lo = f.min !== undefined ? f.min / scale : -Infinity
  const hi = f.max !== undefined ? f.max / scale : Infinity
  const nudge = (dir: 1 | -1): void => {
    const next = Math.min(hi, Math.max(lo, +(shown + dir * step).toPrecision(12)))
    if (problemWith(f.path, saveOf(next)) === null) put(f.path, saveOf(next))
  }
  const box = (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      aria-label={f.label}
      onChange={(e) => {
        setText(e.target.value)
        const n = typed(e.target.value)
        if (Number.isFinite(n) && problemWith(f.path, saveOf(n)) === null) put(f.path, saveOf(n))
      }}
      onBlur={() => problem && setText(shownNumber(f, v))}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          nudge(e.key === 'ArrowUp' ? 1 : -1)
        }
      }}
      title={compact && problem ? sentenceCase(problem) : undefined}
    />
  )
  if (compact) return <span className={`adv-cell${problem ? ' adv-bad' : ''}`}>{box}</span>
  return (
    <div className="adv-numwrap">
      <small className="adv-pre">{f.unit === '$' ? '$' : ''}</small>
      <div className="adv-step">
        <button type="button" onClick={() => nudge(-1)} disabled={shown - step < lo - 1e-9} aria-label={`Less ${f.label}`}>
          −
        </button>
        {box}
        <button type="button" onClick={() => nudge(1)} disabled={shown + step > hi + 1e-9} aria-label={`More ${f.label}`}>
          +
        </button>
      </div>
      <small>{f.unit === '$' ? '' : (f.unit ?? '')}</small>
    </div>
  )
}

/** OpenAI prices: a row per model, a column per kind of token. */
function PriceTable({ fields, value, put, draft }: { fields: readonly Field[]; value: (f: Field) => FieldValue; put: Put; draft: Overrides }): JSX.Element {
  const rows = [...new Set(fields.map((f) => f.row!))]
  const cols = [...new Set(fields.map((f) => f.col!))]
  return (
    <table className="adv-table">
      <thead>
        <tr>
          <th />
          {cols.map((c) => (
            <th key={c}>{c}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row}>
            <th scope="row">{row}</th>
            {cols.map((c) => {
              const f = fields.find((x) => x.row === row && x.col === c)
              return (
                <td key={c} className={f && f.path in draft ? 'adv-on' : ''}>
                  {f && <Stepper f={f} v={value(f) as number} put={put} compact />}
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
