import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bestLine, cleanProbe, findSource, findSources, nearLine, projectFile } from './xrayFind'

// One project with a bit of every stack: a React component, a Vue file, an Angular component with its own
// template, Django and Laravel templates, and a library in node_modules that must never be an answer.
let repo = ''
const write = (rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
  fs.writeFileSync(path.join(repo, rel), text)
}
beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'xrayfind-'))
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  write('.gitignore', 'node_modules\n')
  write('app/page.tsx', 'export default function Home() {\n  return (\n    <main>\n      <h1 className="title">Fresh bread daily</h1>\n      <CartButton />\n    </main>\n  )\n}\n')
  write('components/CartButton.tsx', "export const CartButton = () => {\n  const n = 2\n  return (\n    <button\n      className=\"cart\"\n      aria-label=\"Open cart\"\n    >\n      Cart ({n})\n    </button>\n  )\n}\n")
  write('src/components/Basket.vue', '<template>\n  <section>\n    <h2>Your basket</h2>\n    <button class="checkout">Check out</button>\n  </section>\n</template>\n')
  write('src/app/order.component.ts', "@Component({ selector: 'app-order', templateUrl: './order.component.html' })\nexport class OrderComponent {}\n")
  write('src/app/order.component.html', '<div>\n  <p>Order summary</p>\n  <button id="pay">Pay now</button>\n</div>\n')
  write('shop/templates/shop/index.html', '{% extends "base.html" %}\n{% block content %}\n<form method="post">\n  <input name="email" placeholder="you@example.com">\n  <button type="submit">Join the list</button>\n</form>\n{% endblock %}\n')
  write('resources/views/welcome.blade.php', '<x-layout>\n  <a href="/menu" class="menu-link">See the menu</a>\n</x-layout>\n')
  write('resources/views/footer.blade.php', '<footer>\n  <p class="mt-6 lg:mt-10">v{{ app()->version() }}</p>\n  <ul><li class="px-2 text-sm">{{ $a }}</li>\n  <li class="px-2 text-sm">{{ $b }}</li></ul>\n</footer>\n')
  write('templates/basket-list.html', '<ul>\n  <li>Tea <button class="remove">Remove</button></li>\n  <li>Bread <button class="remove">Remove</button></li>\n</ul>\n')
  write('dashboard.py', 'import streamlit as st\n\nst.title("Daily specials")\nst.write("Sold out")\nst.caption("Sold out")\n')
  write('.cache/root.js', 'export default () => (\n  <div id="gatsby-focus-wrapper"></div>\n)\n')
  // Translated words, the way each stack keeps them.
  write('messages/en.json', '{\n  "Checkout": {\n    "title": "Pay for your order",\n    "left": "{count} loaves left"\n  }\n}\n')
  write('components/Checkout.tsx', "export function Checkout({ count }) {\n  const t = useTranslations('Checkout')\n  return (\n    <section>\n      <h2>{t('title')}</h2>\n      <p className=\"left\">{t('left', { count })}</p>\n    </section>\n  )\n}\n")
  write('public/locales/en/common.json', '{"nav":{"home":"Start page","help":"Get help"}}\n')
  write('src/Nav.jsx', "export const Nav = () => (\n  <nav>\n    <a href=\"/\">{t('nav.home')}</a>\n  </nav>\n)\nexport const Footer = () => <a className=\"help\">{t('nav.help')}</a>\nexport const Side = () => <span>{t('nav.help')}</span>\n")
  write('config/locales/en.yml', 'en:\n  shop:\n    index:\n      title: "Today\'s bakes"\n')
  write('app/views/shop/index.html.erb', '<main>\n  <h1><%= t(".title") %></h1>\n</main>\n')
  write('lang/en/messages.php', "<?php\n\nreturn [\n    'welcome' => 'Welcome to the bakery',\n];\n")
  write('resources/views/home.blade.php', "<header>\n  <h1>{{ __('messages.welcome') }}</h1>\n</header>\n")
  write('shop/locale/fr/LC_MESSAGES/django.po', 'msgid "Fresh today"\nmsgstr "Frais du jour"\n')
  write('shop/templates/shop/today.html', '{% load i18n %}\n<p class="fresh">{% trans "Fresh today" %}</p>\n')
  write('templates/a.html', '<p>Same words</p>\n')
  write('templates/b.html', '<p>Same words</p>\n')
  write('node_modules/lib/Button.js', 'export function Fancy() { return "<button>Join the list</button>" }\n')
  write('src/components/Basket.test.ts', "expect(screen.getByText('Check out')).toBeTruthy()\n")
})
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }))

describe('where a part X-ray could not tag is written', () => {
  it('takes the place the framework gives, a line or two off when it counts lines differently', async () => {
    expect(await findSource(repo, { tag: 'h1', file: path.join(repo, 'app', 'page.tsx'), line: 4 })).toEqual({ src: 'app/page.tsx:4', how: 'framework' })
    // Svelte 4 counts from zero; the tag opens on the next line.
    expect(await findSource(repo, { tag: 'h1', file: 'app/page.tsx', line: 3 })).toEqual({ src: 'app/page.tsx:4', how: 'framework' })
    // Code a framework generated for itself (Gatsby's .cache) is not the project's, even where git does not ignore it.
    expect(await findSource(repo, { tag: 'div', file: '.cache/root.js', line: 2 })).toBeNull()
    // Vue gives only the file: the line is found in it.
    expect(await findSource(repo, { tag: 'button', file: '/src/components/Basket.vue', text: 'Check out', classes: ['checkout'] })).toEqual({ src: 'src/components/Basket.vue:4', how: 'framework' })
  })

  it('finds the component that rendered it, and the line in it', async () => {
    // React 19: no line, only who rendered it. Next.js's own components are not in the project and are passed over.
    expect(await findSource(repo, { tag: 'button', components: ['InnerLayoutRouter', 'CartButton', 'Home'], classes: ['cart'], attrs: { 'aria-label': 'Open cart' }, text: 'Cart (2)' })).toEqual({ src: 'components/CartButton.tsx:4', how: 'component' })
    expect(await findSource(repo, { tag: 'h1', components: ['Home'], text: 'Fresh bread daily', classes: ['title'] })).toEqual({ src: 'app/page.tsx:4', how: 'component' })
    // Angular: the class, then the template file it names.
    expect(await findSource(repo, { tag: 'button', components: ['OrderComponent'], id: 'pay', text: 'Pay now' })).toEqual({ src: 'src/app/order.component.html:3', how: 'component' })
    // A Vue component known by name only is its file.
    expect(await findSource(repo, { tag: 'h2', components: ['Basket'], text: 'Your basket' })).toEqual({ src: 'src/components/Basket.vue:3', how: 'component' })
  })

  it("searches a server-rendered app's templates for what the part says, never a library's code or a test", async () => {
    expect(await findSource(repo, { tag: 'button', text: 'Join the list', attrs: {} })).toEqual({ src: 'shop/templates/shop/index.html:5', how: 'search' })
    expect(await findSource(repo, { tag: 'input', attrs: { name: 'email', placeholder: 'you@example.com' } })).toEqual({ src: 'shop/templates/shop/index.html:4', how: 'search' })
    expect(await findSource(repo, { tag: 'a', text: 'See the menu', classes: ['menu-link'], attrs: { href: '/menu' } })).toEqual({ src: 'resources/views/welcome.blade.php:2', how: 'search' })
  })

  it('finds words filled in by code by the set of classes on their tag, when that set is written once', async () => {
    expect(await findSource(repo, { tag: 'p', classes: ['mt-6', 'lg:mt-10'], text: 'v13.44.1' })).toEqual({ src: 'resources/views/footer.blade.php:2', how: 'search' })
    // The same classes on two tags: no answer.
    expect(await findSource(repo, { tag: 'li', classes: ['px-2', 'text-sm'], text: '3 items' })).toBeNull()
  })

  it('finds words a page was built from in code, when they are quoted on exactly one line', async () => {
    expect(await findSource(repo, { tag: 'h1', text: 'Daily specials' })).toEqual({ src: 'dashboard.py:3', how: 'search' })
    // Quoted twice: no answer.
    expect(await findSource(repo, { tag: 'p', text: 'Sold out' })).toBeNull()
  })

  it('treats two equal places in one file as a tie too', async () => {
    expect(await findSource(repo, { tag: 'button', text: 'Remove', classes: ['remove'] })).toBeNull()
  })

  it("gives a Vue component's top element, never its script, when the part's own line is not clear", async () => {
    // Words filled in by code, in a file the framework named.
    expect(await findSource(repo, { tag: 'p', file: 'src/components/Basket.vue', text: '3 loaves' })).toEqual({ src: 'src/components/Basket.vue:2', how: 'component' })
  })

  it('says it does not know rather than guess between two equal answers, or from a tag alone', async () => {
    expect(await findSource(repo, { tag: 'p', text: 'Same words' })).toBeNull()
    expect(await findSource(repo, { tag: 'div' })).toBeNull()
    expect(await findSource(repo, { tag: 'p', text: 'Words nobody wrote' })).toBeNull()
  })
})

describe('translated words', () => {
  it('follows them from the translation file to the line of code that asks for them', async () => {
    // i18next: the key in quotes.
    expect(await findSource(repo, { tag: 'a', text: 'Start page', attrs: { href: '/' } })).toEqual({ src: 'src/Nav.jsx:3', how: 'search' })
    // Rails: t(".title") in the view the key is named after.
    expect(await findSource(repo, { tag: 'h1', text: "Today's bakes" })).toEqual({ src: 'app/views/shop/index.html.erb:2', how: 'search' })
    // Laravel: the file is part of the key.
    expect(await findSource(repo, { tag: 'h1', text: 'Welcome to the bakery' })).toEqual({ src: 'resources/views/home.blade.php:2', how: 'search' })
    // gettext: the page shows the French, the template holds the source words.
    expect(await findSource(repo, { tag: 'p', text: 'Frais du jour', classes: ['fresh'] })).toEqual({ src: 'shop/templates/shop/today.html:2', how: 'search' })
  })

  it('finds them in the component that rendered them, filled-in numbers and namespaces too', async () => {
    // next-intl: useTranslations('Checkout') and then t('title').
    expect(await findSource(repo, { tag: 'h2', components: ['Checkout'], text: 'Pay for your order' })).toEqual({ src: 'components/Checkout.tsx:5', how: 'component' })
    expect(await findSource(repo, { tag: 'p', components: ['Checkout'], text: '4 loaves left', classes: ['left'] })).toEqual({ src: 'components/Checkout.tsx:6', how: 'component' })
  })

  it('picks the use that fits the part, and says the entry itself when the uses are a tie', async () => {
    // "Get help" is asked for twice: as a link with a class, and in a span.
    expect(await findSource(repo, { tag: 'a', text: 'Get help', classes: ['help'] })).toEqual({ src: 'src/Nav.jsx:6', how: 'search' })
    expect(await findSource(repo, { tag: 'div', text: 'Get help' })).toEqual({ src: 'public/locales/en/common.json:1', how: 'search' })
  })
})

describe('a whole page at once', () => {
  it('answers many parts in one call, in order', async () => {
    const r = await findSources(repo, [
      { tag: 'h1', components: ['Home'], text: 'Fresh bread daily' },
      { tag: 'p', text: 'Words nobody wrote' },
      { tag: 'button', text: 'Join the list' }
    ])
    expect(r).toEqual([{ src: 'app/page.tsx:4', how: 'component' }, null, { src: 'shop/templates/shop/index.html:5', how: 'search' }])
  })

  it('reads the files again once one changes, so an edit is seen', async () => {
    const probe = { tag: 'h3', text: 'Opening hours' }
    expect(await findSource(repo, probe)).toBeNull()
    write('templates/hours.html', '<section>\n  <h3>Opening hours</h3>\n</section>\n')
    // Whether anything changed is asked at most every 1.5 seconds.
    await new Promise((r) => setTimeout(r, 1600))
    expect(await findSource(repo, probe)).toEqual({ src: 'templates/hours.html:2', how: 'search' })
  })
})

describe('the pieces', () => {
  it('reads the file a bundler names, however it writes it, only inside the project', () => {
    const exists = (rel: string): boolean => rel === 'app/page.tsx'
    for (const f of ['app/page.tsx', './app/page.tsx', '/app/page.tsx', 'webpack://shop/./app/page.tsx', '(app-pages-browser)/./app/page.tsx', 'app/page.tsx?vue&type=script', path.join(repo, 'app', 'page.tsx')]) expect(projectFile(repo, f, exists)).toBe('app/page.tsx')
    expect(projectFile(repo, 'node_modules/next/x.js', () => true)).toBeNull()
    expect(projectFile(repo, '../elsewhere/app/page.tsx', () => true)).toBeNull()
  })

  it('judges a line by its tag and what is written around it', () => {
    const text = '<ul>\n  <li class="item">Tea</li>\n  <li class="item">Coffee</li>\n</ul>\n'
    expect(bestLine(text, { tag: 'li', text: 'Coffee', classes: ['item'] })!.line).toBe(3)
    // Two items alike: the first, marked as a tie.
    expect(bestLine(text, { tag: 'li', classes: ['item'] })).toEqual({ line: 2, score: 3, tied: true })
    expect(nearLine(text, 1, 'li')).toBe(2)
  })

  it('keeps only sound fields from what the page sends', () => {
    expect(cleanProbe({ tag: 'BUTTON', line: -3, components: ['Cart', 'not a name!'], attrs: { 'aria-label': 'Open', 'on click': 'x' }, extra: 1 })).toEqual({ tag: 'button', components: ['Cart'], attrs: { 'aria-label': 'Open' } })
    expect(cleanProbe({ tag: '<script>' })).toBeNull()
    expect(cleanProbe('nope')).toBeNull()
  })
})
