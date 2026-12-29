import { openSignIn, useSignIn } from '../components/SignIn'
import { useCallback, useEffect, useState, type DragEvent, type JSX } from 'react'
import { PROVIDERS, providerInfo, type Job, type ModelSettings, type ProviderId } from '../../../shared/models/providers'
import { describeOpenaiLadder, openaiModelFor } from '../../../shared/models/ladder'
import { Icon } from '../components/Icon'
import { refreshModelNews, useModelNews } from '../components/useModelNews'
import { MODELS_CHANGED } from '../rail/UsageGauge'

type State = 'ready' | 'signed-out' | 'missing' | 'unknown' | 'coming'
interface ModelCard {
  id: string
  name: string
  description: string
  efforts: string[]
}

/** One word per state: what is true now. */
const SAY: Record<State, string> = { ready: 'Ready', 'signed-out': 'Sign in', missing: 'Not installed', unknown: 'Installed', coming: 'Soon' }
/** Two letters on each token: a mark, not a logo. */
const MARK: Record<ProviderId, string> = { anthropic: 'CC', openai: 'CX', google: 'GM', openrouter: 'OR', local: 'OL' }
/** What each token is called: the agent, or for the open ones, where the model comes from. */
const LABEL: Record<ProviderId, string> = { anthropic: 'Claude Code', openai: 'Codex', google: 'Gemini', openrouter: 'OpenRouter', local: 'Ollama' }
/** The stations on the line, in the order work goes through them; small calls sit off the line. */
const LINE: { job: Job; label: string; icon: 'list' | 'code' | 'eye' }[] = [
  { job: 'plan', label: 'Plan', icon: 'list' },
  { job: 'build', label: 'Build', icon: 'code' },
  { job: 'review', label: 'Review', icon: 'eye' }
]
const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

/**
 * Settings, Models, as a crew and a line: each company is a token with its state in a ring around it, and each
 * job is a station on the line work runs along. A company goes to a station by dragging its token there, or
 * by clicking the station; where the line changes colour, the work passes to another company. Signing in
 * happens in the company's own CLI, in a terminal: Agent Ship never sees a password or a token.
 */
export function ModelsPanel(): JSX.Element {
  const [settings, setSettings] = useState<ModelSettings | null>(null)
  const [status, setStatus] = useState<Partial<Record<ProviderId, State>>>({})
  const [shelf, setShelf] = useState<ProviderId | null>(null)
  const [codexModels, setCodexModels] = useState<ModelCard[]>([])
  const [note, setNote] = useState('')
  const [over, setOver] = useState<Job | 'all' | null>(null)

  const news = useModelNews()

  const refresh = useCallback(() => {
    void window.agentShip.modelStatus().then((list) => setStatus(Object.fromEntries(list.map((s) => [s.id, s.state]))))
    void window.agentShip.listModels('openai').then(setCodexModels)
    refreshModelNews()
  }, [])
  // A sign-in that finished (or ran out) shows here at once.
  const signIn = useSignIn().state
  useEffect(() => refresh(), [signIn.needed, signIn.login.phase, refresh])
  useEffect(() => {
    void window.agentShip.getModels().then(setSettings)
    refresh()
    // Back from the terminal: look again.
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])

  const save = (next: ModelSettings): void => {
    setSettings(next)
    void window.agentShip.setModels(next).then((saved) => {
      setSettings(saved)
      // The usage rings in the rail put the company doing the builds first.
      window.dispatchEvent(new CustomEvent(MODELS_CHANGED, { detail: saved }))
    })
  }
  const stateOf = (id: ProviderId): State | undefined => (providerInfo(id).ready ? status[id] : 'coming')
  /** Companies that can be given a job: drivable, and installed. */
  const crew = PROVIDERS.filter((p) => p.ready && stateOf(p.id) !== 'missing')
  const canWork = (id: ProviderId): boolean => crew.some((p) => p.id === id)

  async function open(id: ProviderId, what: 'signIn' | 'install' | 'update'): Promise<void> {
    const r = await window.agentShip.openModelTerminal(id, what)
    const name = providerInfo(id).name
    setNote(r.ok ? (what === 'update' ? `Updating ${providerInfo(id).product} in a terminal. Come back here when it is done.` : what === 'install' ? `Installing in a terminal. When it is done, sign in to ${name}.` : `Finish signing in to ${name} in the terminal, then come back.`) : r.error)
  }

  if (!settings) {
    return (
      <div className="mdl" aria-label="Models">
        Loading…
      </div>
    )
  }

  const who = (job: Job): ProviderId => settings.jobs[job] ?? settings.primary
  const assign = (job: Job | 'all', id: ProviderId): void => {
    if (!canWork(id)) return
    if (job === 'all') return save({ ...settings, primary: id, jobs: Object.fromEntries(Object.entries(settings.jobs).filter(([, v]) => v !== id)) })
    const jobs = { ...settings.jobs }
    if (id === settings.primary) delete jobs[job]
    else jobs[job] = id
    save({ ...settings, jobs })
  }
  /** A click moves a station on to the next company in the crew. */
  const cycle = (job: Job | 'all'): void => {
    if (!crew.length) return
    const now = job === 'all' ? settings.primary : who(job)
    const at = crew.findIndex((p) => p.id === now)
    assign(job, crew[(at + 1) % crew.length].id)
  }
  const drop =
    (job: Job | 'all') =>
    (e: DragEvent): void => {
      e.preventDefault()
      setOver(null)
      const id = e.dataTransfer.getData('text/agentship-provider') as ProviderId
      if (id) assign(job, id)
    }
  const dragOver =
    (job: Job | 'all') =>
    (e: DragEvent): void => {
      if (!e.dataTransfer.types.includes('text/agentship-provider')) return
      e.preventDefault()
      setOver(job)
    }

  const builder = who('build')
  const reviewer = who('review')
  const second = builder !== reviewer
  const other = crew.find((p) => p.id !== builder)
  const toggleSecond = (): void => {
    const jobs = { ...settings.jobs }
    if (second) delete jobs.review
    else if (other) jobs.review = other.id
    save({ ...settings, jobs })
  }
  const summary = second ? `${providerInfo(builder).product} builds, ${providerInfo(reviewer).product} reviews` : `${providerInfo(builder).product} does the work`
  const chosenCodex = codexModels.find((m) => m.id === settings.models.openai)

  return (
    <div className="mdl" aria-label="Models">
      <div>
        <header className="mdl-head">
          <h3>Models</h3>
          <span className="mdl-sum">{summary}</span>
        </header>

        {/* The crew: every company, its state in the ring, one action. */}
        <div className="mdl-crew" role="list" aria-label="Companies">
          {PROVIDERS.map((p) => {
            const st = stateOf(p.id)
            const works = canWork(p.id)
            const cli = works ? news.find((n) => n.id === p.id) : undefined
            return (
              <div key={p.id} role="listitem" className={`mdl-member${p.ready ? '' : ' mdl-member-soon'}`}>
                <div
                  className={`mdl-token mdl-c-${p.id} mdl-ring-${st ?? 'wait'}`}
                  draggable={works}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/agentship-provider', p.id)
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  title={works ? `Drag ${p.product} onto a station` : `${p.product}: ${st ? SAY[st] : 'checking'}`}
                  aria-label={`${p.product}, ${st ? SAY[st] : 'checking'}`}
                >
                  {MARK[p.id]}
                </div>
                <strong>{LABEL[p.id]}</strong>
                <span className={`mdl-st mdl-st-${st ?? 'wait'}`}>{st ? SAY[st] : '…'}</span>
                {cli && cli.runs.length > 0 && (
                  <span className="mdl-runs" title={`What each step can run on now, with ${p.product} ${cli.version}`}>
                    {cli.runs.map((m) => (
                      <span key={m}>{m}</span>
                    ))}
                  </span>
                )}
                {cli?.behind && st !== 'signed-out' && (
                  <button
                    type="button"
                    className={`btn btn-sm${cli.brings.length ? ' btn-primary' : ''}`}
                    title={`Updates ${p.product}${cli.latest ? ` from ${cli.version} to ${cli.latest}` : ` ${cli.version}`} in a terminal${cli.brings.length ? `, for ${cli.brings.join(' and ')}` : ''}`}
                    onClick={() => void open(p.id, 'update')}
                  >
                    <Icon name="download" size={11} /> {cli.brings.length ? `Get ${cli.brings[0]}` : 'Update'}
                  </button>
                )}
                {st === 'missing' && (
                  <button type="button" className="btn btn-sm" title={p.install} onClick={() => void open(p.id, 'install')}>
                    <Icon name="terminal" size={11} /> Install
                  </button>
                )}
                {(st === 'signed-out' || st === 'unknown') && (
                  <button
                    type="button"
                    className={`btn btn-sm${st === 'signed-out' ? ' btn-primary' : ''}`}
                    title={p.id === 'anthropic' ? 'Opens Claude’s sign-in page in your browser' : `Opens ${p.signIn} in a terminal`}
                    onClick={() => (p.id === 'anthropic' ? openSignIn() : void open(p.id, 'signIn'))}
                  >
                    <Icon name="user" size={11} /> Sign in
                  </button>
                )}
                {p.id === 'openai' && works && codexModels.length > 0 && (
                  <button type="button" className={`mdl-pill${shelf === 'openai' ? ' mdl-pill-on' : ''}`} aria-expanded={shelf === 'openai'} onClick={() => setShelf((s) => (s === 'openai' ? null : 'openai'))}>
                    {chosenCodex?.name ?? 'Automatic'} <Icon name="chevron" size={10} />
                  </button>
                )}
              </div>
            )
          })}
        </div>

        {/* The shelf: the models a company offers, with how hard each can think. */}
        {shelf === 'openai' && (
          <div className="mdl-shelf" role="radiogroup" aria-label="Codex model">
            {[{ id: '', name: 'Automatic', description: describeOpenaiLadder(codexModels), efforts: (openaiModelFor('opus', codexModels) ?? codexModels[0])?.efforts ?? [] }, ...codexModels].map((m) => {
              const on = (settings.models.openai ?? '') === m.id
              const depth = Math.max(0, ...m.efforts.map((e) => EFFORT_ORDER.indexOf(e)))
              return (
                <button
                  key={m.id || 'default'}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`mdl-card${on ? ' mdl-card-on' : ''}`}
                  onClick={() => {
                    const models = { ...settings.models }
                    if (m.id) models.openai = m.id
                    else delete models.openai
                    save({ ...settings, models })
                  }}
                >
                  <strong>{m.name}</strong>
                  <span>{m.description}</span>
                  <span className="mdl-depth" title={`Thinks up to: ${m.efforts[m.efforts.length - 1] ?? 'unknown'}`}>
                    {EFFORT_ORDER.slice(1).map((e, i) => (
                      <i key={e} className={i + 1 <= depth ? 'on' : ''} />
                    ))}
                  </span>
                </button>
              )
            })}
          </div>
        )}

        {/* The line: where the work goes, station by station. */}
        <div className="mdl-line-wrap">
          <button
            type="button"
            className={`mdl-depot mdl-c-${settings.primary}${over === 'all' ? ' mdl-drop' : ''}`}
            onClick={() => cycle('all')}
            onDragOver={dragOver('all')}
            onDragLeave={() => setOver(null)}
            onDrop={drop('all')}
            title="Who does every job nobody chose a company for. Click to change, or drop a company here."
          >
            <span className="mdl-mini">{MARK[settings.primary]}</span>
            <span>Everything</span>
          </button>
          <ol className="mdl-line" aria-label="Who does each job">
            {LINE.map((s, i) => {
              const id = who(s.job)
              const next = LINE[i + 1] ? who(LINE[i + 1].job) : null
              const own = Boolean(settings.jobs[s.job])
              return (
                <li key={s.job} className="mdl-stop">
                  <button
                    type="button"
                    className={`mdl-station mdl-c-${id}${over === s.job ? ' mdl-drop' : ''}${own ? ' mdl-station-own' : ''}`}
                    onClick={() => cycle(s.job)}
                    onDragOver={dragOver(s.job)}
                    onDragLeave={() => setOver(null)}
                    onDrop={drop(s.job)}
                    aria-label={`${s.label}: ${providerInfo(id).product}. Click to change.`}
                    title={`${s.label}: ${providerInfo(id).product}${own ? '' : ' (same as everything)'}. Click to change, or drop a company here.`}
                  >
                    <span className="mdl-mini">{MARK[id]}</span>
                  </button>
                  <span className="mdl-stop-label">
                    <Icon name={s.icon} size={11} /> {s.label}
                  </span>
                  {next && (
                    <span className={`mdl-rail mdl-from-${id} mdl-to-${next}${next !== id ? ' mdl-handoff' : ''}`}>
                      {s.job === 'build' && (
                        <button
                          type="button"
                          className={`mdl-eye${second ? ' mdl-eye-on' : ''}`}
                          onClick={toggleSecond}
                          disabled={!other && !second}
                          aria-label={second ? 'Second opinion is on: another company reviews. Turn it off.' : 'Turn on a second opinion: another company reviews each build.'}
                          title={second ? 'Second opinion: a different company reviews each build' : other ? `Second opinion: let ${other.product} review` : 'Sign in to a second company for a second opinion'}
                        >
                          <Icon name="eye" size={12} />
                        </button>
                      )}
                    </span>
                  )}
                </li>
              )
            })}
          </ol>
          <button
            type="button"
            className={`mdl-side mdl-c-${who('quick')}${over === 'quick' ? ' mdl-drop' : ''}`}
            onClick={() => cycle('quick')}
            onDragOver={dragOver('quick')}
            onDragLeave={() => setOver(null)}
            onDrop={drop('quick')}
            title={`Small calls: ${providerInfo(who('quick')).product}. Click to change, or drop a company here.`}
          >
            <span className="mdl-mini">{MARK[who('quick')]}</span>
            <span>Small calls</span>
          </button>
        </div>

        <p className="mdl-foot">
          {note ||
            (second
              ? 'Second opinion on: a different model family reviews each build.'
              : 'Drag a company onto a station, or click a station. A step that carries on stays with the company that started it.')}
        </p>
      </div>
    </div>
  )
}
