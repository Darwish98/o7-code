import { useEffect, useState, type JSX } from 'react'
import { Icon } from '../components/Icon'

/** What Agent Ship cannot work without, and what to do when it is missing. */
const NEEDS: readonly { tool: string; name: string; fix: string; link: string }[] = [
  { tool: 'claude', name: 'Claude Code', fix: 'Install it, then run `claude` once in a terminal to sign in.', link: 'https://claude.com/claude-code' },
  { tool: 'git', name: 'Git', fix: 'Install it: every agent works in its own git branch.', link: 'https://git-scm.com/downloads' }
]

/**
 * Says up front what is missing on this machine, rather than letting the first task fail on it.
 * Nothing is shown when everything is there, or while the check is still running.
 */
export function SetupCheck(): JSX.Element | null {
  const [missing, setMissing] = useState<typeof NEEDS>([])
  const [again, setAgain] = useState(0)

  useEffect(() => {
    let live = true
    void Promise.all(NEEDS.map((n) => window.agentShip.commandExists(n.tool).catch(() => ({ found: true })))).then((found) => {
      if (live) setMissing(NEEDS.filter((_, i) => !found[i].found))
    })
    return () => {
      live = false
    }
  }, [again])

  if (!missing.length) return null
  return (
    <div className="fl-setup" role="alert">
      {missing.map((m) => (
        <div key={m.tool} className="fl-setup-item">
          <Icon name="alert" size={15} />
          <span>
            <strong>{m.name} is not installed.</strong> {m.fix}
          </span>
          <a className="btn btn-sm" href={m.link} target="_blank" rel="noreferrer">
            <Icon name="external" size={12} /> Get {m.name}
          </a>
        </div>
      ))}
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAgain((n) => n + 1)}>
        <Icon name="retry" size={12} /> Check again
      </button>
    </div>
  )
}
