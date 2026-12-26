import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import { AppPane } from './AppPane'
import { Journey } from '../plan/Journey'
import { Icon } from '../components/Icon'
import { askedFor, parseKnobs } from '../../../shared/plan/knobs'
import { journeyOf } from '../../../shared/plan/journey'
import { normalizePlan, parsePlan } from '../../../shared/plan/planGraph'
import type { PlanRunState } from '../../../shared/plan/planRun'

/**
 * Preview: the project's own app, running, on a screen of its own. Point at any part to see why it is
 * there, click it to ask for a change. The plan is one click away, not wrapped around it.
 */
export function PreviewScreen({
  projectId,
  projectName,
  run,
  onPlan,
  onClose
}: {
  projectId: string
  projectName: string
  run: PlanRunState | null
  onPlan: () => void
  onClose: () => void
}): JSX.Element {
  const [text, setText] = useState<string | null>(null)
  const [docs, setDocs] = useState<{ overview: string; direction: string } | null>(null)
  const reload = useCallback(() => void window.agentShip.readPlan(projectId).then((p) => setText(p ? normalizePlan(p.text) : '')), [projectId])
  useEffect(() => {
    reload()
    void window.agentShip.readPlanDocs(projectId).then((d) => setDocs(d))
  }, [projectId, reload])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const tasks = useMemo(() => (text ? parsePlan(text) : []), [text])
  const knobs = useMemo(() => (docs ? parseKnobs(docs.overview) : []), [docs])
  const why = useMemo(() => (docs ? askedFor(docs.overview, docs.direction) : {}), [docs])
  const noop = useCallback(() => {}, [])

  // The app's own sound plays as it would in a browser; one click mutes it, and the choice is remembered.
  const [muted, setMuted] = useState(() => localStorage.getItem('agentship.previewMuted') === '1')
  const [audible, setAudible] = useState(false)
  useEffect(() => window.agentShip.onAppAudible(setAudible), [])
  useEffect(() => {
    localStorage.setItem('agentship.previewMuted', muted ? '1' : '0')
    void window.agentShip.setAppMuted(muted)
  }, [muted])
  useEffect(() => () => void window.agentShip.setAppMuted(false), [])

  return (
    <div className="pv" role="dialog" aria-modal="true" aria-label={`Preview ${projectName}`}>
      <header className="ps-head">
        <h2>{projectName}</h2>
        <Journey journey={journeyOf({ hasPlan: tasks.length > 0 || text === null, run })} onStep={(st) => (st === 'preview' ? undefined : st === 'build' || st === 'check' ? onClose() : onPlan())} />
        <button
          type="button"
          className={`btn btn-ghost pv-sound${muted ? ' pv-sound-off' : audible ? ' pv-sound-on' : ''}`}
          aria-pressed={muted}
          onClick={() => setMuted((m) => !m)}
          title={muted ? 'Sound is off. Click to hear your app.' : audible ? 'Your app is playing sound. Click to mute it.' : 'Your app’s sound is on. Click to mute it.'}
        >
          <Icon name={muted ? 'muted' : 'volume'} size={15} />
          {muted ? 'Muted' : 'Sound'}
          {audible && !muted && (
            <span className="pv-eq" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onPlan} title="The plan: every task, and what each was built for">
          <Icon name="list" size={14} /> Plan
        </button>
        <button type="button" className="btn btn-ghost pm-close" aria-label="Close" title="Back to the board (Esc)" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </header>
      <div className="pv-body">
        <AppPane projectId={projectId} tasks={tasks} why={why} knobs={knobs} radius={null} onHoverTasks={noop} onPlanChanged={reload} onClose={onClose} closable={false} />
      </div>
    </div>
  )
}
