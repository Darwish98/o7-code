import { describe, expect, it } from 'vitest'
import { cleanLink, isStarterTitle, launchChecks, launchTask, postUrl, postWords, storyFrom, type LaunchFacts, type LaunchStory } from './launch'

const ready: LaunchFacts = { web: true, title: 'Ink Notes', description: 'A calm place for your notes.', picture: true, icon: true, readme: true, remote: true, link: '', keys: [] }
const story: LaunchStory = {
  name: 'Ink Notes',
  line: 'Notes that feel like paper.',
  goals: [
    { title: 'Tag notes', works: true },
    { title: 'Share a list', works: true },
    { title: 'Works offline', works: false }
  ],
  tasks: 12,
  link: 'https://ink.example/'
}

describe('launch checks', () => {
  it('passes a finished project and offers nothing to fix', () => {
    const checks = launchChecks(ready, { ...story, goals: story.goals.map((g) => ({ ...g, works: true })) })
    expect(checks.every((c) => c.ok && !c.fix)).toBe(true)
    expect(launchTask(checks)).toBe('')
  })

  it('says what a stranger would trip over, and gathers what can be built into one task', () => {
    const checks = launchChecks({ ...ready, title: 'Vite + React', picture: false, keys: ['.env'] }, { ...story, link: '' })
    expect(checks.filter((c) => !c.ok).map((c) => c.id)).toEqual(['goals', 'link', 'title', 'picture', 'keys'])
    expect(checks.find((c) => c.id === 'title')?.note).toBe('Still "Vite + React"')
    const task = launchTask(checks)
    expect(task.split('\n')).toHaveLength(4)
    expect(task).toContain('.env')
  })

  it('does not ask a command line tool for a browser tab', () => {
    expect(launchChecks({ ...ready, web: false, title: '' }, story).map((c) => c.id)).toEqual(['goals', 'link', 'readme', 'keys', 'remote'])
  })

  it('knows the titles projects start with', () => {
    for (const t of ['', 'Vite App', 'Vite + React + TS', 'React App', 'Create Next App', 'Untitled Page']) expect(isStarterTitle(t)).toBe(true)
    for (const t of ['Ink Notes', 'Home Cooking', 'Vitesse']) expect(isStarterTitle(t)).toBe(false)
  })
})

describe('the story', () => {
  it('comes from the plan documents', () => {
    expect(storyFrom('# Ink Notes - Overview\n\n## Goal\n\nKeep notes. More.', '## Concept\n\n**Notes** that feel like paper. And more.\n\n## Look\n', 'ink')).toEqual({ name: 'Ink Notes', line: 'Notes that feel like paper.' })
    expect(storyFrom('# Overview\n\n## Goal\n\nKeep notes. More.', '', 'ink')).toEqual({ name: 'ink', line: 'Keep notes.' })
    expect(storyFrom('', '', 'ink')).toEqual({ name: 'ink', line: '' })
  })

  it('claims only goals that work', () => {
    for (const kind of ['short', 'story'] as const) {
      const words = postWords(story, kind)
      expect(words).toContain('Tag notes')
      expect(words).not.toContain('Works offline')
    }
    expect(postWords({ ...story, goals: [] }, 'story')).not.toContain('checked')
  })

  it('keeps to each place’s length', () => {
    const long: LaunchStory = { ...story, line: 'word '.repeat(60).trim(), goals: Array.from({ length: 6 }, (_, i) => ({ title: `A goal with quite a few words in it, number ${i}`, works: true })) }
    // X counts a link as 23.
    expect(postWords(long, 'short').replace(long.link, 'x'.repeat(23)).length).toBeLessThanOrEqual(280)
    expect(postWords(long, 'hn').length).toBeLessThanOrEqual(80)
  })

  it('opens a draft with the words in it', () => {
    expect(postUrl('short', 'a & b', '')).toBe('https://x.com/intent/post?text=a%20%26%20b')
    expect(postUrl('hn', 't', 'https://a.dev/')).toContain('u=https%3A%2F%2Fa.dev%2F')
  })
})

it('takes only web addresses as links', () => {
  expect(cleanLink('ink.example')).toBe('https://ink.example/')
  for (const bad of ['', 'javascript:alert(1)', 'file:///c:/x', 'localhost', 'https://me:pw@site.dev']) expect(cleanLink(bad)).toBe('')
})
