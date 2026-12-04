import { useCallback, useEffect, useState } from 'react'

export type Theme = 'light' | 'dark'

const KEY = 'agent-ship:theme'

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // storage unavailable: fall through to the OS preference
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function apply(theme: Theme): void {
  document.documentElement.dataset.theme = theme
}

/** Set the saved (or OS-preferred) theme before first paint. */
export function initTheme(): void {
  apply(initialTheme())
}

/** The theme in force, for components that must pass it on (the canvas); follows the toggle. */
export function useCurrentTheme(): Theme {
  const read = (): Theme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const [theme, setTheme] = useState<Theme>(read)
  useEffect(() => {
    const watch = new MutationObserver(() => setTheme(read()))
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => watch.disconnect()
  }, [])
  return theme
}

/** What a person chose: a theme, or to follow the computer's own setting. */
export type ThemeChoice = Theme | 'system'

function savedChoice(): ThemeChoice {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // storage unavailable
  }
  return 'system'
}

/** Settings, Appearance: light, dark, or the computer's own setting (followed while Agent Ship is open). */
export function useThemeChoice(): { choice: ThemeChoice; choose: (c: ThemeChoice) => void } {
  const [choice, setChoice] = useState<ThemeChoice>(savedChoice)
  useEffect(() => {
    if (choice !== 'system' || !window.matchMedia) return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const follow = (): void => apply(media.matches ? 'dark' : 'light')
    media.addEventListener('change', follow)
    return () => media.removeEventListener('change', follow)
  }, [choice])
  const choose = useCallback((c: ThemeChoice) => {
    try {
      if (c === 'system') localStorage.removeItem(KEY)
      else localStorage.setItem(KEY, c)
    } catch {
      // not persisted; still applies for this session
    }
    apply(c === 'system' ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : c)
    setChoice(c)
  }, [])
  return { choice, choose }
}

export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'))
  const toggle = useCallback(() => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark'
    apply(next)
    try {
      localStorage.setItem(KEY, next)
    } catch {
      // not persisted; still applies for this session
    }
    setTheme(next)
  }, [theme])
  return { theme, toggle }
}
