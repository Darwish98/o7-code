import type { AppContext } from '../appContext'
import { registerProjects } from './projects'
import { registerFlows } from './flows'
import { registerRuns } from './runs'
import { registerLand } from './land'
import { registerPlan } from './plan'
import { registerPlanRun } from './planRun'
import { registerInterview } from './interview'
import { registerPreview } from './preview'
import { registerLaunch } from './launch'
import { registerFilm } from './film'
import { registerLive } from './live'
import { registerAccounts } from './accounts'
import { registerVoice } from './voice'
import { registerApp } from './app'

/** Every channel the window can call (preload/index.ts names them), one file per area. */
export function registerIpc(ctx: AppContext): void {
  registerProjects(ctx)
  registerFlows(ctx)
  registerRuns(ctx)
  registerLand(ctx)
  registerPlan(ctx)
  registerPlanRun(ctx)
  registerInterview(ctx)
  registerPreview(ctx)
  registerLaunch(ctx)
  registerFilm(ctx)
  registerLive(ctx)
  registerAccounts(ctx)
  registerVoice(ctx)
  registerApp(ctx)
}
