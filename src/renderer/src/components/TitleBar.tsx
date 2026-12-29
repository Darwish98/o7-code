import { useEffect, useRef, useState, type JSX } from 'react'
import type { BoardAsk, RailFacts } from '../../../shared/rail'
import { useCurrentTheme } from '../lib/theme'
import { Icon, type IconName } from './Icon'
import { Pip } from './Pip'

type Row = { icon: IconName; label: string; keys?: string; act: () => void } | null

/**
 * The top of the window, in the app's own look. All of it drags the window except the menu; the computer draws only
 * its three buttons over the right end. In the middle: the project in view, and whether anything is at work or waiting.
 */
export function TitleBar({ facts, place, onAsk, onSettings }: { facts: RailFacts; place: string; onAsk: (a: BoardAsk) => void; onSettings: () => void }): JSX.Element {
  const theme = useCurrentTheme()
  useEffect(() => void window.agentShip.setWindowTheme(theme), [theme])

  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    const close = (): void => setOpen(false)
    const onDown = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent): void => {
      const rows = [...(root.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      if (step) rows[(rows.indexOf(document.activeElement as HTMLElement) + step + rows.length) % rows.length]?.focus()
      else if (e.key === 'Escape') {
        close()
        root.current?.querySelector('button')?.focus()
      } else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    // A click on the bar itself, or in the app shown inside App, never reaches the page.
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', close)
    }
  }, [open])

  const win = (what: string) => (): void => void window.agentShip.windowAct(what)
  const rows: Row[] = [
    { icon: 'plus', label: 'Add a project', act: () => onAsk({ kind: 'start' }) },
    { icon: 'gear', label: 'Settings', act: onSettings },
    null,
    { icon: 'plus', label: 'Zoom in', keys: 'Ctrl +', act: win('zoom-in') },
    { icon: 'minus', label: 'Zoom out', keys: 'Ctrl -', act: win('zoom-out') },
    { icon: 'fit', label: 'Actual size', keys: 'Ctrl 0', act: win('zoom-reset') },
    { icon: 'monitor', label: 'Full screen', keys: 'F11', act: win('full-screen') },
    null,
    { icon: 'file', label: 'Show the log', act: win('log') },
    { icon: 'x', label: 'Quit Agent Ship', act: win('quit') }
  ]
  const state = facts.needs ? { tone: 'needs', text: `${facts.needs} need${facts.needs === 1 ? 's' : ''} you` } : facts.running ? { tone: 'run', text: `${facts.running} building` } : null

  return (
    <header className="tb">
      <div ref={root} className="tb-menu">
        <button type="button" className="tb-app" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Pip look={180} size={20} />
          Agent Ship
          <Icon name="chevron" size={12} />
        </button>
        {open && (
          <div className="tb-list" role="menu" aria-label="Agent Ship">
            {rows.map((r, i) =>
              r ? (
                <button key={r.label} type="button" role="menuitem" onClick={() => (setOpen(false), r.act())}>
                  <Icon name={r.icon} size={14} />
                  <span>{r.label}</span>
                  {r.keys && <kbd>{r.keys}</kbd>}
                </button>
              ) : (
                <hr key={i} />
              )
            )}
          </div>
        )}
      </div>
      <div className="tb-where">
        {facts.project && <b>{facts.project.name}</b>}
        <span>{place}</span>
        {state && <em className={`tb-${state.tone}`}>{state.text}</em>}
      </div>
    </header>
  )
}
