// What the person sets on a project's Launch screen, kept on this computer only: its link, their
// picture of the app, and the words they changed.
const key = (projectId: string, what: string): string => `agentship.launch.${projectId}.${what}`

export function kept(projectId: string, what: string): string {
  try {
    return localStorage.getItem(key(projectId, what)) ?? ''
  } catch {
    return ''
  }
}

export function keep(projectId: string, what: string, value: string): void {
  try {
    if (value) {
      localStorage.setItem(key(projectId, what), value)
      localStorage.setItem(key(projectId, `${what}.at`), String(Date.now()))
    } else {
      localStorage.removeItem(key(projectId, what))
      localStorage.removeItem(key(projectId, `${what}.at`))
    }
  } catch {
    /* Full, or not allowed: it still shows until the screen closes. */
  }
}

/** When it was last changed, or 0. */
export const keptAt = (projectId: string, what: string): number => Number(kept(projectId, `${what}.at`)) || 0

/** A picture made small enough to keep: at most 1200 wide, as a JPEG. */
export async function shrink(dataUrl: string): Promise<string> {
  const img = await load(dataUrl)
  const scale = Math.min(1, 1200 / img.naturalWidth)
  const c = document.createElement('canvas')
  c.width = Math.round(img.naturalWidth * scale)
  c.height = Math.round(img.naturalHeight * scale)
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'
  g.fillRect(0, 0, c.width, c.height)
  g.drawImage(img, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.88)
}

export function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('That picture could not be read.'))
    img.src = src
  })
}
