import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import { cleanLink, LAUNCH_GROUPS, launchChecks, launchTask, POSTS, postUrl, postWords, storyFrom, type LaunchCheck, type LaunchFacts, type LaunchStory, type PostKind } from '../../../shared/launch'
import { landedOf, type PlanRunState } from '../../../shared/plan/planRun'
import type { ProjectGoals } from '../board/useGoals'
import { ask } from '../components/Confirm'
import { Icon } from '../components/Icon'
import { keep, kept } from './keep'
import { Maker } from './Maker'
import { SharePicture } from './SharePicture'

/**
 * Launch: from "it works" to "people use it". On the left, what a stranger would trip over, each with the one thing
 * that settles it. On the right, what to show it with: a demo video and a picture agents make, and words to post, all
 * from the person's own plan and app. Agent Ship publishes nothing: it opens a draft, and the person posts it.
 */
export function LaunchScreen({
  projectId,
  projectName,
  run,
  goals,
  changed,
  onBuild,
  onGo,
  onClose
}: {
  projectId: string
  projectName: string
  run: PlanRunState | null
  goals: ProjectGoals | null
  /** Goes up when the plan was changed, to look again. */
  changed: number
  /** Opens New task with these words in it. */
  onBuild: (words: string) => void
  onGo: (to: 'plan' | 'check' | 'preview') => void
  onClose: () => void
}): JSX.Element {
  const [facts, setFacts] = useState<LaunchFacts | null>(null)
  const [failed, setFailed] = useState('')
  const [link, setLink] = useState(() => kept(projectId, 'link'))
  const [linking, setLinking] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const landed = run ? landedOf(run) : 0
  const look = useCallback(async () => {
    try {
      const f = await window.agentShip.launchLook(projectId)
      setFailed(f ? '' : 'This project could not be read.')
      setFacts(f)
    } catch {
      setFailed('This project could not be read.')
    }
  }, [projectId])
  // Looked at again as work lands, and when the person comes back to the window.
  useEffect(() => {
    void look()
    const again = (): void => void look()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [look, landed, changed])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !document.querySelector('.modal') && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const story = useMemo<LaunchStory>(
    () => ({
      ...storyFrom(goals?.overview ?? '', goals?.direction ?? '', projectName),
      // In the person's own order, so each goal keeps its colour.
      goals: (goals?.listed ?? []).flatMap((id) => (goals?.model.rows ?? []).filter((r) => r.slot === id).map((r) => ({ title: r.title, works: r.proof === 'proven' }))),
      tasks: landed,
      link: link || facts?.link || ''
    }),
    [goals, projectName, landed, link, facts]
  )
  const checks = useMemo(() => (facts && goals ? launchChecks(facts, story) : []), [facts, goals, story])
  const ok = checks.filter((c) => c.ok).length
  const task = launchTask(checks)

  async function backUp(): Promise<void> {
    if (!(await ask({ title: `Back up ${projectName} on GitHub?`, body: 'This makes a private repository in your GitHub account and sends the code there. Only you can see it.', ok: 'Back it up' }))) return
    setBusy(true)
    setError('')
    const r = await window.agentShip.createGithubRepo(projectId, projectName.replace(/[^\w.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '') || 'my-app')
    setBusy(false)
    if (!r.ok) return setError(r.error)
    void look()
  }

  function saveLink(): void {
    if (linking === null) return
    const l = cleanLink(linking)
    if (linking.trim() && !l) return setError('That is not a web address. It looks like myapp.com.')
    setError('')
    keep(projectId, 'link', l)
    setLink(l)
    setLinking(null)
  }

  const act = (c: LaunchCheck): { word: string; go: () => void } | null => {
    switch (c.fix?.kind) {
      case 'goals':
        return { word: 'See', go: () => onGo('check') }
      case 'plan':
        return { word: 'Plan', go: () => onGo('plan') }
      case 'link':
        return { word: 'Add', go: () => setLinking(link) }
      case 'backup':
        return { word: busy ? 'Sending…' : 'Back up', go: () => void backUp() }
      case 'build': {
        const { words } = c.fix
        return { word: 'Fix', go: () => onBuild(words) }
      }
      default:
        return null
    }
  }

  return (
    <div className="lh" role="dialog" aria-modal="true" aria-label={`Launch ${projectName}`}>
      <header className="ps-head">
        <h2>Launch {story.name}</h2>
        <button type="button" className="btn btn-ghost" onClick={() => onGo('preview')} title="Use your app the way people will">
          <Icon name="monitor" size={14} /> Open the app
        </button>
        <button type="button" className="btn btn-ghost pm-close" aria-label="Close" title="Back to the board (Esc)" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </header>
      <div className="lh-body">
        <section className="lh-ready" aria-label="Ready to show?">
          <div className="lh-score">
            <Dial ok={ok} of={checks.length} />
            <div>
              <h3>{!checks.length ? 'Looking at it…' : ok === checks.length ? 'Ready to show' : `${checks.length - ok} to go`}</h3>
              <p>{failed || 'As a stranger would meet it'}</p>
            </div>
          </div>
          {task && (
            <button type="button" className="btn btn-primary lh-all" onClick={() => onBuild(task)} title="Opens as one task you can read and change. Nothing starts before you say so.">
              <Icon name="sparkle" size={14} /> Have agents fix {checks.filter((c) => c.fix?.kind === 'build').length}
            </button>
          )}
          {LAUNCH_GROUPS.map((group) => {
            const list = checks.filter((c) => c.group === group.id)
            if (!list.length) return null
            return (
              <div key={group.id} className="lh-group">
                <h4>{group.title}</h4>
                {list.map((c) => {
                  const a = act(c)
                  return (
                    <div key={c.id} className={`lh-check${c.ok ? ' lh-ok' : ''}`}>
                      <span className="lh-mark">{c.ok && <Icon name="check" size={11} strokeWidth={3.5} />}</span>
                      <span className="lh-what">
                        <b>{c.label}</b>
                        {c.id === 'link' && linking !== null ? (
                          <input
                            className="lh-link"
                            autoFocus
                            value={linking}
                            placeholder="myapp.com"
                            aria-label="Its public address"
                            onChange={(e) => setLinking(e.target.value)}
                            onBlur={saveLink}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') saveLink()
                              else if (e.key === 'Escape') setLinking(null)
                            }}
                          />
                        ) : (
                          <small title={c.note}>{c.note}</small>
                        )}
                      </span>
                      {c.id === 'link' && c.ok && linking === null ? (
                        <button type="button" className="btn btn-ghost btn-icon" aria-label="Change the link" title="Change the link" onClick={() => setLinking(story.link)}>
                          <Icon name="pencil" size={13} />
                        </button>
                      ) : (
                        a &&
                        !(c.id === 'link' && linking !== null) && (
                          <button type="button" className="btn btn-sm" disabled={busy} onClick={a.go}>
                            {a.word}
                          </button>
                        )
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}
          {error && (
            <p className="lh-error" role="alert">
              {error}
            </p>
          )}
        </section>
        <section className="lh-show" aria-label="Show it">
          <Maker
            key={projectId}
            kind="film"
            projectId={projectId}
            story={story}
            empty={
              <div className="lf-none">
                <span className="lf-play">
                  <Icon name="play" size={28} />
                </span>
                <h3>A demo video of {story.name}</h3>
                <p>Designed and animated by an agent, from your real app</p>
              </div>
            }
          />
          <div className="lh-pair">
            <Posts projectId={projectId} story={story} />
            <SharePicture projectId={projectId} story={story} onSnap={() => onGo('preview')} />
          </div>
        </section>
      </div>
    </div>
  )
}

/** How many of the checks pass, as a ring. */
function Dial({ ok, of }: { ok: number; of: number }): JSX.Element {
  const R = 26
  const C = 2 * Math.PI * R
  return (
    <svg className={`lh-dial${of && ok === of ? ' lh-dial-all' : ''}`} width="64" height="64" viewBox="0 0 64 64" role="img" aria-label={of ? `${ok} of ${of} ready` : 'Looking'}>
      <circle cx="32" cy="32" r={R} />
      {ok > 0 && <circle className="lh-dial-on" cx="32" cy="32" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - ok / of)} transform="rotate(-90 32 32)" />}
      <text x="32" y="32" textAnchor="middle" dominantBaseline="central">
        {of ? `${ok}/${of}` : '…'}
      </text>
    </svg>
  )
}

/** A first draft for each place, from the plan's own words, for the person to make theirs and post themselves. */
function Posts({ projectId, story }: { projectId: string; story: LaunchStory }): JSX.Element {
  const [kind, setKind] = useState<PostKind>('short')
  const [mine, setMine] = useState<Partial<Record<PostKind, string>>>(() => Object.fromEntries(POSTS.map((p) => [p.id, kept(projectId, `words.${p.id}`)])))
  const [copied, setCopied] = useState(false)
  const words = mine[kind] || postWords(story, kind)
  const place = POSTS.find((p) => p.id === kind)!
  const write = (v: string): void => {
    keep(projectId, `words.${kind}`, v)
    setMine((m) => ({ ...m, [kind]: v }))
  }
  useEffect(() => {
    if (!copied) return
    const t = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(t)
  }, [copied])
  // Hacker News takes a link, so there is nothing to open without one.
  const blocked = kind === 'hn' && !story.link

  return (
    <div className="lh-posts">
      <div className="lh-bar">
        <div className="fl-view" role="group" aria-label="Where to post">
          {POSTS.map((p) => (
            <button key={p.id} type="button" className={kind === p.id ? 'fl-view-on' : ''} aria-pressed={kind === p.id} onClick={() => setKind(p.id)}>
              {p.title}
            </button>
          ))}
        </div>
        {mine[kind] && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => write('')} title="Back to the words made from your plan">
            <Icon name="undo" size={13} /> Start over
          </button>
        )}
      </div>
      <textarea value={words} rows={kind === 'hn' ? 2 : 8} aria-label={`The post for ${place.title}`} onChange={(e) => write(e.target.value)} />
      <div className="lh-bar lh-bar-end">
        <button type="button" className="btn btn-sm" onClick={() => void navigator.clipboard.writeText(words).then(() => setCopied(true))}>
          <Icon name={copied ? 'check' : 'copy'} size={13} /> {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="btn btn-sm btn-primary" disabled={blocked} title={blocked ? 'Add its public link first' : `Opens a draft on ${place.title} in your browser. You post it.`} onClick={() => window.open(postUrl(kind, words, story.link))}>
          Draft on {place.title} <Icon name="external" size={13} />
        </button>
      </div>
    </div>
  )
}
