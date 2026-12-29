// The film kit: what a demo video needs to move well. Everything here is a function of time: ask for second 4.2 and
// you get exactly what second 4.2 looks like, whatever was drawn before. No timers, no CSS transitions, no randomness.
//
//   Film.play([{ id: 'open', length: 3, draw: (t, k) => { ... } }, ...])
//
// Each scene is a <section class="scene" id="open">. `t` is seconds since the scene began, `k` how far through it is
// (0 to 1). Film.play sets window.DURATION and window.render.
;(() => {
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
  const mix = (a, b, k) => a + (b - a) * k
  const el = (x) => {
    const e = typeof x === 'string' ? document.querySelector(x) : x
    if (!e) throw new Error(`nothing on the page matches ${x}`)
    return e
  }

  /** Easings. `out` for things arriving, `in` for things leaving, `inOut` for a camera, `spring` for something touched. */
  const ease = {
    linear: (k) => k,
    in: (k) => k * k * k,
    out: (k) => 1 - Math.pow(1 - k, 4),
    inOut: (k) => (k < 0.5 ? 8 * k ** 4 : 1 - Math.pow(-2 * k + 2, 4) / 2),
    spring: (k) => (k <= 0 ? 0 : k >= 1 ? 1 : 1 - Math.exp(-6.5 * k) * Math.cos(9 * k))
  }
  /** How far a move that starts at `from` and takes `length` seconds has come, eased: 0 before it, 1 after it. */
  const over = (t, from, length, how = 'out') => (typeof how === 'function' ? how : ease[how])(clamp((t - from) / length))

  /** Values between keyframes: keys(t, [[0, { x: 0 }], [1.2, { x: 400 }]]). Each move is eased on its own. */
  function keys(t, frames, how = 'inOut') {
    if (t <= frames[0][0]) return { ...frames[0][1] }
    for (let i = 1; i < frames.length; i++) {
      const [b, to] = frames[i]
      const [a, from] = frames[i - 1]
      if (t >= b) continue
      const k = over(t, a, b - a, how)
      return Object.fromEntries(Object.keys(to).map((p) => [p, typeof to[p] === 'number' ? mix(from[p] ?? to[p], to[p], k) : to[p]]))
    }
    return { ...frames[frames.length - 1][1] }
  }

  /** Places something: x and y in pixels from where it stands, scale, turn in degrees, opacity, blur in pixels. */
  function put(target, { x = 0, y = 0, scale = 1, turn = 0, opacity = 1, blur = 0 } = {}) {
    const e = el(target)
    e.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${turn}deg) scale(${scale})`
    e.style.opacity = String(clamp(opacity))
    e.style.filter = blur > 0.05 ? `blur(${blur}px)` : ''
    return e
  }

  /** Arrives from a little way off, and settles. `from` is where it comes from, in pixels. */
  function enter(target, t, at = 0, { length = 0.7, x = 0, y = 48, scale = 1, blur = 0, how = 'out' } = {}) {
    const k = over(t, at, length, how)
    return put(target, { x: mix(x, 0, k), y: mix(y, 0, k), scale: mix(scale, 1, k), opacity: clamp((t - at) / (length * 0.45)), blur: mix(blur, 0, k) })
  }

  /** Several things one after another, `gap` seconds apart. */
  function cascade(selector, t, at = 0, { gap = 0.07, ...how } = {}) {
    document.querySelectorAll(selector).forEach((e, i) => enter(e, t, at + i * gap, how))
  }

  /** A line of text, word by word: each rises from behind its own edge. Call it every frame; it splits the text once. */
  function words(target, t, at = 0, { gap = 0.06, length = 0.7 } = {}) {
    const e = el(target)
    if (!e.dataset.split) {
      e.dataset.split = '1'
      e.innerHTML = e.textContent
        .trim()
        .split(/\s+/)
        .map((w) => `<span style="display:inline-block;overflow:hidden;vertical-align:top;padding:0 .04em .14em;margin:0 -.04em -.14em"><span style="display:inline-block">${w.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span></span>`)
        .join(' ')
    }
    ;[...e.children].forEach((w, i) => (w.firstChild.style.transform = `translateY(${mix(115, 0, over(t, at + i * gap, length))}%)`))
  }

  /** Types text into something, `speed` letters a second, a little unevenly, as a person does. Returns whether it is done. */
  function type(target, text, t, at = 0, speed = 22) {
    let when = at
    let n = 0
    for (; n < text.length; n++) {
      when += (1 / speed) * (0.7 + 0.6 * noise(n)) + (/[.,!?]/.test(text[n - 1] ?? '') ? 0.12 : 0)
      if (when > t) break
    }
    el(target).textContent = text.slice(0, n)
    return n === text.length
  }

  /** The same number between 0 and 1 for the same `n`, always. */
  const noise = (n) => {
    const v = Math.sin(n * 127.1 + 311.7) * 43758.5453
    return v - Math.floor(v)
  }

  /** Draws an SVG path's line as `k` goes from 0 to 1. */
  function trace(target, k) {
    const p = el(target)
    const l = p.getTotalLength()
    p.style.strokeDasharray = String(l)
    p.style.strokeDashoffset = String(l * (1 - clamp(k)))
  }

  /** The camera: moves over `stage` so the point (x, y) of it is in the middle of the frame, `zoom` times as large. */
  function camera(stage, t, frames, how = 'inOut') {
    const { x = 960, y = 540, zoom = 1 } = keys(t, frames, how)
    const e = el(stage)
    e.style.transformOrigin = '0 0'
    e.style.transform = `translate(${960 - x * zoom}px, ${540 - y * zoom}px) scale(${zoom})`
  }

  /**
   * A pointer that uses the app: cursor(t, [{ at: 0.4, x: 900, y: 700 }, { at: 1.2, on: '#save', click: true }]).
   * It eases between stops and presses where `click` is set. `on` aims at an element, wherever the camera has it.
   */
  function cursor(t, stops) {
    let c = document.getElementById('film-cursor')
    if (!c) {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div id="film-ring" style="position:absolute;left:-40px;top:-40px;width:80px;height:80px;border-radius:50%;border:4px solid #fff;mix-blend-mode:difference;z-index:9998"></div><svg id="film-cursor" width="44" height="44" viewBox="0 0 24 24" style="position:absolute;left:0;top:0;z-index:9999;filter:drop-shadow(0 4px 8px rgb(0 0 0 / 45%))"><path d="M4 2.5v16.2l4.3-4 2.7 6.3 2.9-1.2-2.7-6.2h5.9z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>'
      )
      c = document.getElementById('film-cursor')
    }
    const ring = document.getElementById('film-ring')
    const spot = (s) => {
      if (!s.on) return s
      const r = el(s.on).getBoundingClientRect()
      return { x: r.left + r.width * (s.fx ?? 0.5), y: r.top + r.height * (s.fy ?? 0.55) }
    }
    if (!stops.length || t < stops[0].at) {
      c.style.opacity = ring.style.opacity = '0'
      return
    }
    let i = stops.length - 1
    while (i > 0 && stops[i].at > t) i--
    const a = spot(stops[i])
    const next = stops[i + 1]
    let { x, y } = a
    if (next) {
      // It leaves late and arrives at the moment the stop names.
      const move = Math.min(0.9, next.at - stops[i].at)
      const k = over(t, next.at - move, move, 'inOut')
      const b = spot(next)
      x = mix(a.x, b.x, k)
      y = mix(a.y, b.y, k) - Math.sin(k * Math.PI) * 24
    }
    const last = stops.filter((s) => s.click && s.at <= t).pop()
    const since = last ? t - last.at : 9
    c.style.opacity = String(clamp((t - stops[0].at) / 0.25))
    c.style.transform = `translate(${x - 7}px, ${y - 4}px) scale(${since < 0.22 ? 1 - 0.16 * Math.sin((since / 0.22) * Math.PI) : 1})`
    ring.style.opacity = since < 0.6 ? String(1 - since / 0.6) : '0'
    ring.style.transform = `translate(${x}px, ${y}px) scale(${mix(0.25, 1.25, over(since, 0, 0.6))})`
  }

  /** Runs the scenes one after another. A scene with `overlap` starts that many seconds before the last one ends. */
  function play(scenes) {
    let at = 0
    const list = scenes.map((s) => {
      const from = Math.max(0, at - (s.overlap ?? 0))
      at = from + s.length
      return { ...s, from, to: at, el: document.getElementById(s.id) }
    })
    for (const s of list) if (!s.el) throw new Error(`Film.play: there is no <section class="scene" id="${s.id}">`)
    window.DURATION = at
    window.render = (time) => {
      const now = clamp(time, 0, at - 0.0001)
      const c = document.getElementById('film-cursor')
      if (c) c.style.opacity = document.getElementById('film-ring').style.opacity = '0'
      for (const s of list) {
        const on = now >= s.from && now < s.to
        s.el.style.visibility = on ? 'visible' : 'hidden'
        if (on) s.draw(now - s.from, (now - s.from) / s.length)
      }
    }
    window.render(0)
  }

  window.Film = { clamp, mix, ease, over, keys, put, enter, cascade, words, type, noise, trace, camera, cursor, play }
})()
