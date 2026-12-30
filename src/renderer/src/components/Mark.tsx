import type { JSX } from 'react'

/** The o7 mark: Pip's head is the o, the 7 is an arm raised in salute. The app icon (build/icon.png) is the same drawing. */
export function Mark({ height }: { height: number }): JSX.Element {
  return (
    <svg className="mark" viewBox="4 6 106 70" height={height} role="img" aria-label="o7">
      <path className="mark-head" d="M17 27h30l9 9v26l-9 9H17l-9-9V36z" strokeWidth="6" strokeLinejoin="round" />
      <path className="mark-eyes" d="M19 39h8v19h-8zM37 39h8v19h-8z" />
      <path className="mark-arm" d="M69 14h33L82 67" fill="none" strokeWidth="14" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
