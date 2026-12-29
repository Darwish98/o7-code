import { useEffect, useState } from 'react'
import type { Kind, StudioState } from '../../../shared/film/film'

const MIME: Record<Kind, string> = { film: 'video/mp4', picture: 'image/png' }

/** What the studio has made for this project, what it is making now, and the finished file as an address to show. */
export function useStudio(kind: Kind, projectId: string): { state: StudioState | null; src: string } {
  const [state, setState] = useState<StudioState | null>(null)
  const [src, setSrc] = useState('')
  useEffect(() => {
    let here = true
    void window.agentShip.studioState(kind, projectId).then((s) => here && setState(s))
    const off = window.agentShip.onStudioState((s) => {
      if (s.kind === kind && s.projectId === projectId) setState(s)
    })
    return () => {
      here = false
      off()
    }
  }, [kind, projectId])

  // The file is read once for each version of it, and let go of when the next one comes.
  const version = state?.made?.madeAt ?? 0
  useEffect(() => {
    if (!version) return setSrc('')
    let here = true
    let url = ''
    void window.agentShip.studioBytes(kind, projectId).then((bytes) => {
      if (!here || !bytes) return
      url = URL.createObjectURL(new Blob([bytes], { type: MIME[kind] }))
      setSrc(url)
    })
    return () => {
      here = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [kind, projectId, version])
  return { state, src }
}
