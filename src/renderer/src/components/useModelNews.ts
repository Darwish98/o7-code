import { useSyncExternalStore } from 'react'
import type { CliNews } from '../../../shared/models/cliNews'

/** Whether each company's agent is behind, and what that keeps back. One copy for the rail's dot and Settings, Models. */
let news: CliNews[] = []
let started = false
const subs = new Set<() => void>()

export function refreshModelNews(): void {
  started = true
  void window.agentShip.modelNews().then(
    (n) => {
      news = n
      subs.forEach((f) => f())
    },
    () => undefined
  )
}

const subscribe = (f: () => void): (() => void) => {
  subs.add(f)
  if (!started) refreshModelNews()
  return () => subs.delete(f)
}

export const useModelNews = (): CliNews[] => useSyncExternalStore(subscribe, () => news)
