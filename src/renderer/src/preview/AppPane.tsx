import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { Knob, Radius } from '../../../shared/plan/knobs'
import type { PlanTask } from '../../../shared/plan/planGraph'
import { Icon } from '../components/Icon'
import { useCurrentTheme } from '../lib/theme'

/** A line of what X-ray says about a thing ("Fog: exponential, density 0.04"), and where it was made. */
interface Detail {
  label: string
  value: string
  src?: string
}

/**
 * What the app inside the frame says about what is under the pointer: an element or a 3D object, the sky
 * and atmosphere around it, or code that runs every frame. Where it is written, what it is, what it shows.
 */
interface Spot {
  src: string
  tag: string
  text: string
  kind?: 'object' | 'atmosphere' | 'system'
  details?: Detail[]
  /** For a part X-ray did not tag: how to find it again, its HTML, and the page it is on. */
  selector?: string
  html?: string
  page?: string
  /** Where it is inside the app's frame, for its picture. */
  rect?: { x: number; y: number; width: number; height: number }
  /** For a part X-ray did not tag: what the page knows about it, to find it in the code, and its number there. */
  probe?: Record<string, unknown>
  ref?: number
  /** How its place in the code was learned, when it was found: told by the framework, its component, or a search. */
  how?: 'framework' | 'component' | 'search'
}

/** Code the app runs again and again (wind, rain, a day cycle), and its share of the time. */
interface System {
  name: string
  src: string
  share: number
}

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
const spotOf = (d: { src?: string; tag?: string; text?: string; kind?: string; details?: unknown; selector?: unknown; html?: unknown; page?: unknown; rect?: unknown; probe?: unknown; ref?: unknown; how?: unknown }): Spot => {
  const r = d.rect as Spot['rect'] | undefined
  return {
    src: d.src ?? '',
    tag: d.tag ?? '',
    text: d.text ?? '',
    kind: d.kind === 'atmosphere' || d.kind === 'system' ? d.kind : 'object',
    details: Array.isArray(d.details) ? (d.details as Detail[]).slice(0, 12) : [],
    selector: str(d.selector, 300),
    html: str(d.html, 700),
    page: str(d.page, 200),
    rect: r && [r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n)) ? r : undefined,
    probe: d.probe && typeof d.probe === 'object' ? (d.probe as Record<string, unknown>) : undefined,
    ref: typeof d.ref === 'number' ? d.ref : undefined,
    how: d.how === 'framework' || d.how === 'component' || d.how === 'search' ? d.how : undefined
  }
}
type Found = { src: string; how: NonNullable<Spot['how']> }

type Marks = Record<string, 'hit' | 'near' | 'orphan' | 'pick'>

/** How a part's place in the code was learned, said plainly. */
const HOW: Record<NonNullable<Spot['how']>, string> = {
  framework: 'Where the framework says it is written',
  component: 'In the component that renders it',
  search: 'Found by searching the code for what it says: likely, not certain'
}

/**
 * The project's own app, running, next to its plan. With X-ray on, pointing at any part of it says why it
 * is there: the words it was asked for in, the task that built it and the decisions it rests on. A click
 * picks it, to ask for a change that becomes a task in the plan.
 */
export function AppPane({
  projectId,
  tasks,
  why,
  knobs,
  radius,
  onHoverTasks,
  onPlanChanged,
  onClose,
  closable = true,
  bare = false
}: {
  projectId: string
  tasks: PlanTask[]
  why: Record<string, string>
  knobs: Knob[]
  /** A decision being tried: what it would touch, shown on the app too. */
  radius: Radius | null
  onHoverTasks: (ids: string[]) => void
  onPlanChanged: () => void
  onClose: () => void
  /** False on Preview's own screen, whose header already closes it. */
  closable?: boolean
  /** The app is having its picture taken: X-ray's outlines are off for that moment, and come back after. */
  bare?: boolean
}): JSX.Element {
  const frame = useRef<HTMLIFrameElement>(null)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  /** What the app is made with ("Next.js"), and whether how it starts is what needs fixing. */
  const [via, setVia] = useState('')
  /** An app with a window of its own, shown in it. */
  const [desktop, setDesktop] = useState(false)
  const theme = useCurrentTheme()
  const [fixRecipe, setFixRecipe] = useState(false)
  /** Working out how to start it: asked first (it uses Claude), then running. */
  const [workOut, setWorkOut] = useState<'' | 'ask' | 'running'>('')
  const [recipeNote, setRecipeNote] = useState('')
  /** A picture of the picked part, for the agent that changes it. */
  const [shot, setShot] = useState('')
  // On or off as it was last left: off means using the app as it is.
  const [xray, setXrayState] = useState(() => {
    try {
      return localStorage.getItem('agentship.xray') !== 'off'
    } catch {
      return true
    }
  })
  const setXray = (next: (on: boolean) => boolean): void =>
    setXrayState((on) => {
      const v = next(on)
      try {
        localStorage.setItem('agentship.xray', v ? 'on' : 'off')
      } catch {
        // Only a convenience.
      }
      return v
    })
  const [hover, setHover] = useState<Spot | null>(null)
  const [picked, setPicked] = useState<Spot | null>(null)
  /** Per tagged element, the plan tasks that wrote it: null when none did. */
  const [owners, setOwners] = useState<Record<string, string[] | null>>({})
  const asked = useRef(new Set<string>())
  /** Where untagged parts are written, by what the page knows about them; null when the code does not say. */
  const found = useRef(new Map<string, Found | null>())
  /** The part being looked for in the code just now, by its number in the page. */
  const [finding, setFinding] = useState(0)
  const hoverTimer = useRef(0)
  const [request, setRequest] = useState('')
  const [sending, setSending] = useState('')
  const [sent, setSent] = useState('')
  const [systems, setSystems] = useState<System[]>([])
  /** The file whose objects are outlined: what a picked system works on. */
  const [focus, setFocus] = useState('')

  /** Bumped by "Try again": starts the app afresh. */
  const [attempt, setAttempt] = useState(0)
  /** What the app's server last said while it starts ("Compiling leptos v0.7.2"), and since when it has been starting. */
  const [doing, setDoing] = useState('')
  const [startedAt, setStartedAt] = useState(() => Date.now())
  useEffect(() => {
    let gone = false
    setError('')
    setUrl('')
    setFixRecipe(false)
    void window.agentShip.startPreview(projectId).then((r) => {
      if (gone) return
      if (r.ok) {
        setUrl(r.url)
        setVia(r.via)
        setDesktop(r.desktop === true)
      } else if (r.error !== 'Stopped.') {
        setError(r.error)
        setFixRecipe(r.fix === 'recipe')
      }
    })
    setDoing('')
    setStartedAt(Date.now())
    const offProgress = window.agentShip.onPreviewProgress((a) => {
      if (a.projectId === projectId && !gone) setDoing(a.line)
    })
    // The app may crash later: say so, instead of leaving a dead frame.
    const off = window.agentShip.onPreviewExit((a) => {
      if (a.projectId !== projectId || gone) return
      setUrl('')
      setError(a.reason)
    })
    return () => {
      gone = true
      off()
      offProgress()
      void window.agentShip.stopPreview(projectId)
    }
  }, [projectId, attempt])

  const post = (data: Record<string, unknown>): void => {
    if (!url) return
    frame.current?.contentWindow?.postMessage(data, new URL(url).origin)
  }

  // What the app inside says. Only the frame's own window is listened to.
  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      if (e.source !== frame.current?.contentWindow) return
      const d = (e.data ?? {}) as { source?: string; type?: string; src?: string; tag?: string; text?: string; kind?: string; details?: unknown; srcs?: string[]; systems?: System[]; selector?: unknown; probe?: unknown; ref?: unknown; items?: unknown[] }
      if (d.source !== 'agentship-xray') return
      if (d.type === 'ready') post({ type: 'agentship:xray', on: xray })
      if ((d.type === 'hover' || d.type === 'select') && (d.src || d.kind === 'atmosphere' || d.selector)) {
        const spot = spotOf(d)
        void learn([spot.src, ...(spot.details ?? []).flatMap((x) => (x.src ? [x.src] : []))])
        window.clearTimeout(hoverTimer.current)
        if (d.type === 'hover') {
          setHover(spot)
          // Looked for only once the pointer rests on it, not for every part it passes over.
          if (!spot.src && spot.probe) hoverTimer.current = window.setTimeout(() => void locate(spot), 250)
        } else {
          setPicked(spot)
          setFocus('')
          setSent('')
          void photograph(spot)
          if (!spot.src && spot.probe) void locate(spot)
        }
      }
      if (d.type === 'inventory' && Array.isArray(d.srcs)) void learn(d.srcs)
      if (d.type === 'survey' && Array.isArray(d.items)) void survey(d.items)
      if (d.type === 'systems' && Array.isArray(d.systems)) {
        // Keep each system where it was, so the list does not jump under the pointer between samples. A system
        // a sample missed stays: light code near the cut-off is caught by some samples and not others.
        const next = d.systems.slice(0, 8)
        setSystems((was) => [...was.map((x) => next.find((n) => n.src === x.src) ?? x), ...next.filter((n) => !was.some((x) => x.src === n.src))].slice(0, 8))
        void learn(d.systems.map((x) => x.src))
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  })

  /** Takes a picture of a picked part, with a little room around it, cut to the app's frame. */
  async function photograph(spot: Spot): Promise<void> {
    setShot('')
    const box = frame.current?.getBoundingClientRect()
    if (!spot.rect || !box) return
    const pad = 8
    const left = Math.max(box.left, box.left + spot.rect.x - pad)
    const top = Math.max(box.top, box.top + spot.rect.y - pad)
    const right = Math.min(box.right, box.left + spot.rect.x + spot.rect.width + pad)
    const bottom = Math.min(box.bottom, box.top + spot.rect.y + spot.rect.height + pad)
    if (right - left < 4 || bottom - top < 4) return
    // A frame later, so the box around what was picked is in the picture.
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    const png = await window.agentShip.previewShot({ x: left, y: top, width: right - left, height: bottom - top })
    if (png) setShot(png)
  }

  const letGo = (): void => {
    setPicked(null)
    setShot('')
    post({ type: 'agentship:unpick' })
  }

  /** Has an agent read the project and write how to start it; then tries again. Asked first. */
  async function workItOut(): Promise<void> {
    setWorkOut('running')
    setRecipeNote('')
    const r = await window.agentShip.workOutRecipe(projectId, error)
    setWorkOut('')
    if (!r.ok) return setRecipeNote(r.error)
    setRecipeNote(`Saved how to start it (${r.recipe.name}) in .agentship/run.json.`)
    setAttempt((n) => n + 1)
  }

  async function editRecipe(): Promise<void> {
    const r = await window.agentShip.editRecipe(projectId)
    setRecipeNote(r.ok ? `Opened ${r.path}. Save it, then Try again.` : r.error)
  }

  /**
   * Finds where a part X-ray did not tag is written, then which task wrote that line. The answer is noted on
   * the element in the page, so its marks show and pointing at it again needs no search.
   */
  async function locate(spot: Spot): Promise<void> {
    if (!spot.probe) return
    const key = JSON.stringify(spot.probe)
    let f = found.current.get(key)
    if (f === undefined) {
      setFinding(spot.ref ?? 0)
      f = await window.agentShip.xrayFind(projectId, spot.probe)
      found.current.set(key, f)
      setFinding((n) => (n === spot.ref ? 0 : n))
    }
    if (!f) return
    const at = f
    const fill = (s: Spot | null): Spot | null => (s && s.ref === spot.ref ? { ...s, src: at.src, how: at.how } : s)
    setHover(fill)
    setPicked(fill)
    post({ type: 'agentship:found', ref: spot.ref, src: at.src, how: at.how })
    void learn([at.src])
  }

  /**
   * Every part of a page X-ray could not tag, sent at once when X-ray turns on: where each is written is found
   * in a few calls, noted on the page, and then which task wrote it, so the whole page can be marked.
   */
  async function survey(raw: unknown[]): Promise<void> {
    const items = raw.flatMap((x) => {
      const it = x as { ref?: unknown; probe?: unknown }
      return typeof it?.ref === 'number' && it.probe && typeof it.probe === 'object' ? [{ ref: it.ref, probe: it.probe as Record<string, unknown> }] : []
    })
    const give = (list: ({ ref: number } & Found)[]): void => {
      if (!list.length) return
      post({ type: 'agentship:foundMany', items: list })
      void learn(list.map((x) => x.src))
    }
    const known: ({ ref: number } & Found)[] = []
    const ask: typeof items = []
    for (const it of items) {
      const f = found.current.get(JSON.stringify(it.probe))
      if (f === undefined) ask.push(it)
      else if (f) known.push({ ref: it.ref, ...f })
    }
    give(known)
    for (let i = 0; i < ask.length; i += 150) {
      const chunk = ask.slice(i, i + 150)
      const res = await window.agentShip.xrayFindMany(
        projectId,
        chunk.map((x) => x.probe)
      )
      const got: ({ ref: number } & Found)[] = []
      chunk.forEach((x, k) => {
        const f = res[k] ?? null
        found.current.set(JSON.stringify(x.probe), f)
        if (f) got.push({ ref: x.ref, ...f })
      })
      give(got)
    }
  }

  /** Asks git which task wrote each new element, one call per file. */
  async function learn(srcs: string[]): Promise<void> {
    const byFile = new Map<string, number[]>()
    for (const src of srcs) {
      if (!src || asked.current.has(src)) continue
      asked.current.add(src)
      const m = /^(.*):(\d+)$/.exec(src)
      if (m) byFile.set(m[1], [...(byFile.get(m[1]) ?? []), Number(m[2])])
    }
    for (const [file, lines] of byFile) {
      const found = await window.agentShip.xrayLines(projectId, file, lines)
      setOwners((o) => ({ ...o, ...Object.fromEntries(lines.map((l) => [`${file}:${l}`, found[l] ?? null])) }))
    }
  }

  useEffect(() => post({ type: 'agentship:xray', on: xray && !bare }), [xray, bare, url]) // eslint-disable-line react-hooks/exhaustive-deps

  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])
  // A task that lands changes who wrote what: look everything up again, and ask the app what it shows.
  const landed = tasks.map((t) => `${t.id}${t.done ? '+' : ''}`).join()
  const seen = useRef(landed)
  useEffect(() => {
    if (seen.current === landed) return
    seen.current = landed
    asked.current.clear()
    found.current.clear()
    setOwners({})
    post({ type: 'agentship:resurvey' })
    post({ type: 'agentship:inventory' })
  }, [landed]) // eslint-disable-line react-hooks/exhaustive-deps
  // On the app: what a tried decision would change, or else what nobody asked for.
  const marks = useMemo(() => {
    const out: Marks = {}
    const hit = new Set(radius?.direct ?? [])
    const near = new Set(radius?.downstream ?? [])
    for (const [src, ids] of Object.entries(owners)) {
      if (!ids?.length) continue
      if (radius) {
        if (ids.some((id) => hit.has(id))) out[src] = 'hit'
        else if (ids.some((id) => near.has(id))) out[src] = 'near'
      } else if (ids.every((id) => byId.get(id) && !(byId.get(id)!.covers ?? []).length && byId.get(id)!.covers !== undefined)) out[src] = 'orphan'
    }
    if (picked?.src) out[picked.src] = 'pick'
    return out
  }, [owners, radius, byId, picked])
  useEffect(() => post({ type: 'agentship:marks', marks }), [marks, url]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => post({ type: 'agentship:focus', file: focus }), [focus, url]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Picks something X-ray reported elsewhere: a running system, or a line of a card (the fog, a material). */
  const pickSrc = (spot: Spot): void => {
    setPicked(spot)
    setShot('')
    post({ type: 'agentship:unpick' })
    setSent('')
    setFocus(spot.kind === 'system' ? spot.src.replace(/:\d+$/, '') : '')
    void learn([spot.src])
  }

  const shown = picked ?? hover
  // While something is picked, the card stays on it; a slim line says what the pointer is on now.
  // The same part, whether or not its place in the code has been found for both looks at it yet.
  const same = (a: Spot, b: Spot): boolean =>
    (a.ref !== undefined && a.ref === b.ref) || (a.src !== '' && a.src === b.src) || (Boolean(a.selector) && a.selector === b.selector && a.page === b.page)
  const elsewhere = picked && hover && !same(hover, picked) ? hover : null
  const [allDetails, setAllDetails] = useState(false)
  useEffect(() => setAllDetails(false), [shown?.src, shown?.selector])
  const details = shown?.details ?? []
  const visible = allDetails ? details : details.slice(0, 4)
  const ids = shown?.src ? owners[shown.src] : shown ? null : undefined
  useEffect(() => onHoverTasks(ids ?? []), [ids, onHoverTasks])

  async function askForChange(): Promise<void> {
    if (!picked || !request.trim()) return
    setSending('Placing it in the plan…')
    const built = ids?.length ? `, built by task ${ids.join(', ')}` : ''
    const said = picked.text ? ` ("${picked.text}")` : ''
    const what = picked.kind === 'system' ? `the code that runs every frame in ${picked.text}` : picked.kind === 'atmosphere' ? 'the sky and atmosphere' : `the ${picked.tag || 'element'}`
    const where = picked.src ? ` ${picked.how === 'search' ? 'probably ' : ''}written at ${picked.src}` : ''
    const page = picked.page && picked.page !== '/' ? ` on the page ${picked.page}` : ''
    // A part X-ray did not tag is described so the builder can find it: how to select it, and its HTML.
    // Also when its place was worked out, which may be a near miss.
    const seen = (!picked.src || picked.how) && picked.selector ? `\nIt is the element at "${picked.selector}"${picked.html ? `; its HTML in the running app: ${picked.html}` : ''}` : ''
    const r = await window.agentShip.addTaskToPlan(projectId, `In the running app${page}, change ${what}${where}${said}${built}: ${request.trim()}${seen}`, shot || undefined)
    setSending('')
    if (!r.ok) return setSent(r.error)
    setSent(`${r.action === 'added' ? 'Added' : 'Folded into'} task ${r.id}: ${r.title}`)
    setRequest('')
    onPlanChanged()
  }

  // Closed with its own button: nothing is wrong.
  const closed = error === 'You closed the app.'

  return (
    <section className="ap" aria-label="Your app, running">
      <header className="ap-head">
        <Icon name="eye" size={14} />
        <span className="ap-url" title={desktop ? undefined : url}>
          {url ? (desktop ? 'Your app, in its own window' : new URL(url).host) : error ? 'Not running' : 'Starting your app…'}
        </span>
        {url && via && (
          <span className="ap-via" title={via === 'Vite' ? 'Agent Ship knows which line, and which task, made each part' : 'Agent Ship finds each part in the code from what the app says about it, then the task that wrote it'}>
            {via}
          </span>
        )}
        <button type="button" className={`btn btn-sm${xray ? ' ap-on' : ''}`} aria-pressed={xray} title="Point at any part of your app to see why it is there, and click it to ask for a change" onClick={() => setXray((x) => !x)}>
          <Icon name="pencil" size={13} /> Pick a part
        </button>
        <button type="button" className="btn btn-sm btn-ghost" aria-label="Reload the app" title="Reload" disabled={!url} onClick={() => (desktop ? post({ type: 'agentship:reload' }) : frame.current && url && (frame.current.src = url))}>
          <Icon name="retry" size={13} />
        </button>
        {closable && (
          <button type="button" className="btn btn-sm btn-ghost" aria-label="Close the app" title="Close" onClick={onClose}>
            <Icon name="x" size={13} />
          </button>
        )}
      </header>
      {xray && systems.length > 0 && (
        <div className="ap-systems" role="group" aria-label="Running every frame">
          <span className="ap-systems-label" title="The app's own code that takes a real share of the time, sampled while Pick a part is on">
            <Icon name="zap" size={12} /> Every frame
          </span>
          {systems.map((x) => (
            <button
              key={x.src}
              type="button"
              className={`ap-system${picked?.src === x.src ? ' ap-system-on' : ''}`}
              title={`${x.src} · ${Math.round(x.share * 100)}% of the time`}
              onClick={() => pickSrc({ src: x.src, tag: 'system', text: x.name, kind: 'system', details: [{ label: 'Share of the time', value: `${Math.round(x.share * 100)}%` }] })}
            >
              {x.name}
              {/* A name like "update" says little on its own: its file says which one. */}
              <small>
                {x.name.includes('.') ? '' : `${x.src.replace(/:\d+$/, '').split('/').pop()} · `}
                {Math.max(1, Math.round(x.share * 100))}%
              </small>
            </button>
          ))}
        </div>
      )}
      {error ? (
        <div className="ap-error" role="alert">
          <p>
            {!closed && <Icon name="alert" size={14} />} {error}
          </p>
          {workOut === 'ask' ? (
            <div className="ap-ask">
              <p>Claude reads the project and writes how to start it. This uses a little of your Claude usage.</p>
              <div className="ap-actions">
                <button type="button" className="btn btn-sm btn-primary" onClick={() => void workItOut()}>
                  <Icon name="zap" size={13} /> Go
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setWorkOut('')}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="ap-actions">
              {fixRecipe && (
                <button type="button" className="btn btn-sm btn-primary" disabled={workOut === 'running'} title="Claude reads the project and writes how to start its app" onClick={() => setWorkOut('ask')}>
                  <Icon name="zap" size={13} /> {workOut === 'running' ? 'Working it out…' : 'Work it out'}
                </button>
              )}
              <button type="button" className="btn btn-sm" disabled={workOut === 'running'} onClick={() => setAttempt((n) => n + 1)}>
                <Icon name="retry" size={13} /> {closed ? 'Open it again' : 'Try again'}
              </button>
              {fixRecipe && (
                <button type="button" className="btn btn-sm btn-ghost" disabled={workOut === 'running'} title="Open .agentship/run.json, which says how the app is started" onClick={() => void editRecipe()}>
                  <Icon name="pencil" size={13} /> Edit how it starts
                </button>
              )}
            </div>
          )}
          {recipeNote && <p className="ap-hint">{recipeNote}</p>}
        </div>
      ) : url ? (
        <iframe ref={frame} className="ap-frame" src={desktop ? `${url}#${theme}` : url} title="Your app" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals" allow="autoplay; fullscreen" />
      ) : (
        <StartingApp doing={doing} since={startedAt} />
      )}
      {xray && url && (
        <div className={`ap-card${picked ? ' ap-card-picked' : ''}`} role="status">
          {!shown ? (
            <p className="ap-hint">
              <Icon name="search" size={13} /> Point at any part of your app, or its sky, to see why it is there. Click it to ask for a change. Turn off Pick a part to use the app as normal.
            </p>
          ) : (
            <>
              {elsewhere && (
                <p className="ap-elsewhere">
                  <Icon name="search" size={11} /> Pointing at {elsewhere.text || elsewhere.tag}: click to pick it instead
                </p>
              )}
              <p className="ap-what">
                {picked && (
                  <span className="ap-pin" title="Picked: the card stays on it until you pick something else">
                    <Icon name="flag" size={11} /> Picked
                  </span>
                )}
                <code>{shown.kind === 'system' ? 'runs every frame' : shown.tag}</code> {shown.text && <span>{shown.kind === 'object' ? `“${shown.text}”` : shown.text}</span>}
                {picked && (
                  <button type="button" className="btn btn-sm btn-ghost ap-unpick" aria-label="Let go of this part" onClick={letGo}>
                    <Icon name="x" size={12} />
                  </button>
                )}
              </p>
              {details.length > 0 && (
                <ul className="ap-details">
                  {visible.map((d, k) => (
                    <li key={k}>
                      {d.src ? (
                        <button type="button" title={`Pick it: ${d.src}`} onClick={() => pickSrc({ src: d.src!, tag: d.label, text: d.value, kind: 'object' })}>
                          <b>{d.label}</b> {d.value}
                        </button>
                      ) : (
                        <span>
                          <b>{d.label}</b> {d.value}
                        </span>
                      )}
                    </li>
                  ))}
                  {details.length > visible.length && (
                    <li>
                      <button type="button" className="ap-more" onClick={() => setAllDetails(true)}>
                        {details.length - visible.length} more
                      </button>
                    </li>
                  )}
                </ul>
              )}
              {shown.selector && (!shown.src || shown.how) && (
                <div className="ap-found">
                  {picked && shot && <img className="ap-shot" src={shot} alt="The part you picked" />}
                  {shown.src ? (
                    <p className="ap-hint">
                      <code title={HOW[shown.how!]}>{shown.src}</code>
                      {shown.how === 'search' && <span> · found by what it says</span>}
                    </p>
                  ) : finding !== 0 && finding === shown.ref ? (
                    <p className="ap-hint">
                      <code title={shown.selector}>{shown.selector}</code> Looking for it in the code…
                    </p>
                  ) : (
                    <p className="ap-hint">
                      <code title={shown.selector}>{shown.selector}</code>
                      {shown.page && shown.page !== '/' && <span> on {shown.page}</span>}
                      <br />
                      {shown.probe ? "Not found in the project's code: it may come from a library or from data." : 'Not tagged: it comes from a library or the page itself.'} Change this still works: the agent gets this part and a picture of it.
                    </p>
                  )}
                </div>
              )}
              {!shown.src ? null : ids === undefined ? (
                <p className="ap-hint">Looking it up…</p>
              ) : ids === null ? (
                <p className="ap-hint">Not built by a task: the project’s own code, or a change not shipped yet.</p>
              ) : !ids.length ? (
                <p className="ap-hint">Built by an earlier plan run, before Agent Ship recorded which task made what.</p>
              ) : (
                ids.map((id) => {
                  const t = byId.get(id)
                  const covers = (t?.covers ?? []).filter((c) => why[c])
                  const rests = (t?.restsOn ?? []).map((k) => knobs.find((x) => x.id === k)).filter((k): k is Knob => Boolean(k))
                  return (
                    <div key={id} className="ap-task">
                      {covers.length ? (
                        covers.map((c) => (
                          <p key={c} className="ap-words">
                            <Icon name="user" size={12} /> {why[c]}
                          </p>
                        ))
                      ) : t?.covers !== undefined ? (
                        <p className="ap-orphan">
                          <Icon name="alert" size={12} /> Nobody asked for this: the planner added it on its own.
                        </p>
                      ) : null}
                      <p className="ap-meta">
                        <span className="ap-chip">
                          <Icon name="list" size={11} /> {id}. {t?.title ?? 'A task no longer in the plan'}
                        </span>
                        {rests.map((k) => (
                          <span key={k.id} className="ap-chip">
                            {k.name}: {k.value}
                          </span>
                        ))}
                      </p>
                    </div>
                  )
                })
              )}
              {picked && (
                <div className="ap-change">
                  <input value={request} placeholder="Make it a donut chart" aria-label="What should change" onChange={(e) => setRequest(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void askForChange()} />
                  <button type="button" className="btn btn-sm btn-primary" disabled={Boolean(sending) || !request.trim()} onClick={() => void askForChange()}>
                    <Icon name="plus" size={12} /> Change this
                  </button>
                </div>
              )}
              {(sending || sent) && <p className="ap-hint">{sending || sent}</p>}
            </>
          )}
        </div>
      )}
    </section>
  )
}

/** While the app starts: what its server last said ("Compiling leptos v0.7.2") and how long it has taken, so a slow first build reads as one. */
function StartingApp({ doing, since }: { doing: string; since: number }): JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const secs = Math.max(0, Math.round((now - since) / 1000))
  return (
    <div className="ap-wait" role="status" aria-live="polite">
      <span className="ap-wait-title">
        Starting your app…{secs >= 3 && <span className="ap-wait-secs">{secs}s</span>}
      </span>
      {doing && (
        <code className="ap-wait-line" title={doing}>
          {doing}
        </code>
      )}
      {secs >= 20 && <small className="ap-wait-hint">A first build after changes can take a minute.</small>}
    </div>
  )
}
