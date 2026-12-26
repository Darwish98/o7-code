/// <reference lib="dom" />
// What X-ray adds to a project's code while it runs in the preview, and only there: nothing is written
// to the project's files. Both functions are self-contained on purpose: the preview's dev server gets
// their source text (fn.toString()), so they must not use anything from outside their own body.

/**
 * Tags every HTML element in JSX with where it is written: `<h1` becomes `<h1 data-xray="src/App.tsx:12"`.
 * Strings, comments and template text are skipped. It only ever adds an attribute right after a tag
 * name, and only where a JSX element can start, so the code means the same as before.
 */
export function tagJsx(code: string, file: string, scene = false): string {
  const n = code.length
  const ident = /[A-Za-z0-9_$]/
  const space = /\s/
  // Inside a template literal's ${…}, braces are counted so the template resumes at the right one.
  const stack: ('brace' | 'tpl')[] = []
  // Only real HTML and SVG elements. A 3D scene's JSX (React Three Fiber's <mesh>, <group>, <line>) is
  // lowercase too, and an attribute it does not know can break it, so names three.js also uses are left out.
  const html = new Set(
    (
      'a abbr address article aside b blockquote body br button caption cite code col colgroup dd del details dfn dialog div dl dt em ' +
      'fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i iframe img input ins kbd label legend li main mark menu meter ' +
      'nav ol optgroup option output p picture pre progress q s samp section select small span strong sub summary sup table tbody td ' +
      'textarea tfoot th thead time tr u ul var video canvas svg circle ellipse g polygon polyline rect path defs linearGradient ' +
      'radialGradient stop clipPath mask pattern use symbol tspan foreignObject'
    ).split(' ')
  )
  // In a React Three Fiber project, its objects are tagged too, through userData: `userData-xray` sets one
  // key and leaves the rest of the object's userData alone.
  const objects = new Set(
    scene ? 'mesh instancedMesh skinnedMesh batchedMesh group points line lineSegments lineLoop sprite lOD'.split(' ') : []
  )
  let out = ''
  let i = 0
  let line = 1
  let last = ''
  const startsJsx = (): boolean => {
    if (!last) return true
    if (last === ')' || last === ']' || last === '.') return false
    if (!ident.test(last)) return true
    // After a keyword an expression starts: `return <div>`.
    // Only the end of what is written so far matters: looking at all of it made long files slow.
    return /(?:^|[^A-Za-z0-9_$.])(?:return|yield|await|case|default|in|of|typeof|void)$/.test(out.slice(-64).trimEnd())
  }
  const template = (): void => {
    // From just after a backtick (or a `}` closing ${…}) to the closing backtick or the next ${.
    while (i < n) {
      const c = code[i]
      if (c === '\\') {
        out += code.slice(i, i + 2)
        if (code[i + 1] === '\n') line++
        i += 2
        continue
      }
      if (c === '`') {
        out += c
        i++
        last = '`'
        return
      }
      if (c === '$' && code[i + 1] === '{') {
        out += '${'
        i += 2
        stack.push('tpl')
        last = '{'
        return
      }
      if (c === '\n') line++
      out += c
      i++
    }
  }
  while (i < n) {
    const c = code[i]
    const d = code[i + 1]
    if (c === '\n') {
      line++
      out += c
      i++
      continue
    }
    if (c === '/' && d === '/') {
      const e = code.indexOf('\n', i)
      const j = e < 0 ? n : e
      out += code.slice(i, j)
      i = j
      continue
    }
    if (c === '/' && d === '*') {
      const e = code.indexOf('*/', i + 2)
      const j = e < 0 ? n : e + 2
      const chunk = code.slice(i, j)
      line += chunk.split('\n').length - 1
      out += chunk
      i = j
      continue
    }
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < n && code[j] !== c && code[j] !== '\n') j += code[j] === '\\' ? 2 : 1
      // A quote with no partner on its line (an apostrophe in JSX text) ends at the line, which is counted as usual.
      const end = code[j] === c ? j + 1 : j
      out += code.slice(i, end)
      i = end
      last = c
      continue
    }
    if (c === '`') {
      out += c
      i++
      template()
      continue
    }
    if (c === '{') stack.push('brace')
    if (c === '}') {
      if (stack.pop() === 'tpl') {
        out += c
        i++
        template()
        continue
      }
    }
    if (c === '<' && d !== undefined && /[a-z]/.test(d) && startsJsx()) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_\-:.]/.test(code[j])) j++
      const name = code.slice(i + 1, j)
      const after = code[j]
      const ends = after === '>' || after === '/' || (after !== undefined && space.test(after))
      if (ends && (html.has(name) || objects.has(name))) {
        out += objects.has(name) ? `<${name} userData-xray="${file}:${line}"` : `<${name} data-xray="${file}:${line}"`
        i = j
        last = 'x'
        continue
      }
    }
    if (!space.test(c)) last = c
    out += c
    i++
  }
  return out
}

/**
 * Runs inside the previewed app. When the app's parent (Agent Ship) turns X-ray on, it outlines the
 * element under the pointer, says where it is written, and lets a click pick it. The parent can also
 * mark elements (what a decision would change, what nobody asked for).
 */
export function xrayOverlay(): void {
  if (window.parent === window) return
  const send = (data: Record<string, unknown>): void => window.parent.postMessage({ source: 'agentship-xray', ...data }, '*')
  let on = false
  const box = document.createElement('div')
  box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #d97a2b;border-radius:4px;background:rgba(217,122,43,.08);display:none;transition:all 80ms ease-out'
  const marks = document.createElement('style')
  document.documentElement.appendChild(box)
  document.head.appendChild(marks)
  const tagged = (el: EventTarget | null): HTMLElement | null => (el instanceof Element ? (el.closest('[data-xray]') as HTMLElement | null) : null)
  // Any part of any app can be picked: one X-ray did not tag (another stack, a library's element) is described
  // by what it is, so a change to it can still be asked for.
  const pickBox = document.createElement('div')
  pickBox.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:3px solid #2563eb;border-radius:4px;display:none'
  document.documentElement.appendChild(pickBox)
  let pickedEl: Element | null = null
  const place = (b: HTMLElement, el: Element, pad: number): void => {
    const r = el.getBoundingClientRect()
    b.style.display = 'block'
    b.style.left = `${r.left - pad}px`
    b.style.top = `${r.top - pad}px`
    b.style.width = `${r.width + pad * 2}px`
    b.style.height = `${r.height + pad * 2}px`
  }
  const follow = (): void => {
    if (pickedEl && on && pickedEl.isConnected) place(pickBox, pickedEl, 3)
    else pickBox.style.display = 'none'
  }
  window.addEventListener('scroll', follow, true)
  window.addEventListener('resize', follow)
  /** A short way to find it again: its id, or its tag, classes and place among its siblings, a few levels up. */
  const selectorOf = (el: Element): string => {
    const parts: string[] = []
    for (let e: Element | null = el; e && e !== document.body && e !== document.documentElement && parts.length < 4; e = e.parentElement) {
      if (e.id && /^[A-Za-z][\w-]*$/.test(e.id)) {
        parts.unshift(`#${e.id}`)
        break
      }
      const classes = [...e.classList].filter((c) => /^[A-Za-z][\w-]*$/.test(c) && c.length < 30).slice(0, 2)
      const same = e.parentElement ? [...e.parentElement.children].filter((s) => s.tagName === e!.tagName) : []
      parts.unshift(`${e.tagName.toLowerCase()}${classes.map((c) => `.${c}`).join('')}${same.length > 1 ? `:nth-of-type(${same.indexOf(e) + 1})` : ''}`)
    }
    return parts.join(' > ')
  }
  /** Its HTML, short: enough for an agent to find it in the code. */
  const htmlOf = (el: Element): string => {
    const html = el.outerHTML.replace(/\s+/g, ' ')
    return html.length > 600 ? `${html.slice(0, 600)}…` : html
  }
  const pickable = (t: EventTarget | null): Element | null => (t instanceof Element && t !== document.documentElement && t !== document.body && t !== box && t !== pickBox ? t : null)
  // A part X-ray did not tag is found in the code by what its framework notes about it in development (React,
  // Vue, Svelte, Angular), and else by what it says: Agent Ship searches the project and answers with a place,
  // which is noted on the element so its marks and later looks need no search.
  const ours = (file: unknown): file is string => typeof file === 'string' && Boolean(file) && !/node_modules|[\\/]\.pnpm[\\/]|^webpack\/runtime/.test(file)
  const own = (el: Element): string =>
    [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent ?? '')
      .join(' ')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 80)
  // Class names a tool made up (css-1x2y3z, svelte-abc12, sc-hash, _a1b2c3, Card_title__x7Yq2) say nothing
  // about where it is written. A word that only looks like hex ("feedback") is kept: a made-up one has a digit.
  const madeUp = /^(css-|sc-|jsx-|svelte-|ng-|emotion-|_)|(?=[0-9a-f]*\d)[0-9a-f]{5,}|__[\w-]{5}$/i
  const nameOf = (t: unknown): string => {
    const o = t as { displayName?: unknown; name?: unknown; render?: { displayName?: unknown; name?: unknown }; type?: unknown } | null
    if (!o || (typeof o !== 'function' && typeof o !== 'object')) return ''
    const n = o.displayName ?? o.name ?? o.render?.displayName ?? o.render?.name
    return typeof n === 'string' ? n : o.type ? nameOf(o.type) : ''
  }
  const probeOf = (el: Element): Record<string, unknown> => {
    const probe: Record<string, unknown> = { tag: el.tagName.toLowerCase() }
    const components: string[] = []
    const note = (n: string): void => {
      n = n.replace(/^_+/, '').replace(/\$\d+$/, '')
      if (/^[A-Z][\w$]*$/.test(n) && !components.includes(n) && components.length < 10) components.push(n)
    }
    const at = (file: string, line?: unknown): void => {
      if (probe.file) return
      probe.file = file
      if (typeof line === 'number' && line > 0) probe.line = line
    }
    const bag = (e: Element): Record<string, any> => e as unknown as Record<string, any>
    // Svelte notes where each element is written.
    for (let e: Element | null = el; e && !probe.file; e = e.parentElement) {
      const loc = bag(e).__svelte_meta?.loc
      // Svelte 4 counts lines from zero (its location also has a character offset); Svelte 5 from one.
      if (ours(loc?.file)) at(loc.file, typeof loc.line === 'number' ? loc.line + ('char' in loc ? 1 : 0) : undefined)
    }
    // Vue notes the component's file.
    for (let e: Element | null = el; e && !probe.file; e = e.parentElement) {
      for (let c = bag(e).__vueParentComponent; c && !probe.file; c = c.parent) {
        if (ours(c.type?.__file)) at(c.type.__file)
        note(c.type?.name ?? c.type?.__name ?? '')
      }
      const v2 = bag(e).__vue__
      for (let c = v2; c && !probe.file; c = c.$parent) if (ours(c.$options?.__file)) at(c.$options.__file)
    }
    // React notes, in development, who rendered each element and (before React 19) the line it is written on.
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'))
    if (key) {
      const fiber = bag(el)[key]
      for (let f = fiber; f && !probe.file; f = f.return) if (ours(f._debugSource?.fileName)) at(f._debugSource.fileName, f._debugSource.lineNumber)
      for (let o = fiber?._debugOwner, i = 0; o && i < 30; o = o._debugOwner ?? o.owner, i++) note(typeof o.name === 'string' ? o.name : nameOf(o.type ?? o.elementType))
      for (let f = fiber?.return, i = 0; f && i < 60; f = f.return, i++) if (typeof f.type === 'function' || (f.type && typeof f.type === 'object')) note(nameOf(f.type))
    }
    // Angular names the component whose template holds it.
    const ng = (window as unknown as { ng?: { getOwningComponent?: (e: Element) => unknown; getComponent?: (e: Element) => unknown } }).ng
    try {
      const c = ng?.getComponent?.(el) ?? ng?.getOwningComponent?.(el)
      if (c) note(nameOf((c as { constructor?: unknown }).constructor))
    } catch {
      // Not an Angular element.
    }
    if (components.length) probe.components = components
    if (el.id) probe.id = el.id
    const classes = [...el.classList].filter((c) => !madeUp.test(c) && c.length < 40).slice(0, 6)
    if (classes.length) probe.classes = classes
    const text = own(el) || ((el as HTMLElement).innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 80)
    if (text) probe.text = text
    const attrs: Record<string, string> = {}
    for (const a of ['name', 'placeholder', 'aria-label', 'alt', 'title', 'href', 'action', 'for', 'type', 'value', 'src']) {
      const v = el.getAttribute(a)
      if (v && v.length < 120 && !(a === 'type' && /^(text|button|submit)$/.test(v))) attrs[a] = v
    }
    if (Object.keys(attrs).length) probe.attrs = attrs
    return probe
  }
  /** Parts described to Agent Ship, by number, so its answer can be noted on the right one. */
  const refs = new Map<number, WeakRef<Element>>()
  let nextRef = 0
  const describe = (el: Element, full: boolean): Record<string, unknown> => {
    const src = el.getAttribute('data-xray') ?? el.getAttribute('data-xray-found') ?? ''
    const text = ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 80)
    const r = el.getBoundingClientRect()
    return {
      src,
      ...(el.hasAttribute('data-xray') ? {} : el.getAttribute('data-xray-how') ? { how: el.getAttribute('data-xray-how') } : {}),
      tag: el.tagName.toLowerCase(),
      text,
      page: location.pathname + location.search,
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      ...(el.hasAttribute('data-xray') && !full ? {} : { selector: selectorOf(el), ...(full ? { html: htmlOf(el) } : {}) }),
      ...(src ? {} : { probe: probeOf(el), ref: remember(el) })
    }
  }
  const remember = (el: Element): number => {
    refs.set(++nextRef, new WeakRef(el))
    if (refs.size > 2000) refs.delete(refs.keys().next().value as number)
    return nextRef
  }
  const inventory = (): void => {
    const srcs = [...new Set([...document.querySelectorAll('[data-xray],[data-xray-found]')].map((e) => e.getAttribute('data-xray') ?? e.getAttribute('data-xray-found') ?? ''))].filter(Boolean)
    send({ type: 'inventory', srcs })
  }
  // In an app X-ray could not tag (nothing on the page carries data-xray), every part that says something is
  // sent at once, so Agent Ship can find where each is written and mark the whole page, not only what the
  // pointer has rested on. Each part is sent once; at most 300 at a time, the visible ones.
  let surveyed = new WeakSet<Element>()
  // Parts first seen with nothing from their framework: a server-rendered page is looked at before React or Vue
  // takes it over, and those parts are sent again once the framework can say more.
  let bare = new WeakSet<Element>()
  const framed = (p: Record<string, unknown>): boolean => Boolean(p.file || p.components)
  const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'HEAD', 'TITLE', 'BR', 'HR'])
  const speaks = new Set(['IMG', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'A', 'LABEL', 'VIDEO', 'IFRAME'])
  const survey = (): void => {
    if (!document.body || document.querySelector('[data-xray]')) return
    const items: { ref: number; probe: Record<string, unknown> }[] = []
    for (const el of document.body.querySelectorAll('*')) {
      if (items.length >= 300) break
      if (el.hasAttribute('data-xray-found')) continue
      if (surveyed.has(el)) {
        if (!bare.has(el)) continue
        const again = probeOf(el)
        if (!framed(again)) continue
        bare.delete(el)
        items.push({ ref: remember(el), probe: again })
        continue
      }
      if (el === box || el === pickBox || skipTags.has(el.tagName)) continue
      if (el instanceof SVGElement && el.tagName.toLowerCase() !== 'svg') continue
      const sayable = own(el) || el.id || speaks.has(el.tagName) || el.hasAttribute('placeholder') || el.hasAttribute('aria-label') || el.hasAttribute('title')
      if (!sayable) continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      surveyed.add(el)
      const probe = probeOf(el)
      if (!framed(probe)) bare.add(el)
      items.push({ ref: remember(el), probe })
    }
    if (items.length) send({ type: 'survey', items })
  }
  // Once the page has loaded and its framework has had a moment to take it over, and once more a little later.
  const settle = (): void => {
    const go = (): void => {
      window.setTimeout(() => on && survey(), 600)
      window.setTimeout(() => on && survey(), 2500)
    }
    if (document.readyState === 'complete') go()
    else window.addEventListener('load', go, { once: true })
  }
  const note = (el: Element | undefined, src: unknown, how: unknown): void => {
    if (!el || typeof src !== 'string' || !src) return
    el.setAttribute('data-xray-found', src)
    el.setAttribute('data-xray-how', String(how ?? ''))
  }
  // A page that changes often (a clock, a score) would re-count its elements all the time: only while X-ray is
  // on, and at most every 300 ms.
  let timer = 0
  new MutationObserver(() => {
    if (!on) return
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      survey()
      inventory()
    }, 300)
  }).observe(document.documentElement, { childList: true, subtree: true })
  // Marks are drawn only while X-ray is on: with it off, the app looks exactly as it does without Agent Ship.
  let rules = ''
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return
    const d = (e.data ?? {}) as { type?: string; on?: boolean; marks?: Record<string, string> }
    if (d.type === 'agentship:xray') {
      on = Boolean(d.on)
      marks.textContent = on ? rules : ''
      if (on) {
        settle()
        inventory()
      } else box.style.display = 'none'
      follow()
    }
    if (d.type === 'agentship:found') {
      const f = d as unknown as { ref?: number; src?: string; how?: string }
      note(refs.get(Number(f.ref))?.deref(), f.src, f.how)
    }
    if (d.type === 'agentship:foundMany') {
      const items = (d as unknown as { items?: { ref?: number; src?: string; how?: string }[] }).items
      for (const f of Array.isArray(items) ? items : []) note(refs.get(Number(f.ref))?.deref(), f.src, f.how)
      inventory()
    }
    // The code changed (a task landed): where each part is written is worked out again.
    if (d.type === 'agentship:resurvey') {
      for (const el of document.querySelectorAll('[data-xray-found]')) {
        el.removeAttribute('data-xray-found')
        el.removeAttribute('data-xray-how')
      }
      surveyed = new WeakSet<Element>()
      bare = new WeakSet<Element>()
      if (on) survey()
    }
    if (d.type === 'agentship:unpick') {
      pickedEl = null
      follow()
    }
    if (d.type === 'agentship:marks') {
      const style: Record<string, string> = {
        pick: 'outline:3px solid #2563eb !important;outline-offset:2px',
        hit: 'outline:2px solid #d97a2b !important;outline-offset:2px',
        near: 'outline:2px dashed #d97a2b !important;outline-offset:2px',
        orphan: 'outline:1px dashed #9a948a !important;outline-offset:2px'
      }
      rules = Object.entries(d.marks ?? {})
        .filter(([, kind]) => style[kind])
        // A part found in the code (not tagged) already has the blue box that follows it when picked.
        .map(([src, kind]) => `[data-xray="${CSS.escape(src)}"]${kind === 'pick' ? '' : `,[data-xray-found="${CSS.escape(src)}"]`}{${style[kind]}}`)
        .join('\n')
      marks.textContent = on ? rules : ''
    }
    if (d.type === 'agentship:inventory') inventory()
  })
  document.addEventListener(
    'mouseover',
    (e) => {
      if (!on) return
      const target = pickable(e.target)
      const el = tagged(target) ?? target
      if (!el) return
      // Inside a 3D scene the scene's own X-ray says what is under the pointer.
      if (el.tagName === 'CANVAS' && (window as unknown as Record<string, unknown>).__agentshipScenes) return
      place(box, el, 2)
      send({ type: 'hover', ...describe(el, false) })
    },
    true
  )
  document.addEventListener(
    'click',
    (e) => {
      if (!on) return
      const target = pickable(e.target)
      const el = tagged(target) ?? target
      if (!el) return
      e.preventDefault()
      e.stopPropagation()
      // A tagged part is outlined by its mark; any other part gets a box that follows it.
      pickedEl = el.hasAttribute('data-xray') ? null : el
      follow()
      send({ type: 'select', ...describe(el, true) })
    },
    true
  )
  send({ type: 'ready' })
  inventory()
}

/**
 * Marks where each 3D object is made in plain three.js code: `new THREE.Mesh(a, b)` becomes
 * `globalThis.__agentshipXray("src/clouds.ts:12", new THREE.Mesh(a, b))`, which notes the place in the
 * object's userData and gives the object back unchanged. Only constructors whose name starts with a capital,
 * only where an expression can start, and never value types made many times a frame (vectors, colours).
 */
export function tagThree(code: string, file: string): string {
  const n = code.length
  const skip = new Set(
    (
      'Map Set WeakMap WeakSet Error TypeError RangeError Promise Date URL URLSearchParams RegExp Array Object Function Proxy ' +
      'Float32Array Float64Array Uint8Array Uint16Array Uint32Array Int8Array Int16Array Int32Array Uint8ClampedArray ArrayBuffer ' +
      'DataView Image Audio Worker Blob File FileReader TextEncoder TextDecoder AbortController ResizeObserver MutationObserver ' +
      'IntersectionObserver Event CustomEvent EventTarget Request Response Headers FormData WebSocket ' +
      'Vector2 Vector3 Vector4 Color Matrix3 Matrix4 Quaternion Euler Box2 Box3 Sphere Ray Raycaster Plane Frustum Clock ' +
      'Spherical Cylindrical Triangle Line3 MathUtils'
    ).split(' ')
  )
  let out = ''
  let i = 0
  let line = 1
  // Copies a string, template or comment starting at i; true when there was one.
  const passive = (): boolean => {
    const c = code[i]
    const d = code[i + 1]
    if (c === '/' && d === '/') {
      const e = code.indexOf('\n', i)
      const j = e < 0 ? n : e
      out += code.slice(i, j)
      i = j
      return true
    }
    if (c === '/' && d === '*') {
      const e = code.indexOf('*/', i + 2)
      const j = e < 0 ? n : e + 2
      const chunk = code.slice(i, j)
      line += chunk.split('\n').length - 1
      out += chunk
      i = j
      return true
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      while (j < n && code[j] !== c && (c === '`' || code[j] !== '\n')) j += code[j] === '\\' ? 2 : 1
      const end = code[j] === c ? j + 1 : j
      const chunk = code.slice(i, end)
      line += chunk.split('\n').length - 1
      out += chunk
      i = end
      return true
    }
    return false
  }
  const expressionStarts = (): boolean => {
    // Only the end of what is written so far matters: looking at all of it made long files slow.
    const tail = out.slice(-200)
    const before = tail.trimEnd()
    if (!before || before.endsWith('=>')) return true
    // The first thing on a line, after a line that ends a statement, starts a statement of its own.
    if (/\n[ \t]*$/.test(tail) &&/[)\]}\w$'"`]$/.test(before)) return true
    if (/(?:^|[^A-Za-z0-9_$.])(?:return|yield|await|throw|case|default|else)$/.test(before)) return true
    return '=(,:?[{!&|;+-*/%'.includes(before[before.length - 1])
  }
  while (i < n) {
    if (passive()) continue
    const c = code[i]
    if (c === '\n') {
      line++
      out += c
      i++
      continue
    }
    // `new Mesh(…)`, or a builder's factory as Babylon makes meshes: `MeshBuilder.CreateBox(…)`.
    const free = i === 0 || !/[A-Za-z0-9_$.]/.test(code[i - 1])
    const ahead = free && /[A-Za-z_$]/.test(c) ? code.slice(i, i + 120) : ''
    // …or a game object as Phaser makes them: `this.add.sprite(…)`, `this.physics.add.image(…)`.
    const made = /^((?:[A-Za-z_$][\w$]*\.)*add\.(?!existing\b)[a-z][\w$]*)\s*\(/.exec(ahead)
    const m = /^new\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/.exec(ahead) ?? /^((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$]*Builder\.Create[A-Z][\w$]*)\s*\(/.exec(ahead) ?? made
    const name = m ? (m === made ? 'Made' : (m[1].split('.').pop() ?? '')) : ''
    if (m && /^[A-Z]/.test(name) && !skip.has(name) && expressionStarts()) {
      // Copy the constructor call up to its closing bracket, counting brackets outside strings.
      const startLine = line
      const head = out
      out = m[0]
      i += m[0].length
      let depth = 1
      while (i < n && depth > 0) {
        if (passive()) continue
        const ch = code[i]
        if (ch === '(') depth++
        if (ch === ')') depth--
        if (ch === '\n') line++
        out += ch
        i++
      }
      out = depth === 0 ? `${head}globalThis.__agentshipXray("${file}:${startLine}", ${out})` : head + out
      continue
    }
    out += c
    i++
  }
  return out
}

/**
 * Runs first in the previewed page, before the app. It keeps a register of where things were made (any
 * object `tagThree` wrapped: meshes, fog, materials, sprites), listens where three.js announces each scene
 * to note the camera and canvas that draw it to the screen, and catches each Pixi application as it starts.
 */
export function engineHook(): void {
  const w = window as unknown as Record<string, unknown>
  const sources = new WeakMap<object, string>()
  const views = new Map<object, { scene: unknown; camera: unknown; canvas: HTMLCanvasElement; renderer: unknown; at: number }>()
  const apps: unknown[] = []
  const effects: { obj: object; src: string }[] = []
  w.__agentshipEffects = effects
  w.__agentshipSources = sources
  w.__agentshipThree = { views }
  w.__agentshipApps = apps
  w.__agentshipXray = (src: string, o: { isObject3D?: boolean; userData?: Record<string, unknown> }): unknown => {
    if (o && typeof o === 'object') {
      if (!sources.has(o)) sources.set(o, src)
      if (o.isObject3D && o.userData && !o.userData.xray) o.userData.xray = src
      // A post-processing effect or pass (bloom, toon outlines, colour grading): no object, but it shapes the picture.
      const kind = (o as { constructor?: { name?: string } }).constructor?.name ?? ''
      if (/(Effect|Pass)$/.test(kind) && effects.length < 60 && !effects.some((e) => e.obj === o)) effects.push({ obj: o, src })
      // A Phaser game, as it is made: its scenes are where its objects live.
      if ('isBooted' in o && 'scene' in o && !apps.includes(o)) apps.push(o)
    }
    return o
  }
  const hook = (w.__THREE_DEVTOOLS__ as EventTarget | undefined) ?? new EventTarget()
  w.__THREE_DEVTOOLS__ = hook
  hook.addEventListener('observe', (e) => {
    const scene = (e as CustomEvent).detail as { isScene?: boolean; onBeforeRender?: (...a: unknown[]) => unknown } | null
    if (!scene || !scene.isScene) return
    // Both of three's renderers, WebGL and WebGPU, call the scene's onBeforeRender with their camera and
    // target before drawing it. A target of null is the screen.
    let theirs = scene.onBeforeRender
    const ours = function (this: unknown, renderer: { domElement?: HTMLCanvasElement }, s: unknown, camera: unknown, target: unknown): unknown {
      if (renderer && renderer.domElement) {
        // When it was last drawn tells a scene on screen from one drawn once, out of sight (an environment map).
        const known = views.get(scene) as { at: number } | undefined
        if (target == null || !known) views.set(scene, { scene, camera, canvas: renderer.domElement, renderer, at: performance.now() })
        else known.at = performance.now()
      }
      return theirs ? theirs.apply(this, [renderer, s, camera, target]) : undefined
    }
    Object.defineProperty(scene, 'onBeforeRender', { configurable: true, get: () => ours, set: (f) => (theirs = f) })
  })
  // Pixi calls this as each application starts (what its own devtools use).
  const before = w.__PIXI_APP_INIT__ as ((app: unknown, version: unknown) => void) | undefined
  w.__PIXI_APP_INIT__ = (app: unknown, version: unknown): void => {
    apps.push(app)
    if (before) before(app, version)
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * What X-ray asks of an engine. Each adapter below is self-contained, like everything served into the page.
 * pick: what is under a point (client pixels), or null. atmosphere: what fills a canvas where nothing is hit
 * (fog, sky, light). rect: where an object is on screen. objects: everything tagged, for marks and focus.
 */
export interface EngineAdapter {
  name: string
  pick: (x: number, y: number) => { obj: any; src: string; label: string; details: XrayDetail[] } | null
  atmosphere: (x: number, y: number) => { label: string; details: XrayDetail[] } | null
  rect: (obj: any) => { left: number; top: number; width: number; height: number } | null
  objects: () => { obj: any; src: string }[]
}

/** A line of what X-ray says about a thing: "Fog: exponential, density 0.04", and where it was made. */
export interface XrayDetail {
  label: string
  value: string
  src?: string
}

/** three.js, with either renderer. `T` is the app's own three: Raycaster, Vector2, Vector3, Box3. */
export function threeAdapter(T: Record<string, any>): EngineAdapter {
  const w = window as unknown as Record<string, any>
  type View = { scene: any; camera: any; canvas: HTMLCanvasElement; renderer?: any; at?: number }
  // Only scenes drawn in the last second: one drawn once out of sight (an environment map for reflections) is not on screen.
  const views = (): View[] => {
    const all: View[] = w.__agentshipThree ? [...(w.__agentshipThree.views as Map<object, View>).values()] : []
    const now = performance.now()
    const live = all.filter((v) => !v.at || now - v.at < 1000)
    return live.length ? live : all
  }
  const srcOf = (o: any): string | null => (o && typeof o === 'object' ? (w.__agentshipSources && w.__agentshipSources.get(o)) || (o.userData && o.userData.xray) || null : null)
  const ray = new T.Raycaster()
  // three's default reach for points and lines is a whole unit: rain would catch every ray.
  if (ray.params) ray.params = { ...ray.params, Points: { threshold: 0.03 }, Line: { threshold: 0.03 } }
  const v = new T.Vector2()
  const p = new T.Vector3()
  const box = new T.Box3()
  const hex =(c: any): string => (c && typeof c.getHexString === 'function' ? `#${c.getHexString()}` : '')
  const num = (x: any): string => (typeof x === 'number' ? String(Math.round(x * 1000) / 1000) : '')
  const shown = (val: any): string => {
    if (typeof val === 'number' || typeof val === 'boolean') return num(val) || String(val)
    if (val && typeof val.getHexString === 'function') return hex(val)
    if (val && typeof val.x === 'number' && typeof val.y === 'number') return [val.x, val.y, val.z, val.w].filter((n) => typeof n === 'number').map(num).join(', ')
    return ''
  }
  const tagged = (o: any): any => {
    for (let x = o; x; x = x.parent) if (srcOf(x)) return x
    return null
  }
  const named = (o: any): string => {
    for (let x = o; x; x = x.parent) if (x.name) return x.name
    return ''
  }
  const within = (view: View, x: number, y: number): DOMRect | null => {
    const r = view.canvas.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && view.camera ? r : null
  }
  // What an object is made of: its material and the values its shader is given (wind, time, strength).
  const details = (o: any): XrayDetail[] => {
    const out: XrayDetail[] = []
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : []
    for (const m of mats.slice(0, 2)) {
      out.push({ label: 'Material', value: `${m.type}${m.name ? ` ${m.name}` : ''}`, src: srcOf(m) ?? undefined })
      const uniforms = m.uniforms ?? (m.userData && m.userData.shader && m.userData.shader.uniforms) ?? {}
      for (const [k, u] of Object.entries(uniforms).slice(0, 8)) {
        const val = shown((u as any)?.value)
        if (val) out.push({ label: k, value: val })
      }
    }
    if (o.isInstancedMesh) out.push({ label: 'Copies', value: String(o.count) })
    if (o.isPoints && o.geometry?.attributes?.position) out.push({ label: 'Particles', value: String(o.geometry.attributes.position.count) })
    return out
  }
  // A see-through shell around other things (the glass box, a dome) is skipped when something is behind it.
  const seeThrough = (o: any): boolean => {
    const ms = Array.isArray(o.material) ? o.material : [o.material]
    return ms.length > 0 && ms.every((m: any) => m && ((m.transparent && (m.opacity ?? 1) < 0.95) || (m.transmission ?? 0) > 0 || m.depthWrite === false))
  }
  const worldBox = (o: any): any => {
    if (o.isInstancedMesh) {
      if (!o.boundingBox) o.computeBoundingBox()
      return box.copy(o.boundingBox).applyMatrix4(o.matrixWorld)
    }
    const g = o.geometry
    if (!g) return null
    if (!g.boundingBox) g.computeBoundingBox()
    return g.boundingBox ? box.copy(g.boundingBox).applyMatrix4(o.matrixWorld) : null
  }
  const own = (o: any): any => {
    const t = o ? tagged(o) : null
    return t && !t.isScene ? t : null
  }
  // What is drawn at a pixel, found by drawing just that pixel with every mesh in a colour of its own. It sees
  // what the shaders moved (rain, swaying grass, puffs placed on the GPU), which a ray through the geometry
  // cannot. Each mesh keeps one flat material for this, made once; a shader keeps its own vertex code, so the
  // mesh lands exactly where the app draws it.
  const target = T.WebGLRenderTarget ? new T.WebGLRenderTarget(1, 1) : null
  const pixel = new Uint8Array(4)
  const flats = new WeakMap<object, any>()
  const FLAT = 'uniform vec3 xrayId; void main() { gl_FragColor = vec4(xrayId, 1.0); }'
  const flatFor = (o: any): any => {
    const mat = Array.isArray(o.material) ? o.material[0] : o.material
    let f = flats.get(o)
    if (!f || f.userData.from !== mat) {
      f =
        mat && mat.isShaderMaterial && !mat.isRawShaderMaterial && T.ShaderMaterial
          ? new T.ShaderMaterial({ vertexShader: mat.vertexShader, fragmentShader: FLAT, uniforms: { ...mat.uniforms, xrayId: { value: new T.Color() } }, defines: { ...(mat.defines || {}) }, side: mat.side, glslVersion: mat.glslVersion })
          : new T.MeshBasicMaterial({ side: mat ? mat.side : 0 })
      f.userData.from = mat
      flats.set(o, f)
    }
    return f
  }
  // A shell is a see-through mesh with most of the scene inside it (a glass box, a dome). A see-through cloud
  // or rain is not one: it is picked like anything else. Worked out again every two seconds.
  let shellsAt = 0
  let shellSet = new Set<any>()
  const shellsOf = (scene: any): Set<any> => {
    const now = performance.now()
    if (now - shellsAt < 2000) return shellSet
    shellsAt = now
    const meshes: any[] = []
    scene.traverse((o: any) => o.isMesh && o.visible && own(o) && meshes.push(o))
    const centres = meshes.map((o) => {
      const b = worldBox(o)
      return b ? b.getCenter(new T.Vector3()) : null
    })
    shellSet = new Set()
    for (const o of meshes) {
      if (!seeThrough(o)) continue
      const b = worldBox(o)
      if (!b) continue
      const inside = centres.filter((c, k) => c && meshes[k] !== o && b.containsPoint(c)).length
      if (inside >= Math.max(3, (meshes.length - 1) / 2)) shellSet.add(o)
    }
    return shellSet
  }
  let lastGpu = 0
  let lastFound: any = null
  /** The object drawn at a point; null for nothing; undefined when this renderer cannot be asked. */
  const gpuPick = (view: any, x: number, y: number, r: DOMRect): any => {
    const renderer = view.renderer
    if (!target || !renderer || !renderer.isWebGLRenderer || !T.MeshBasicMaterial || !T.Color) return undefined
    // At most every 80 ms: between, the last answer stands, so hovering does not flicker.
    const now = performance.now()
    if (now - lastGpu < 80) {
      // Too soon to draw again: the last answer stands for now, and the next frame asks again.
      w.__agentshipPickStale = true
      return lastFound
    }
    lastGpu = now
    const scene = view.scene
    const camera = view.camera
    const ids: any[] = [null]
    const swapped: [any, any][] = []
    const keep = {
      target: renderer.getRenderTarget(),
      background: scene.background,
      fog: scene.fog,
      override: scene.overrideMaterial,
      autoClear: renderer.autoClear,
      view: camera.view && camera.view.enabled ? { ...camera.view } : null,
      clear: renderer.getClearColor(new T.Color()),
      alpha: renderer.getClearAlpha()
    }
    const hidden: any[] = []
    try {
      const shells: any[] = []
      const around = shellsOf(scene)
      scene.traverse((o: any) => {
        if (!o.isMesh || !o.visible) return
        // Everything not the app's own, and every shell (the glass box), is left out of the first draw, so what
        // is inside the glass is what gets picked.
        if (!own(o) || around.has(o)) {
          if (own(o)) shells.push(o)
          o.visible = false
          hidden.push(o)
          return
        }
        const id = ids.push(o) - 1
        const f = flatFor(o)
        const c = f.uniforms ? f.uniforms.xrayId.value : f.color
        c.setRGB((id & 255) / 255, ((id >> 8) & 255) / 255, ((id >> 16) & 255) / 255)
        swapped.push([o, o.material])
        o.material = f
      })
      scene.background = null
      scene.fog = null
      scene.overrideMaterial = null
      camera.setViewOffset(Math.max(1, Math.round(r.width)), Math.max(1, Math.round(r.height)), Math.round(x - r.left), Math.round(y - r.top), 1, 1)
      renderer.setRenderTarget(target)
      renderer.setClearColor(0x000000, 0)
      renderer.autoClear = true
      const draw = (): any => {
        renderer.render(scene, camera)
        renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel)
        return pixel[3] > 0 ? (ids[pixel[0] | (pixel[1] << 8) | (pixel[2] << 16)] ?? null) : null
      }
      let found = ids.length > 1 ? draw() : null
      // Nothing solid there: the glass itself, or another see-through thing, is what is pointed at.
      if (!found && shells.length) {
        for (const o of shells) {
          o.visible = true
          const id = ids.push(o) - 1
          const f = flatFor(o)
          const c = f.uniforms ? f.uniforms.xrayId.value : f.color
          c.setRGB((id & 255) / 255, ((id >> 8) & 255) / 255, ((id >> 16) & 255) / 255)
          swapped.push([o, o.material])
          o.material = f
        }
        found = draw()
      }
      return (lastFound = found)
    } catch {
      return undefined
    } finally {
      for (const o of hidden) o.visible = true
      for (const [o, m] of swapped) o.material = m
      scene.background = keep.background
      scene.fog = keep.fog
      scene.overrideMaterial = keep.override
      if (keep.view) camera.setViewOffset(keep.view.fullWidth, keep.view.fullHeight, keep.view.offsetX, keep.view.offsetY, keep.view.width, keep.view.height)
      else camera.clearViewOffset()
      renderer.setRenderTarget(keep.target)
      renderer.setClearColor(keep.clear, keep.alpha)
      renderer.autoClear = keep.autoClear
    }
  }
  /** Without pixel picking: what the ray hits first, looking through see-through shells, then the smallest box it passes through. */
  const rayPick = (view: any): { hit: any; obj: any } | null => {
    const hits = ray.intersectObject(view.scene, true)
    for (let i = 0; i < hits.length; i++) {
      const obj = own(hits[i].object)
      if (!obj) continue
      if (seeThrough(hits[i].object)) {
        const b = worldBox(hits[i].object)
        if (b && hits.slice(i + 1).some((l: any) => b.containsPoint(l.point))) continue
      }
      return { hit: hits[i].object, obj }
    }
    let best: { hit: any; obj: any } | null = null
    let smallest = Infinity
    view.scene.traverse((o: any) => {
      if (!o.isMesh || !o.visible || !own(o)) return
      const b = worldBox(o)
      if (!b || !ray.ray.intersectsBox(b)) return
      const s = b.getSize(p)
      const volume = s.x * s.y * s.z
      if (volume < smallest) {
        smallest = volume
        best = { hit: o, obj: own(o) }
      }
    })
    return best
  }
  return {
    name: 'three',
    pick(x, y) {
      for (const view of views()) {
        const r = within(view, x, y)
        if (!r) continue
        // What the app drew at that pixel, when its renderer can be asked; otherwise along a ray.
        const drawn = gpuPick(view, x, y, r)
        let found: { hit: any; obj: any } | null = null
        if (drawn) found = { hit: drawn, obj: own(drawn) }
        else if (drawn === undefined) {
          v.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1)
          ray.setFromCamera(v, view.camera)
          found = rayPick(view)
        }
        if (found && found.obj) return { obj: found.obj, src: srcOf(found.obj) as string, label: named(found.hit) || found.obj.type, details: details(found.hit) }
      }
      return null
    },
    atmosphere(x, y) {
      const view = views().find((vw) => within(vw, x, y))
      if (!view) return null
      const s = view.scene
      const out: XrayDetail[] = []
      if (s.fog) out.push({ label: 'Fog', value: s.fog.isFogExp2 ? `exponential, density ${num(s.fog.density)}, ${hex(s.fog.color)}` : `from ${num(s.fog.near)} to ${num(s.fog.far)}, ${hex(s.fog.color)}`, src: srcOf(s.fog) ?? undefined })
      if (s.background) out.push({ label: 'Sky', value: s.background.isColor ? hex(s.background) : s.background.isTexture ? `texture ${s.background.name || ''}`.trim() : 'set', src: srcOf(s.background) ?? undefined })
      if (s.environment) out.push({ label: 'Light from the sky', value: `texture ${s.environment.name || ''}`.trim(), src: srcOf(s.environment) ?? undefined })
      s.traverse((o: any) => {
        if (o.isLight && out.length < 10) out.push({ label: o.name || o.type.replace(/Light$/, ' light'), value: `${hex(o.color)}, intensity ${num(o.intensity)}`, src: srcOf(o) ?? undefined })
      })
      // Effects drawn over the whole picture after the scene (bloom, outlines, grading).
      for (const e of (w.__agentshipEffects || []).slice(0, 8)) {
        const name = String(e.obj.name || e.obj.constructor?.name || 'Effect').replace(/(Effect|Pass)$/, '') || 'Effect'
        out.push({ label: `Effect: ${name}`, value: e.obj.enabled === false ? 'off' : 'on', src: e.src })
      }
      return { label: 'Sky and atmosphere', details: out }
    },
    rect(obj) {
      let root = obj
      while (root.parent) root = root.parent
      const view = views().find((vw) => vw.scene === root)
      if (!view) return null
      box.setFromObject(obj)
      if (box.isEmpty()) return null
      const r = view.canvas.getBoundingClientRect()
      let x0 = Infinity
      let y0 = Infinity
      let x1 = -Infinity
      let y1 = -Infinity
      for (let k = 0; k < 8; k++) {
        p.set(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).project(view.camera)
        if (p.z > 1) continue
        const sx = r.left + ((p.x + 1) / 2) * r.width
        const sy = r.top + ((1 - p.y) / 2) * r.height
        x0 = Math.min(x0, sx)
        y0 = Math.min(y0, sy)
        x1 = Math.max(x1, sx)
        y1 = Math.max(y1, sy)
      }
      if (!Number.isFinite(x0)) return null
      x0 = Math.max(x0, r.left)
      y0 = Math.max(y0, r.top)
      x1 = Math.min(x1, r.right)
      y1 = Math.min(y1, r.bottom)
      return x1 > x0 && y1 > y0 ? { left: x0, top: y0, width: x1 - x0, height: y1 - y0 } : null
    },
    objects() {
      const all: { obj: any; src: string }[] = []
      for (const view of views()) {
        view.scene.traverse((o: any) => {
          const src = srcOf(o)
          if (src) all.push({ obj: o, src })
        })
        if (view.scene.fog && srcOf(view.scene.fog)) all.push({ obj: view.scene.fog, src: srcOf(view.scene.fog) as string })
      }
      return all
    }
  }
}

/** Babylon.js. `B` is the app's own Babylon: EngineStore, Vector3, Matrix. */
export function babylonAdapter(B: Record<string, any>): EngineAdapter {
  const w = window as unknown as Record<string, any>
  const srcOf = (o: any): string | null => (o && typeof o === 'object' ? (w.__agentshipSources && w.__agentshipSources.get(o)) || (o.metadata && o.metadata.xray) || null : null)
  const scenes = (): any[] => ((B.EngineStore && B.EngineStore.Instances) || []).flatMap((e: any) => e.scenes || [])
  const canvasOf = (scene: any): HTMLCanvasElement | null => scene.getEngine().getRenderingCanvas()
  const at = (x: number, y: number): { scene: any; r: DOMRect } | null => {
    for (const scene of scenes()) {
      const c = canvasOf(scene)
      if (!c || !scene.activeCamera) continue
      const r = c.getBoundingClientRect()
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { scene, r }
    }
    return null
  }
  const tagged = (o: any): any => {
    for (let x = o; x; x = x.parent) if (srcOf(x)) return x
    return null
  }
  const hex = (c: any): string => (c && typeof c.toHexString === 'function' ? c.toHexString() : '')
  return {
    name: 'babylon',
    pick(x, y) {
      const hit = at(x, y)
      if (!hit) return null
      const info = hit.scene.pick(x - hit.r.left, y - hit.r.top)
      const obj = info && info.hit ? tagged(info.pickedMesh) : null
      if (!obj) return null
      const m = info.pickedMesh.material
      return { obj, src: srcOf(obj) as string, label: info.pickedMesh.name || obj.getClassName(), details: m ? [{ label: 'Material', value: `${m.getClassName()} ${m.name || ''}`.trim(), src: srcOf(m) ?? undefined }] : [] }
    },
    atmosphere(x, y) {
      const hit = at(x, y)
      if (!hit) return null
      const s = hit.scene
      const out: XrayDetail[] = []
      if (s.fogMode) out.push({ label: 'Fog', value: `${['', 'exponential', 'exponential squared', 'linear'][s.fogMode] ?? 'on'}, density ${s.fogDensity}, ${hex(s.fogColor)}` })
      out.push({ label: 'Sky', value: hex(s.clearColor) })
      for (const l of (s.lights || []).slice(0, 8)) out.push({ label: l.name || l.getClassName(), value: `intensity ${l.intensity}`, src: srcOf(l) ?? undefined })
      return { label: 'Sky and atmosphere', details: out }
    },
    rect(obj) {
      const scene = obj.getScene && obj.getScene()
      const c = scene && canvasOf(scene)
      if (!c || !obj.getBoundingInfo || !scene.activeCamera) return null
      const r = c.getBoundingClientRect()
      const engine = scene.getEngine()
      const vp = scene.activeCamera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight())
      const sx = r.width / engine.getRenderWidth()
      const sy = r.height / engine.getRenderHeight()
      let x0 = Infinity
      let y0 = Infinity
      let x1 = -Infinity
      let y1 = -Infinity
      for (const corner of obj.getBoundingInfo().boundingBox.vectorsWorld) {
        const q = B.Vector3.Project(corner, B.Matrix.Identity(), scene.getTransformMatrix(), vp)
        x0 = Math.min(x0, r.left + q.x * sx)
        y0 = Math.min(y0, r.top + q.y * sy)
        x1 = Math.max(x1, r.left + q.x * sx)
        y1 = Math.max(y1, r.top + q.y * sy)
      }
      return Number.isFinite(x0) && x1 > x0 && y1 > y0 ? { left: x0, top: y0, width: x1 - x0, height: y1 - y0 } : null
    },
    objects() {
      const all: { obj: any; src: string }[] = []
      for (const s of scenes()) for (const o of [...(s.meshes || []), ...(s.transformNodes || []), ...(s.lights || [])]) {
        const src = srcOf(o)
        if (src) all.push({ obj: o, src })
      }
      return all
    }
  }
}

/** Pixi.js, 2D: what the app shows is a tree of display objects, each with its bounds on the stage. */
export function pixiAdapter(): EngineAdapter {
  const w = window as unknown as Record<string, any>
  const srcOf = (o: any): string | null => (o && typeof o === 'object' ? (w.__agentshipSources && w.__agentshipSources.get(o)) || null : null)
  const apps = (): any[] => [...(w.__agentshipApps || []), ...(w.__PIXI_APP__ ? [w.__PIXI_APP__] : [])].filter((a) => a && a.stage && a.canvas)
  const at = (x: number, y: number): { app: any; r: DOMRect; sx: number; sy: number } | null => {
    for (const app of apps()) {
      const r = app.canvas.getBoundingClientRect()
      const screen = app.renderer.screen
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { app, r, sx: screen.width / r.width, sy: screen.height / r.height }
    }
    return null
  }
  // The topmost tagged object under the point: children are drawn after their parent, last on top.
  const under = (o: any, x: number, y: number): any => {
    if (!o.visible || o.renderable === false) return null
    for (let k = (o.children || []).length - 1; k >= 0; k--) {
      const hit = under(o.children[k], x, y)
      if (hit) return hit
    }
    const b = o.getBounds ? o.getBounds() : null
    return srcOf(o) && b && x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height ? o : null
  }
  return {
    name: 'pixi',
    pick(x, y) {
      const hit = at(x, y)
      if (!hit) return null
      const obj = under(hit.app.stage, (x - hit.r.left) * hit.sx, (y - hit.r.top) * hit.sy)
      return obj ? { obj, src: srcOf(obj) as string, label: obj.label || obj.name || obj.constructor?.name || 'object', details: [] } : null
    },
    atmosphere() {
      return null
    },
    rect(obj) {
      const app = apps().find((a) => {
        let x = obj
        while (x.parent) x = x.parent
        return x === a.stage
      })
      if (!app) return null
      const r = app.canvas.getBoundingClientRect()
      const b = obj.getBounds()
      const sx = r.width / app.renderer.screen.width
      const sy = r.height / app.renderer.screen.height
      return { left: r.left + b.x * sx, top: r.top + b.y * sy, width: b.width * sx, height: b.height * sy }
    },
    objects() {
      const all: { obj: any; src: string }[] = []
      const walk = (o: any): void => {
        const src = srcOf(o)
        if (src) all.push({ obj: o, src })
        for (const c of o.children || []) walk(c)
      }
      for (const app of apps()) walk(app.stage)
      return all
    }
  }
}

/** Phaser 3, 2D: each active scene's display list, in the scene camera's view. */
export function phaserAdapter(): EngineAdapter {
  const w = window as unknown as Record<string, any>
  const srcOf = (o: any): string | null => (o && typeof o === 'object' ? (w.__agentshipSources && w.__agentshipSources.get(o)) || null : null)
  const games = (): any[] => (w.__agentshipApps || []).filter((g: any) => g && g.isBooted && g.canvas && g.scene && typeof g.scene.getScenes === 'function')
  type View = { game: any; scene: any; cam: any; r: DOMRect; sx: number; sy: number }
  const views = (): View[] =>
    games().flatMap((game) => {
      const r = game.canvas.getBoundingClientRect()
      return game.scene.getScenes(true).map((scene: any) => ({ game, scene, cam: scene.cameras.main, r, sx: game.scale.width / r.width, sy: game.scale.height / r.height }))
    })
  // Every object a scene shows, containers opened, in drawing order: the last drawn is on top.
  const flat = (scene: any): any[] => {
    const out: any[] = []
    const walk = (list: any[]): void => {
      for (const o of [...list].sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0))) {
        out.push(o)
        if (o.list && Array.isArray(o.list)) walk(o.list)
      }
    }
    walk(scene.children.list)
    return out
  }
  const world = (v: View, x: number, y: number): { x: number; y: number } => v.cam.getWorldPoint((x - v.r.left) * v.sx, (y - v.r.top) * v.sy)
  const label = (o: any): string => o.name || (o.texture && o.texture.key !== '__DEFAULT' ? o.texture.key : '') || o.type || 'object'
  return {
    name: 'phaser',
    pick(x, y) {
      for (const v of [...views()].reverse()) {
        if (x < v.r.left || x > v.r.right || y < v.r.top || y > v.r.bottom) continue
        const p = world(v, x, y)
        const hit = flat(v.scene)
          .reverse()
          .find((o) => o.visible !== false && srcOf(o) && o.getBounds && o.getBounds().contains(p.x, p.y))
        if (hit) return { obj: hit, src: srcOf(hit) as string, label: label(hit), details: hit.texture && hit.texture.key !== '__DEFAULT' ? [{ label: 'Picture', value: String(hit.texture.key) }] : [] }
      }
      return null
    },
    atmosphere() {
      return null
    },
    rect(obj) {
      const v = views().find((x) => x.scene === obj.scene)
      if (!v || !obj.getBounds) return null
      const b = obj.getBounds()
      const toX = (wx: number): number => v.r.left + ((wx - v.cam.worldView.x) * v.cam.zoom + v.cam.x) / v.sx
      const toY = (wy: number): number => v.r.top + ((wy - v.cam.worldView.y) * v.cam.zoom + v.cam.y) / v.sy
      return { left: toX(b.x), top: toY(b.y), width: toX(b.x + b.width) - toX(b.x), height: toY(b.y + b.height) - toY(b.y) }
    },
    objects() {
      return views().flatMap((v) => flat(v.scene).flatMap((o) => (srcOf(o) ? [{ obj: o, src: srcOf(o) as string }] : [])))
    }
  }
}

/**
 * PlayCanvas: entities with something drawn, hit by a ray from the camera through their bounding box (it has
 * no picking of its own without a physics engine). `P` is the app's own PlayCanvas: AppBase, Ray, Vec3.
 */
export function playcanvasAdapter(P: Record<string, any>): EngineAdapter {
  const w = window as unknown as Record<string, any>
  const srcOf = (o: any): string | null => (o && typeof o === 'object' ? (w.__agentshipSources && w.__agentshipSources.get(o)) || null : null)
  const app = (): any => (P.AppBase && typeof P.AppBase.getApplication === 'function' ? P.AppBase.getApplication() : null)
  const camera = (a: any): any => a.root.findComponents('camera').find((c: any) => c.enabled && c.entity.enabled) ?? null
  const tagged = (e: any): any => {
    for (let x = e; x; x = x.parent) if (srcOf(x)) return x
    return null
  }
  const boxes = (a: any): { entity: any; aabb: any }[] =>
    a.root.findComponents('render').flatMap((r: any) => (r.enabled && r.entity.enabled ? (r.meshInstances || []).map((mi: any) => ({ entity: r.entity, aabb: mi.aabb })) : []))
  const within = (a: any, x: number, y: number): DOMRect | null => {
    const r = a.graphicsDevice.canvas.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? r : null
  }
  const hex = (c: any): string => (c && typeof c.toString === 'function' ? c.toString() : '')
  return {
    name: 'playcanvas',
    pick(x, y) {
      const a = app()
      const cam = a && camera(a)
      const r = a && within(a, x, y)
      if (!cam || !r) return null
      const from = cam.screenToWorld(x - r.left, y - r.top, cam.nearClip)
      const to = cam.screenToWorld(x - r.left, y - r.top, cam.farClip)
      const ray = new P.Ray(from, to.clone().sub(from).normalize())
      const at = new P.Vec3()
      let best: any = null
      let near = Infinity
      for (const { entity, aabb } of boxes(a)) {
        if (!aabb.intersectsRay(ray, at)) continue
        const d = at.distance(from)
        const owner = tagged(entity)
        if (owner && d < near) {
          near = d
          best = { owner, entity }
        }
      }
      if (!best) return null
      const mat = best.entity.render && best.entity.render.meshInstances && best.entity.render.meshInstances[0] && best.entity.render.meshInstances[0].material
      return { obj: best.owner, src: srcOf(best.owner) as string, label: best.entity.name || best.owner.name || 'entity', details: mat ? [{ label: 'Material', value: mat.name || 'material', src: srcOf(mat) ?? undefined }] : [] }
    },
    atmosphere(x, y) {
      const a = app()
      if (!a || !within(a, x, y)) return null
      const s = a.scene
      const out: XrayDetail[] = []
      const fog = s.fog && typeof s.fog === 'object' ? s.fog : { type: s.fog, density: s.fogDensity, color: s.fogColor }
      if (fog.type && fog.type !== 'none') out.push({ label: 'Fog', value: `${fog.type}, density ${fog.density}, ${hex(fog.color)}` })
      if (s.skybox) out.push({ label: 'Sky', value: `texture ${s.skybox.name || ''}`.trim() })
      for (const l of a.root.findComponents('light').slice(0, 8)) out.push({ label: l.entity.name || `${l.type} light`, value: `${hex(l.color)}, intensity ${l.intensity}`, src: srcOf(tagged(l.entity)) ?? undefined })
      return { label: 'Sky and atmosphere', details: out }
    },
    rect(obj) {
      const a = app()
      const cam = a && camera(a)
      if (!cam) return null
      const r = a.graphicsDevice.canvas.getBoundingClientRect()
      const parts = boxes(a).filter((b) => {
        for (let x = b.entity; x; x = x.parent) if (x === obj) return true
        return false
      })
      if (!parts.length) return null
      let x0 = Infinity
      let y0 = Infinity
      let x1 = -Infinity
      let y1 = -Infinity
      const v = new P.Vec3()
      const s = new P.Vec3()
      for (const { aabb } of parts) {
        const mn = aabb.getMin()
        const mx = aabb.getMax()
        for (let k = 0; k < 8; k++) {
          v.set(k & 1 ? mx.x : mn.x, k & 2 ? mx.y : mn.y, k & 4 ? mx.z : mn.z)
          cam.worldToScreen(v, s)
          if (s.z < 0) continue
          x0 = Math.min(x0, r.left + s.x)
          y0 = Math.min(y0, r.top + s.y)
          x1 = Math.max(x1, r.left + s.x)
          y1 = Math.max(y1, r.top + s.y)
        }
      }
      return Number.isFinite(x0) && x1 > x0 && y1 > y0 ? { left: x0, top: y0, width: x1 - x0, height: y1 - y0 } : null
    },
    objects() {
      const a = app()
      if (!a) return []
      const all: { obj: any; src: string }[] = []
      const walk = (e: any): void => {
        const src = srcOf(e)
        if (src) all.push({ obj: e, src })
        for (const c of e.children || []) walk(c)
      }
      walk(a.root)
      return all
    }
  }
}

/**
 * Runs inside the previewed app, for whichever engines it uses: with X-ray on, what is under the pointer is
 * outlined and reported (an object, or the sky and atmosphere where nothing is hit), a press picks it, the
 * parent's marks are drawn every frame, and a focus on a file outlines everything that file made.
 */
export function xrayEngines(adapters: EngineAdapter[]): void {
  if (window.parent === window || !adapters.length) return
  // The page's own X-ray leaves pointing inside a scene to this.
  ;(window as unknown as Record<string, unknown>).__agentshipScenes = true
  type Rect = { left: number; top: number; width: number; height: number }
  const send = (data: Record<string, unknown>): void => window.parent.postMessage({ source: 'agentship-xray', ...data }, '*')
  let on = false
  let marks: Record<string, string> = {}
  let focus = ''
  const box = (): HTMLDivElement => document.createElement('div')
  const hover = box()
  hover.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border-radius:4px;display:none;border:2px solid #d97a2b;background:rgba(217,122,43,.08)'
  const layer = box()
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483645;display:none'
  document.documentElement.append(hover, layer)
  const place = (el: HTMLElement, rc: Rect | null): void => {
    el.style.display = rc ? 'block' : 'none'
    if (rc) Object.assign(el.style, { left: `${rc.left - 2}px`, top: `${rc.top - 2}px`, width: `${rc.width + 4}px`, height: `${rc.height + 4}px` })
  }
  const find = (x: number, y: number): { a: EngineAdapter; hit: NonNullable<ReturnType<EngineAdapter['pick']>> } | { a: EngineAdapter; air: NonNullable<ReturnType<EngineAdapter['atmosphere']>> } | null => {
    for (const a of adapters) {
      try {
        const hit = a.pick(x, y)
        if (hit) return { a, hit }
      } catch {
        // An engine in a state X-ray does not expect is skipped, never broken.
      }
    }
    for (const a of adapters) {
      try {
        const air = a.atmosphere(x, y)
        if (air) return { a, air }
      } catch {
        // As above.
      }
    }
    return null
  }
  let current = ''
  let shown: { a: EngineAdapter; obj: any } | null = null
  const report = (type: string, found: NonNullable<ReturnType<typeof find>>): void => {
    if ('hit' in found) send({ type, kind: 'object', src: found.hit.src, tag: found.a.name, text: found.hit.label, details: found.hit.details })
    else send({ type, kind: 'atmosphere', src: found.air.details.find((d) => d.src)?.src ?? '', tag: found.a.name, text: found.air.label, details: found.air.details })
  }
  // Finding what is under the pointer tests the scene, so it happens at most once a frame, for the last
  // place the pointer was, and only when it moved.
  let pointer: { x: number; y: number } | null = null
  let looked: { x: number; y: number } | null = null
  window.addEventListener(
    'pointermove',
    (e) => {
      if (on) pointer = { x: e.clientX, y: e.clientY }
    },
    { capture: true, passive: true }
  )
  const look = (): void => {
    // An engine that answered from its last look (it limits how often it draws to find out) is asked again.
    const stale = (window as unknown as Record<string, unknown>).__agentshipPickStale === true
    ;(window as unknown as Record<string, unknown>).__agentshipPickStale = false
    if (!pointer || (!stale && looked && Math.abs(pointer.x - looked.x) < 2 && Math.abs(pointer.y - looked.y) < 2)) return
    looked = pointer
    const found = find(pointer.x, pointer.y)
    if (!found) {
      shown = null
      hover.style.display = 'none'
      current = ''
      return
    }
    const key = 'hit' in found ? found.hit.src + found.hit.label : 'air'
    if (key !== current) {
      current = key
      report('hover', found)
    }
    shown = 'hit' in found ? { a: found.a, obj: found.hit.obj } : null
    if (!shown) hover.style.display = 'none'
  }
  // While X-ray is on, a press inside a scene picks what is there instead of reaching the app.
  const stop = (e: Event): void => {
    if (!on) return
    const pe = e as PointerEvent
    const found = find(pe.clientX, pe.clientY)
    if (!found) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.type === 'pointerdown') report('select', found)
  }
  for (const t of ['pointerdown', 'mousedown', 'click']) window.addEventListener(t, stop, true)
  // What the scenes hold, as places in the code: gathered every second and a half while X-ray is on, never
  // every frame, since a big scene has thousands of objects.
  let objects: { obj: any; src: string; a: EngineAdapter }[] = []
  let said = ''
  const gather = (): void => {
    objects = adapters.flatMap((a) => {
      try {
        return a.objects().map((o) => ({ ...o, a }))
      } catch {
        return []
      }
    })
    const srcs = [...new Set(objects.map((o) => o.src))].sort()
    if (srcs.join() !== said) {
      said = srcs.join()
      send({ type: 'inventory', srcs })
    }
  }
  setInterval(() => on && gather(), 1500)
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return
    const d = (e.data ?? {}) as { type?: string; on?: boolean; marks?: Record<string, string>; file?: string }
    if (d.type === 'agentship:xray') {
      on = Boolean(d.on)
      layer.style.display = on ? 'block' : 'none'
      if (on) gather()
      else {
        hover.style.display = 'none'
        pointer = looked = null
        shown = null
        current = ''
      }
    }
    if (d.type === 'agentship:marks') marks = d.marks ?? {}
    if (d.type === 'agentship:focus') focus = d.file ?? ''
    // Asked to say again what is there, even if nothing changed: the parent forgot what it knew.
    if (d.type === 'agentship:inventory') {
      said = ''
      if (on) gather()
    }
  })
  const styles: Record<string, string> = { pick: 'border:3px solid #2563eb', focus: 'border:2px solid #3b82f6', hit: 'border:2px solid #d97a2b', near: 'border:2px dashed #d97a2b', orphan: 'border:1px dashed #9a948a' }
  const kindOf = (src: string): string => (focus && src.startsWith(`${focus}:`) ? 'focus' : marks[src])
  const rectOf = (a: EngineAdapter, obj: any): Rect | null => {
    try {
      return a.rect(obj)
    } catch {
      return null
    }
  }
  let tick = 0
  const frame = (): void => {
    requestAnimationFrame(frame)
    if (!on) return
    look()
    if (shown) place(hover, rectOf(shown.a, shown.obj))
    // Outlines follow moving objects, but every other frame is plenty, and at most 40 of them.
    if (tick++ % 2) return
    const marked = Object.keys(marks).length || focus ? objects.filter((o) => styles[kindOf(o.src)]).slice(0, 40) : []
    while (layer.children.length < marked.length) layer.appendChild(box())
    Array.from(layer.children).forEach((el, k) => {
      const o = marked[k]
      const css = `position:fixed;pointer-events:none;border-radius:4px;display:none;${o ? styles[kindOf(o.src)] : ''}`
      if ((el as HTMLElement).style.cssText !== css) (el as HTMLElement).style.cssText = css
      place(el as HTMLElement, o ? rectOf(o.a, o.obj) : null)
    })
  }
  requestAnimationFrame(frame)
}

/**
 * Runs inside the previewed app, whatever it is made with: while X-ray is on it samples which of the app's
 * own functions run, the way a profiler does, and reports those that take a real share of the time. Wind,
 * rain and a day cycle are code that runs every frame, not objects, and this is how they become visible.
 * Lines are mapped back to the source through the module's own source map.
 */
export function xraySystems(): void {
  if (window.parent === window) return
  const send = (data: Record<string, unknown>): void => window.parent.postMessage({ source: 'agentship-xray', ...data }, '*')
  const Profiler = (window as unknown as Record<string, any>).Profiler
  let on = false
  let busy = false
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  // For each served module, the source line of each served line, from its inline source map.
  const maps = new Map<string, Promise<number[]>>()
  const lineMap = (url: string): Promise<number[]> => {
    if (!maps.has(url)) {
      maps.set(
        url,
        fetch(url)
          .then((r) => r.text())
          .then((text) => {
            const m = /sourceMappingURL=data:application\/json;(?:charset=[^;]+;)?base64,([A-Za-z0-9+/=]+)/.exec(text)
            if (!m) return []
            const map = JSON.parse(atob(m[1])) as { mappings: string }
            const out: number[] = []
            let src = 0
            map.mappings.split(';').forEach((group, gen) => {
              let first = true
              for (const seg of group.split(',')) {
                if (!seg) continue
                const vals: number[] = []
                let shift = 0
                let acc = 0
                for (const ch of seg) {
                  const d = B64.indexOf(ch)
                  acc += (d & 31) << shift
                  if (d & 32) shift += 5
                  else {
                    vals.push(acc & 1 ? -(acc >> 1) : acc >> 1)
                    acc = 0
                    shift = 0
                  }
                }
                if (vals.length >= 4) {
                  src += vals[2]
                  if (first) out[gen] = src
                  first = false
                }
              }
            })
            return out
          })
          .catch(() => [])
      )
    }
    return maps.get(url)!
  }
  const own = (url: string): boolean => {
    try {
      const u = new URL(url)
      return u.origin === location.origin && !/\/node_modules\/|^\/@|\/@vite|\/@id|agentship/.test(u.pathname)
    } catch {
      return false
    }
  }
  const sample = async (): Promise<void> => {
    if (busy || !on) return
    busy = true
    try {
      const profiler = new Profiler({ sampleInterval: 10, maxBufferSize: 10000 })
      await new Promise((r) => setTimeout(r, 1500))
      const trace = await profiler.stop()
      const counts = new Map<number, number>()
      let total = 0
      for (const s of trace.samples) {
        total++
        // The innermost of the app's own functions on the stack gets the sample: what it called is its cost.
        for (let id = s.stackId; id !== undefined && id !== null; id = trace.stacks[id].parentId) {
          const frame = trace.frames[trace.stacks[id].frameId]
          // Bundlers (webpack, Next.js) put library code in the app's own files and name its functions after the
          // library's module: those are not the app's code either.
          if (frame.resourceId !== undefined && own(trace.resources[frame.resourceId]) && !/node_modules|webpack\/runtime|^__webpack/.test(frame.name ?? '')) {
            counts.set(trace.stacks[id].frameId, (counts.get(trace.stacks[id].frameId) ?? 0) + 1)
            break
          }
        }
      }
      const systems: { name: string; src: string; share: number }[] = []
      for (const [frameId, n] of counts) {
        const share = n / Math.max(1, total)
        if (share < 0.005 || n < 2) continue
        const f = trace.frames[frameId]
        const url = trace.resources[f.resourceId]
        const lines = await lineMap(url)
        const line = (lines[(f.line ?? 1) - 1] ?? (f.line ?? 1) - 1) + 1
        const file = new URL(url).pathname.replace(/^\//, '')
        // A nameless function (the frame loop, an arrow) is named by where it is.
        // A bundler names a module's code after its path ("(app-pages-browser)/./app/page.js"): the path is the name.
        const name = (f.name ?? '').replace(/^\([\w-]+\)\/\.\//, '')
        systems.push({ name: name || `${file.split('/').pop()}:${line}`, src: `${file}:${line}`, share: Math.round(share * 1000) / 1000 })
      }
      systems.sort((a, b) => b.share - a.share)
      send({ type: 'systems', systems: systems.slice(0, 8) })
    } catch {
      send({ type: 'systems', systems: [], unsupported: true })
    } finally {
      busy = false
    }
  }
  if (!Profiler) return
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return
    const d = (e.data ?? {}) as { type?: string; on?: boolean }
    if (d.type === 'agentship:xray') {
      on = Boolean(d.on)
      if (on) void sample()
    }
  })
  setInterval(() => void sample(), 8000)
}
/* eslint-enable @typescript-eslint/no-explicit-any */
