// First: Settings, Advanced changes to config/ are applied before any other module reads it.
import './lib/applyConfig'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './components/ErrorBoundary'
import { initTheme } from './lib/theme'
import { startMenus } from './lib/menus'
import { startTips } from './lib/tips'
import { Shell } from './Shell'
// Every stylesheet, in cascade order: what comes later wins a tie. Each lives next to the screen it styles.
import './base.css'
import './shell.css'
import './rail/rail.css'
import './settings/settings.css'
import './blueprint/blueprint.css'
import './board/board.css'
import './runs/runs.css'
import './plan/plan.css'
import './plan/interview.css'
import './preview/preview.css'
import './launch/launch.css'
import './voice/voice.css'
import './live/live.css'
import './live/orbit.css'
import './components/pip.css'
import './components/hibernate.css'
import './feel.css'

initTheme()
startTips()
startMenus()

// Opened in a plain browser during development there is no preload bridge,
// so stand one up with sample data. Stripped from production builds.
if (import.meta.env.DEV && !window.agentShip) {
  const { installDevMock } = await import('./lib/devMock')
  installDevMock()
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <Shell />
    </ErrorBoundary>
  </StrictMode>
)
