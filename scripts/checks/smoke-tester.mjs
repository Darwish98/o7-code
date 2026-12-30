// Checks a desktop app in the hands of the tester (src/main/preview/driven.live.test.ts). No agent, no usage.
//   npm run smoke:tester     (SAY=1 prints everything the browser tools answered)
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const r = spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', 'src/main/preview/driven.live.test.ts'], { cwd: root, env: { ...process.env, AGENT_SHIP_DESKTOP: '1' }, stdio: 'inherit' })
process.exit(r.status ?? 1)
