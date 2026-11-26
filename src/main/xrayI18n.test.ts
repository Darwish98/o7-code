import { describe, expect, it } from 'vitest'
import { isTranslationFile, parseTranslations, TranslationIndex, valuePattern } from './xrayI18n'

describe('translation files', () => {
  it('knows them by kind and folder', () => {
    for (const f of ['messages/en.json', 'public/locales/en/common.json', 'config/locales/en.yml', 'lang/en/messages.php', 'resources/lang/fr.json', 'shop/locale/fr/LC_MESSAGES/django.po', 'lib/l10n/app_en.arb', 'src/i18n/de.yaml'])
      expect(isTranslationFile(f)).toBe(true)
    for (const f of ['package.json', 'config/database.yml', 'app/Http/Kernel.php', 'tsconfig.json']) expect(isTranslationFile(f)).toBe(false)
  })

  it('reads nested JSON keys, without a locale at the root, with the line of each', () => {
    const text = '{\n  "Checkout": {\n    "title": "Pay for your order",\n    "left": "{count} loaves left"\n  }\n}\n'
    expect(parseTranslations('messages/en.json', text)).toEqual([
      { key: 'Checkout.title', value: 'Pay for your order', file: 'messages/en.json', line: 3 },
      { key: 'Checkout.left', value: '{count} loaves left', file: 'messages/en.json', line: 4 }
    ])
    // An i18next namespace file names its namespace; a locale root is dropped.
    expect(parseTranslations('locales/en/common.json', '{"nav":{"home":"Start page"}}')[0]).toMatchObject({ key: 'nav.home', ns: 'common' })
    expect(parseTranslations('i18n/all.json', '{"en":{"hi":"Hello"}}')[0].key).toBe('hi')
  })

  it("reads Rails YAML, Laravel's PHP arrays and gettext catalogues", () => {
    const yml = 'en:\n  shop:\n    index:\n      title: "Today\'s bakes"\n      empty: Nothing left # sold out\n'
    expect(parseTranslations('config/locales/en.yml', yml)).toEqual([
      { key: 'shop.index.title', value: "Today's bakes", file: 'config/locales/en.yml', line: 4 },
      { key: 'shop.index.empty', value: 'Nothing left', file: 'config/locales/en.yml', line: 5 }
    ])
    const php = "<?php\n\nreturn [\n    'welcome' => 'Welcome to the bakery',\n    'cart' => [\n        'empty' => 'Your basket is empty',\n    ],\n];\n"
    expect(parseTranslations('lang/en/messages.php', php).map((e) => [e.key, e.value, e.line])).toEqual([
      ['messages.welcome', 'Welcome to the bakery', 4],
      ['messages.cart.empty', 'Your basket is empty', 6]
    ])
    const po = 'msgid ""\nmsgstr ""\n"Language: fr\\n"\n\nmsgid "Fresh today"\nmsgstr "Frais du jour"\n'
    expect(parseTranslations('locale/fr/LC_MESSAGES/django.po', po)).toEqual([{ key: 'Fresh today', value: 'Frais du jour', file: 'locale/fr/LC_MESSAGES/django.po', line: 6 }])
  })

  it('matches words with their filled-in parts, in every common style', () => {
    for (const [value, shown] of [
      ['{count} loaves left', '3 loaves left'],
      ['{{count}} loaves left', '12 loaves left'],
      ['%{count} loaves left', '3 loaves left'],
      [':count loaves left', '3 loaves left'],
      ['Hello %(name)s, welcome', 'Hello Sam, welcome']
    ])
      expect(valuePattern(value)!.test(shown)).toBe(true)
    expect(valuePattern('No holes here')).toBeNull()
    // Nothing but a hole would match anything.
    expect(valuePattern('{name}')).toBeNull()
    const index = new TranslationIndex(parseTranslations('messages/en.json', '{"a":"Pay for your order","b":"{count} loaves left"}'))
    expect(index.match('Pay  for your order').map((e) => e.key)).toEqual(['a'])
    expect(index.match('7 loaves left').map((e) => e.key)).toEqual(['b'])
    expect(index.match('Something else')).toEqual([])
  })
})
