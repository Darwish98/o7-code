import { describe, expect, it } from 'vitest'
import type { MindStep } from './mind'
import { CLOCK_R, commonDir, frame, orbitScene, ORBIT_SIZE, starIn, toneOf, trailPath } from './orbit'

let n = 0
const tool = (tool: string, target: string, over: Partial<MindStep> = {}): MindStep => ({ id: `s${++n}`, at: n, kind: 'tool', text: `${tool} ${target}`, tool, target, ok: true, ...over })
const say = (text: string): MindStep => ({ id: `s${++n}`, at: n, kind: 'say', text })
const think = (): MindStep => ({ id: `s${++n}`, at: n, kind: 'thought', text: '' })

const steps: MindStep[] = [
  think(),
  say('Reading first.'),
  tool('Read', 'C:\\repo\\src\\login.ts'),
  tool('Read', 'C:/repo/src/lib/token.ts'),
  tool('Grep', 'expired'),
  tool('Edit', 'C:/repo/src/login.ts', { diff: { added: 9, removed: 2 } }),
  tool('Read', 'C:/repo/package.json'),
  tool('Bash', 'npm test', { ok: false, error: 'FAIL' }),
  tool('Edit', 'C:/repo/src/login.ts', { diff: { added: 1, removed: 1 } })
]

const inside = (x: number, y: number): boolean => x >= 0 && y >= 0 && x <= ORBIT_SIZE && y <= ORBIT_SIZE

describe('Orbit: a session as a star chart', () => {
  it('puts one star per file, named relative to the project, with its reads and edits', () => {
    const s = orbitScene(steps, [])
    expect(s.stars.map((x) => x.label).sort()).toEqual(['login.ts', 'package.json', 'token.ts'])
    const login = s.stars.find((x) => x.label === 'login.ts')!
    expect(login).toMatchObject({ group: 'src', dir: 'src', reads: 1, edits: 2, added: 10, removed: 3, touches: [2, 5, 8] })
    expect(s.stars.find((x) => x.label === 'token.ts')!.dir).toBe('src/lib')
    expect(s.stars.find((x) => x.label === 'package.json')!.group).toBe('.')
    expect(s.wedges.map((w) => w.group)).toEqual(['.', 'src'])
    for (const st of s.stars) expect(inside(st.x, st.y)).toBe(true)
  })

  it('places the same file in the same spot every time', () => {
    const a = orbitScene(steps, []).stars.find((x) => x.label === 'token.ts')!
    const b = orbitScene(steps, []).stars.find((x) => x.label === 'token.ts')!
    expect([a.x, a.y]).toEqual([b.x, b.y])
  })

  it('draws attention as a trail ending on the file it touched last', () => {
    const s = orbitScene(steps, [])
    expect(s.trail).toHaveLength(5)
    expect(s.head?.path).toBe('C:/repo/src/login.ts')
    expect(trailPath(s.trail)).toMatch(/^M [\d.]+ [\d.]+( Q [\d. ]+){4}$/)
    expect(trailPath(s.trail.slice(0, 1))).toBe('')
  })

  it('ticks every step around the rim, red where one failed, and knows what it is doing now', () => {
    const s = orbitScene(steps, [])
    expect(s.ticks).toHaveLength(steps.length)
    expect(s.ticks.map((t) => t.tone)).toEqual(['thought', 'say', 'read', 'read', 'search', 'edit', 'read', 'failed', 'edit'])
    for (const t of s.ticks) expect(Math.hypot(t.x2 - ORBIT_SIZE / 2, t.y2 - ORBIT_SIZE / 2)).toBeCloseTo(CLOCK_R, 0)
    expect(s.now).toBe('edit')
  })

  it('replays: the scene after the first k steps is what it knew then', () => {
    const early = orbitScene(steps, [], 4)
    expect(early.stars.map((x) => x.label).sort()).toEqual(['login.ts', 'token.ts'])
    expect(early.ticks).toHaveLength(4)
    expect(early.now).toBe('read')
    expect(orbitScene(steps, [], 0)).toMatchObject({ stars: [], ticks: [], head: null, now: null })
  })

  it('draws its plan as one arc per task, keeping each task’s status', () => {
    const s = orbitScene(steps, [
      { content: 'Find it', status: 'completed' },
      { content: 'Fix it', status: 'in_progress' },
      { content: 'Test it', status: 'pending' }
    ])
    expect(s.plan.map((p) => p.status)).toEqual(['completed', 'in_progress', 'pending'])
    expect(s.plan.every((p) => p.d.startsWith('M '))).toBe(true)
    expect(orbitScene(steps, [{ content: 'One', status: 'pending' }]).plan).toHaveLength(1)
  })

  it('finds the project folder all the paths share', () => {
    expect(commonDir(['/r/src/a.ts', '/r/src/lib/b.ts', '/r/package.json'])).toBe('/r')
    expect(commonDir(['/r/a.ts'])).toBe('/r')
    expect(commonDir([])).toBe('')
    expect(toneOf({ id: 'x', at: 0, kind: 'prompt', text: 'hi' })).toBe('prompt')
  })

  it('highlights a group of stars, and frames any set of them for zooming in', () => {
    const s = orbitScene(steps, [])
    expect(s.stars.filter((x) => starIn(x, 'edit')).map((x) => x.label)).toEqual(['login.ts'])
    expect(s.stars.filter((x) => starIn(x, 'read')).map((x) => x.label).sort()).toEqual(['package.json', 'token.ts'])
    const f = frame([{ x: 100, y: 100 }, { x: 200, y: 150 }])
    expect(f.w).toBeGreaterThanOrEqual(160)
    expect(f.x + f.w / 2).toBeCloseTo(150)
    expect(f.y + f.w / 2).toBeCloseTo(125)
    expect(frame([])).toEqual({ x: 0, y: 0, w: ORBIT_SIZE })
  })
})
