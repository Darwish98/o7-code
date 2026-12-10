/**
 * Runs `fn` every `ms` while the window can be seen, and every `hiddenMs` while it cannot (minimised or behind
 * other windows); `hiddenMs` of 0 pauses it then. Coming back into view runs it at once. Each call asks the main
 * process to read git or the transcripts, so nothing is read for a window nobody is looking at.
 */
export function pollWhileVisible(fn: () => void, ms: number, hiddenMs = 0): () => void {
  let last = 0
  const run = (): void => {
    last = Date.now()
    fn()
  }
  const timer = setInterval(() => {
    if (!document.hidden) run()
    else if (hiddenMs > 0 && Date.now() - last >= hiddenMs) run()
  }, ms)
  const onShow = (): void => {
    if (!document.hidden && Date.now() - last > 1000) run()
  }
  document.addEventListener('visibilitychange', onShow)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onShow)
  }
}
