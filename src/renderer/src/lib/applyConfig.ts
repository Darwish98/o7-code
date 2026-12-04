// The window's copy of config/ gets the same changes the main process applied at start (Settings, Advanced), before
// any other module of the window loads: main.tsx imports this first. The preload bridge read them synchronously;
// in a plain browser (the dev mock) there is no bridge, and nothing is changed.
import '../types'
import { applyOverrides } from '../../../shared/configEdit'

applyOverrides(typeof window !== 'undefined' ? window.agentShip?.configRunning : undefined)
