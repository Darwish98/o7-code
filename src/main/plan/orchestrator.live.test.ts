// Opt-in: one real decision by the orchestrator, a few cents at most.
//   AGENT_SHIP_LIVE=1 npx vitest run src/main/plan/orchestrator.live.test.ts
import os from 'node:os'
import { expect, it } from 'vitest'
import { ClaudeCodeAdapter } from '../engine/adapter'
import { askOrchestrator } from './orchestrator'

it.skipIf(!process.env.AGENT_SHIP_LIVE)('tells the two it concerns, and leaves the third alone', async () => {
  const from = Date.now()
  const r = await askOrchestrator({
    adapter: new ClaudeCodeAdapter(),
    projectPath: os.tmpdir(),
    builders: [
      { ids: '3', title: 'Header with the account menu', brief: 'Add a header to src/App.tsx with the logo and the account menu. The menu shows the signed-in name.', files: ['src/App.tsx', 'src/api.ts', 'src/Header.tsx'] },
      { ids: '4, 5', title: 'Filter bar and saved filters', brief: 'Add a filter bar above the list in src/App.tsx, and remember the filters per user, read with getUser() from src/api.ts.', files: ['src/App.tsx', 'src/Filters.tsx'] },
      { ids: '6', title: 'Installation guide', brief: 'Write docs/install.md: how to install and start the app.', files: ['docs/install.md'] }
    ],
    news: ['Tasks 3 and 4, 5 are both changing src/App.tsx. The two are merged later.', 'the agent building task 3 (Header with the account menu) says: "renamed getUser to loadUser in src/api.ts, it is async now"'],
    signal: new AbortController().signal
  })
  console.log(JSON.stringify({ ...r, seconds: (Date.now() - from) / 1000 }, null, 1))
  expect(r.messages).not.toBeNull()
  const told = r.messages!.flatMap((m) => m.to)
  expect(told).toContain('4, 5')
  expect(told).not.toContain('6')
}, 90_000)
