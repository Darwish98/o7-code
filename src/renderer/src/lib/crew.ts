// Crew identity: a stable per-agent colour.
// Distinct enough to tell six agents apart at 28px, on light or dark.

export interface CrewColor {
  body: string
  dark: string
}

export const CREW_COLORS: CrewColor[] = [
  // Earthy tones that sit beside Pip's cream and graphite. None is orange:
  // that is the colour of needs-you.
  { body: '#8E86C9', dark: '#5D5596' }, // heather
  { body: '#6FA88F', dark: '#467560' }, // sage
  { body: '#6E95C2', dark: '#46668E' }, // slate
  { body: '#C98593', dark: '#93566A' }, // rose clay
  { body: '#C9A55A', dark: '#8E722F' }, // ochre
  { body: '#5FA3A6', dark: '#3C7174' } // teal
]

function hash(str: string): number {
  let h = 0
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0
  return h
}

export function colorFor(key: string): CrewColor {
  return CREW_COLORS[hash(key) % CREW_COLORS.length]
}

export function truncate(str: string, n: number): string {
  return str.length > n ? `${str.slice(0, n - 1)}…` : str
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`
  return String(n)
}

export function formatAgo(ts: number): string {
  const secs = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (secs < 60) return 'just now'
  const mins = Math.round(secs / 60)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}
