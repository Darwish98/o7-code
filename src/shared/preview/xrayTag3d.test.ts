import { transformSync } from 'esbuild'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { babylonAdapter, engineHook, phaserAdapter, pixiAdapter, playcanvasAdapter, tagJsx, tagThree, threeAdapter, xrayEngines, xraySystems } from './xrayTag'

const compiles = (code: string, loader: 'ts' | 'tsx' | 'js'): boolean => {
  try {
    transformSync(code, { loader, jsx: 'preserve' })
    return true
  } catch {
    return false
  }
}

const SCENE = `import * as THREE from 'three'
import { Mesh, SphereGeometry } from 'three'
// new Cloud() in a comment stays as it is
export function makeSky(scene: THREE.Scene): Mesh[] {
  const sky = new THREE.Group()
  const clouds = [0, 1, 2].map((i) => new Mesh(
    new SphereGeometry(1, 16, 16),
    new THREE.MeshStandardMaterial({ color: 'white', transparent: true })
  ))
  const wind = new THREE.Vector3(1, 0, 0)
  const label = 'a new Mesh() in a string'
  const map = new Map<string, Mesh>()
  scene.add(sky, new THREE.AmbientLight(0xffffff, 0.4))
  return clouds
}
class Rain extends THREE.Points {}
export const rain = () => new Rain()
`

describe('X-ray: where things are made', () => {
  it('notes where each object is made, and leaves vectors, maps, strings and comments alone', () => {
    const out = tagThree(SCENE, 'src/sky.ts')
    expect(out).toContain('const sky = globalThis.__agentshipXray("src/sky.ts:5", new THREE.Group())')
    // A call that spans lines is wrapped whole, and keeps the line it starts on.
    expect(out).toContain('(i) => globalThis.__agentshipXray("src/sky.ts:6", new Mesh(\n    new SphereGeometry(1, 16, 16),')
    expect(out).toContain('scene.add(sky, globalThis.__agentshipXray("src/sky.ts:13", new THREE.AmbientLight(0xffffff, 0.4)))')
    expect(out).toContain('() => globalThis.__agentshipXray("src/sky.ts:17", new Rain())')
    expect(out).toContain('const wind = new THREE.Vector3(1, 0, 0)')
    expect(out).toContain("'a new Mesh() in a string'")
    expect(out).toContain('// new Cloud() in a comment')
    expect(out).toContain('new Map<string, Mesh>()')
    expect(out.split('\n')).toHaveLength(SCENE.split('\n').length)
    expect(compiles(out, 'ts')).toBe(true)
  })

  it('notes fog and Babylon-built meshes too', () => {
    const out = tagThree('scene.fog = new THREE.FogExp2(0xcccccc, 0.04)\nconst box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene)\nconst g = MeshBuilder.CreateGround("g", {})\n', 'src/w.ts')
    expect(out).toContain('scene.fog = globalThis.__agentshipXray("src/w.ts:1", new THREE.FogExp2(0xcccccc, 0.04))')
    expect(out).toContain('const box = globalThis.__agentshipXray("src/w.ts:2", BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene))')
    expect(out).toContain('const g = globalThis.__agentshipXray("src/w.ts:3", MeshBuilder.CreateGround("g", {}))')
  })

  it('never turns text inside JSX into code', () => {
    const app = 'export const Help = () => <p>Make a new Cloud(s) by dragging</p>\n'
    expect(tagThree(app, 'src/Help.tsx')).toBe(app)
  })

  it('tags React Three Fiber objects through one userData key, and only in a project that uses it', () => {
    const fiber = 'export const Cloud = () => (\n  <mesh position={[0, 2, 0]}>\n    <sphereGeometry />\n  </mesh>\n)\n'
    expect(tagJsx(fiber, 'src/Cloud.tsx')).toBe(fiber)
    const out = tagJsx(fiber, 'src/Cloud.tsx', true)
    expect(out).toContain('<mesh userData-xray="src/Cloud.tsx:2" position={[0, 2, 0]}>')
    expect(out).toContain('<sphereGeometry />')
    expect(compiles(out, 'tsx')).toBe(true)
  })

  it('ships every part served into the page as a function that stands on its own', () => {
    for (const f of [engineHook, xrayEngines, threeAdapter, babylonAdapter, pixiAdapter, phaserAdapter, playcanvasAdapter, xraySystems]) expect(compiles(`(${f.toString()})`, 'js')).toBe(true)
  })
})

// The page these run in, as far as they use it.
const w = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 }) }
beforeEach(() => {
  for (const k of ['window', '__THREE_DEVTOOLS__', '__agentshipThree', '__agentshipXray', '__agentshipSources', '__agentshipApps', '__PIXI_APP_INIT__']) saved[k] = w[k]
  w.window = globalThis
  engineHook()
})
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete w[k]
    else w[k] = v
  }
})
const mark = (src: string, o: unknown): unknown => (w.__agentshipXray as (s: string, o: unknown) => unknown)(src, o)

describe('X-ray: the hook that runs before the app', () => {
  it('hears about each scene three.js makes, and learns its camera and canvas from the frame drawn to the screen', () => {
    const scene: Record<string, unknown> = { isScene: true }
    ;(w.__THREE_DEVTOOLS__ as EventTarget).dispatchEvent(new CustomEvent('observe', { detail: scene }))
    const theirs: unknown[] = []
    scene.onBeforeRender = (...a: unknown[]) => theirs.push(a.length)
    const draw = scene.onBeforeRender as (...a: unknown[]) => void
    draw({ domElement: canvas }, scene, 'mirror camera', { isRenderTarget: true })
    draw({ domElement: canvas }, scene, 'main camera', null)
    const views = (w.__agentshipThree as { views: Map<unknown, { camera: string; canvas: unknown }> }).views
    expect(views.get(scene)).toMatchObject({ camera: 'main camera', canvas })
    // The app's own onBeforeRender, set after ours, still runs.
    expect(theirs).toEqual([4, 4])
  })

  it('notes where anything was made once, and gives it back unchanged', () => {
    const mesh = { isObject3D: true, userData: {} as Record<string, unknown> }
    expect(mark('src/a.ts:1', mesh)).toBe(mesh)
    mark('src/b.ts:9', mesh)
    expect(mesh.userData.xray).toBe('src/a.ts:1')
    const fog = { isFog: true }
    mark('src/w.ts:4', fog)
    expect((w.__agentshipSources as WeakMap<object, string>).get(fog)).toBe('src/w.ts:4')
    expect(mark('src/a.ts:2', 7)).toBe(7)
  })

  it('catches each Pixi application as it starts, and still calls a hook that was there before', () => {
    w.__PIXI_APP_INIT__ = undefined
    const before: unknown[] = []
    w.__PIXI_APP_INIT__ = (app: unknown) => before.push(app)
    engineHook()
    ;(w.__PIXI_APP_INIT__ as (a: unknown, v: string) => void)('app', '8.0.0')
    expect(w.__agentshipApps).toEqual(['app'])
    expect(before).toEqual(['app'])
  })
})

describe('X-ray: engines', () => {
  it('three.js: says what fills the sky where nothing is hit (fog, background, lights) and where each was made', () => {
    const color = (h: string) => ({ isColor: true, getHexString: () => h })
    const fog = { isFogExp2: true, density: 0.04, color: color('ccddee') }
    const sun = { isLight: true, type: 'DirectionalLight', name: 'Sun', color: color('fff3e0'), intensity: 2 }
    mark('src/weather.ts:12', fog)
    mark('src/light.ts:3', sun)
    const scene = { isScene: true, fog, background: color('cfd8dc'), traverse: (f: (o: unknown) => void) => [sun].forEach(f) }
    ;(w.__agentshipThree as { views: Map<unknown, unknown> }).views.set(scene, { scene, camera: {}, canvas })
    const T = { Raycaster: class {}, Vector2: class {}, Vector3: class {}, Box3: class {} } as unknown as Record<string, new () => unknown>
    const air = threeAdapter(T as never).atmosphere(100, 100)
    expect(air?.label).toBe('Sky and atmosphere')
    expect(air?.details).toEqual([
      { label: 'Fog', value: 'exponential, density 0.04, #ccddee', src: 'src/weather.ts:12' },
      { label: 'Sky', value: '#cfd8dc', src: undefined },
      { label: 'Sun', value: '#fff3e0, intensity 2', src: 'src/light.ts:3' }
    ])
    expect(threeAdapter(T as never).atmosphere(900, 900)).toBeNull()
  })

  it('Babylon: picks the mesh under the pointer with the scene’s own pick, and finds where it was built', () => {
    const material = { name: 'grass', getClassName: () => 'StandardMaterial' }
    const ground = { name: 'ground', parent: null, material, getClassName: () => 'Mesh' }
    mark('src/world.ts:20', ground)
    const picks: number[][] = []
    const scene = {
      activeCamera: {},
      getEngine: () => ({ getRenderingCanvas: () => canvas }),
      pick: (x: number, y: number) => {
        picks.push([x, y])
        return { hit: true, pickedMesh: ground }
      },
      meshes: [ground],
      transformNodes: [],
      lights: [],
      fogMode: 2,
      fogDensity: 0.01,
      fogColor: { toHexString: () => '#DDEEFF' },
      clearColor: { toHexString: () => '#CFD8DCFF' }
    }
    const B = { EngineStore: { Instances: [{ scenes: [scene] }] } }
    const a = babylonAdapter(B)
    expect(a.pick(120, 80)).toMatchObject({ obj: ground, src: 'src/world.ts:20', label: 'ground', details: [{ label: 'Material', value: 'StandardMaterial grass' }] })
    expect(picks).toEqual([[120, 80]])
    expect(a.objects()).toEqual([{ obj: ground, src: 'src/world.ts:20' }])
    expect(a.atmosphere(10, 10)?.details[0]).toEqual({ label: 'Fog', value: 'exponential squared, density 0.01, #DDEEFF' })
  })

  it('Pixi: picks the topmost tagged sprite under the pointer, in the stage’s own pixels', () => {
    const bounds = (x: number, y: number, width: number, height: number) => () => ({ x, y, width, height })
    const back = { label: 'Background', visible: true, children: [], getBounds: bounds(0, 0, 800, 600) }
    const bird = { label: 'Bird', visible: true, children: [], getBounds: bounds(380, 280, 40, 40) }
    const stage = { visible: true, children: [back, bird], getBounds: bounds(0, 0, 800, 600) }
    for (const o of [back, bird]) Object.assign(o, { parent: stage })
    mark('src/scene.ts:5', back)
    mark('src/bird.ts:9', bird)
    // The canvas is shown at half its size: 400 × 300 on screen for an 800 × 600 stage.
    ;(w.__agentshipApps as unknown[]).push({ stage, canvas, renderer: { screen: { width: 800, height: 600 } } })
    const a = pixiAdapter()
    expect(a.pick(200, 150)).toMatchObject({ src: 'src/bird.ts:9', label: 'Bird' })
    expect(a.pick(20, 20)).toMatchObject({ src: 'src/scene.ts:5', label: 'Background' })
    expect(a.rect(bird)).toEqual({ left: 190, top: 140, width: 20, height: 20 })
  })
})

describe('X-ray: Phaser and PlayCanvas', () => {
  it('notes where Phaser game objects are made, including statements on a line of their own', () => {
    const code = "create() {\n  this.add.image(400, 300, 'sky')\n  const bird = this.physics.add.sprite(100, 100, 'bird')\n  this.add.existing(bird)\n  scene.children.add(x)\n}\n"
    const out = tagThree(code, 'src/Game.ts')
    expect(out).toContain('  globalThis.__agentshipXray("src/Game.ts:2", this.add.image(400, 300, \'sky\'))')
    expect(out).toContain('const bird = globalThis.__agentshipXray("src/Game.ts:3", this.physics.add.sprite(100, 100, \'bird\'))')
    // Adding something that already exists, or to a list, makes nothing new.
    expect(out).toContain('  this.add.existing(bird)')
    expect(out).toContain('  scene.children.add(x)')
    expect(compiles(out.replace('create() {', 'function create() {'), 'ts')).toBe(true)
  })

  it('Phaser: picks the topmost object under the pointer, in the camera’s view of the scene', () => {
    const bounds = (x: number, y: number, width: number, height: number) => () => ({ x, y, width, height, contains: (px: number, py: number) => px >= x && px <= x + width && py >= y && py <= y + height })
    const sky = { name: '', type: 'Image', texture: { key: 'sky' }, depth: 0, visible: true, getBounds: bounds(0, 0, 800, 600) }
    const bird = { name: 'Bird', type: 'Sprite', texture: { key: 'bird' }, depth: 1, visible: true, getBounds: bounds(380, 280, 40, 40) }
    mark('src/Game.ts:2', sky)
    mark('src/Game.ts:3', bird)
    // The camera has scrolled 100 to the right; the canvas is shown at half its size.
    const cam = { getWorldPoint: (x: number, y: number) => ({ x: x + 100, y }), worldView: { x: 100, y: 0 }, zoom: 1, x: 0, y: 0 }
    const scene = { cameras: { main: cam }, children: { list: [sky, bird] } }
    Object.assign(sky, { scene })
    Object.assign(bird, { scene })
    mark('src/main.ts:5', { isBooted: true, scene: { getScenes: () => [scene] }, canvas, scale: { width: 800, height: 600 } })
    const a = phaserAdapter()
    // (140, 150) on screen is (280, 300) on the canvas, which is (380, 300) in the world: the bird.
    expect(a.pick(140, 150)).toMatchObject({ src: 'src/Game.ts:3', label: 'Bird', details: [{ label: 'Picture', value: 'bird' }] })
    expect(a.pick(10, 10)).toMatchObject({ src: 'src/Game.ts:2', label: 'sky' })
    expect(a.rect(bird)).toEqual({ left: 140, top: 140, width: 20, height: 20 })
    expect(a.objects().map((o) => o.src)).toEqual(['src/Game.ts:2', 'src/Game.ts:3'])
  })

  it('PlayCanvas: hits the nearest entity whose box the camera ray passes through', () => {
    class Vec3 {
      constructor(public x = 0, public y = 0, public z = 0) {}
      set(x: number, y: number, z: number): this {
        Object.assign(this, { x, y, z })
        return this
      }
      clone(): Vec3 {
        return new Vec3(this.x, this.y, this.z)
      }
      sub(o: Vec3): this {
        return this.set(this.x - o.x, this.y - o.y, this.z - o.z)
      }
      normalize(): this {
        const l = Math.hypot(this.x, this.y, this.z) || 1
        return this.set(this.x / l, this.y / l, this.z / l)
      }
      distance(o: Vec3): number {
        return Math.hypot(this.x - o.x, this.y - o.y, this.z - o.z)
      }
    }
    class Ray {
      constructor(public origin: Vec3, public direction: Vec3) {}
    }
    // A box straight ahead along z, from depth `near` to `near + 1`.
    const box = (near: number) => ({
      intersectsRay: (_ray: Ray, at: Vec3) => (at.set(0, 0, near), true),
      getMin: () => new Vec3(-1, -1, near),
      getMax: () => new Vec3(1, 1, near + 1)
    })
    const entity = (name: string, near: number, parent: unknown = null) => ({ name, parent, children: [] as unknown[], enabled: true, render: { meshInstances: [{ aabb: box(near), material: { name: `${name} paint` } }] } })
    const tree = entity('Tree', 5)
    const hill = entity('Hill', 9)
    const root = { name: 'Root', parent: null, children: [tree, hill] }
    Object.assign(tree, { parent: root })
    Object.assign(hill, { parent: root })
    mark('src/scene.ts:8', tree)
    mark('src/scene.ts:12', hill)
    const camera = {
      enabled: true,
      entity: { enabled: true },
      nearClip: 0.1,
      farClip: 100,
      screenToWorld: (_x: number, _y: number, z: number, out = new Vec3()) => out.set(0, 0, z),
      worldToScreen: (v: Vec3, out: Vec3) => out.set(200 + v.x * 10, 150 + v.y * 10, v.z)
    }
    const renders = [tree, hill].map((e) => ({ enabled: true, entity: e, meshInstances: e.render.meshInstances }))
    const app = {
      root: { ...root, findComponents: (k: string) => (k === 'camera' ? [camera] : k === 'render' ? renders : []) },
      graphicsDevice: { canvas },
      scene: { fog: { type: 'exp2', density: 0.02, color: { toString: () => '#cfd8dc' } } }
    }
    const a = playcanvasAdapter({ AppBase: { getApplication: () => app }, Ray, Vec3 })
    expect(a.pick(200, 150)).toMatchObject({ obj: tree, src: 'src/scene.ts:8', label: 'Tree', details: [{ label: 'Material', value: 'Tree paint' }] })
    expect(a.rect(tree)).toEqual({ left: 190, top: 140, width: 20, height: 20 })
    expect(a.atmosphere(10, 10)?.details[0]).toEqual({ label: 'Fog', value: 'exp2, density 0.02, #cfd8dc' })
  })
})
