import { transformSync } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { tagJsx, xrayOverlay } from './xrayTag'

const APP = `import { useState } from 'react'
// <div> in a comment stays as it is
/* and <span> in a block comment too */
export function App(): JSX.Element {
  const [items, setItems] = useState<string[]>([])
  const label = 'a <b> in a string'
  const tpl = \`<i>\${items.length > 0 ? \`n: \${items.length}\` : '<none>'}</i>\`
  if (items.length < 2 && items.length >= 0) console.log(label, tpl)
  return (
    <main className="app">
      <h1>Spent this month</h1>
      {items.map((i) => <li key={i}>{i}</li>)}
      <Card title="x" />
      <input value="" onChange={() => setItems([])} />
      <>
        <p>Don't worry</p>
      </>
    </main>
  )
}
const list = () => <ul>
  <li>one</li>
</ul>
`

/** Whether code still compiles, by the same compiler the preview's dev server uses. */
const parses = (code: string, loader: 'tsx' | 'js' = 'tsx'): boolean => {
  try {
    transformSync(code, { loader, jsx: 'preserve' })
    return true
  } catch {
    return false
  }
}

describe('X-ray tags', () => {
  it('tags every HTML element in JSX with its file and line, and nothing else', () => {
    const out = tagJsx(APP, 'src/App.tsx')
    expect(out).toContain('<main data-xray="src/App.tsx:10" className="app">')
    expect(out).toContain('<h1 data-xray="src/App.tsx:11">Spent this month</h1>')
    expect(out).toContain('<li data-xray="src/App.tsx:12" key={i}>')
    expect(out).toContain('<input data-xray="src/App.tsx:14" value=""')
    // An apostrophe in JSX text does not hide the elements after it.
    expect(out).toContain('<p data-xray="src/App.tsx:16">')
    expect(out).toContain('const list = () => <ul data-xray="src/App.tsx:21">')
    expect(out).toContain('<li data-xray="src/App.tsx:22">one</li>')
    // Components, fragments, generics, comparisons, strings, templates and comments are left alone.
    expect(out).toContain('<Card title="x" />')
    expect(out).toContain('useState<string[]>([])')
    expect(out).toContain("'a <b> in a string'")
    expect(out).toContain("'<none>'")
    expect(out).toContain('`<i>${')
    expect(out).toContain('// <div> in a comment')
    expect(out).toContain('/* and <span> in a block')
    expect(out).toContain('items.length < 2')
    // Still valid code.
    expect(parses(APP)).toBe(true)
    expect(parses(out)).toBe(true)
  })

  it('leaves a 3D scene alone, so React Three Fiber never gets an attribute it does not know', () => {
    const scene = `export const Clouds = () => (
  <group position={[0, 2, 0]}>
    <mesh onPointerDown={() => null}>
      <sphereGeometry args={[1, 32, 32]} />
      <meshStandardMaterial transparent opacity={0.8} />
    </mesh>
    <line><bufferGeometry /><lineBasicMaterial /></line>
    <ambientLight intensity={0.4} />
  </group>
)
export const Hud = () => <div className="hud"><button>Rain</button></div>
`
    const out = tagJsx(scene, 'src/Clouds.tsx')
    expect(out.split('\n').slice(0, 9).join('\n')).toBe(scene.split('\n').slice(0, 9).join('\n'))
    expect(out).toContain('<div data-xray="src/Clouds.tsx:11" className="hud"><button data-xray="src/Clouds.tsx:11">Rain</button>')
  })

  it('leaves code without JSX exactly as it was', () => {
    const plain = 'export const less = (a: number, b: number): boolean => a<b\nconst m = new Map<string, number>()\n'
    expect(tagJsx(plain, 'src/x.tsx')).toBe(plain)
  })

  it('ships an overlay that stands on its own', () => {
    // The preview gets its source text, so it must be a complete function that parses by itself.
    const src = `(${xrayOverlay.toString()})()`
    expect(parses(src, 'js')).toBe(true)
    expect(parses(`const tag = ${tagJsx.toString()}`, 'js')).toBe(true)
    expect(`(${tagJsx.toString()})`).toContain('data-xray')
  })
})
