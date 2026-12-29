// What the rail says, worked out from what the board knows. Pure: how many goals are built, and the one
// move that is worth making now, whichever screen the person is on.
import type { GoalBoardModel } from './plan/goalBoard'
import type { JourneyStep } from './plan/journey'

/** How much of what the person asked for is there. */
export interface GoalCount {
  built: number
  total: number
}

/** The project's goals, and how many are built. One whose check failed is not: it needs the person again. */
export function goalCount(model: Pick<GoalBoardModel, 'rows'>): GoalCount {
  const goals = model.rows.filter((r) => r.goal)
  return { built: goals.filter((r) => r.state === 'built' && r.proof !== 'failed').length, total: goals.length }
}

/** What a rail button asks the board to do. */
export type BoardCmdKind = 'plan' | 'preview' | 'check' | 'board' | 'launch' | 'project' | 'switch' | 'item' | 'goal' | 'ready' | 'watch' | 'start' | 'all'

export interface BoardAsk {
  /** `project` opens a project's goals; `switch` turns to it and stays on the screen in view. */
  kind: BoardCmdKind
  /** The project it is for; the one in view when left out. */
  projectId?: string
  /** `item`: the card to open. */
  item?: string
  /** `goal`: the goal to show. */
  goal?: string
}

export interface NextMove {
  /** One or two words, the first thing Pip says. */
  label: string
  /** The whole sentence, under it. */
  hint: string
  /** `needs` waits for the person, `go` is theirs to take, `quiet` is moving by itself. */
  tone: 'needs' | 'go' | 'quiet'
  ask: BoardAsk
}

export interface RailProject {
  id: string
  name: string
  step: JourneyStep
  needs: number
  running: number
}

/** Everything the rail shows, as the board last knew it. */
export interface RailFacts {
  needs: number
  running: number
  ready: number
  /** Today's work at API prices, already formatted. */
  spentToday?: string
  move: NextMove
  /** The project the rail is about: the one in view, or the last one that was. */
  project: RailProject | null
  projects: RailProject[]
  goals: GoalCount
}

export interface MoveFacts {
  /** Any project at all. */
  projects: number
  /** The first thing waiting on the person, in any project. */
  waiting: { count: number; item: string; what: string; projectId: string; projectName: string } | null
  /** The project the rail is about. */
  project: {
    id: string
    name: string
    step: JourneyStep
    /** Its plan stopped part of the way and can carry on. */
    paused: boolean
    /** Goals only the person can settle: taste to judge, or a check that failed. */
    yours: string[]
    /** Finished work that has not shipped. */
    ready: number
    running: number
  } | null
}

const n = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

/**
 * The one move worth making now. Whatever blocks an agent comes first, in any project; then this project's own:
 * carry on a stopped plan, settle what only the person can, ship what is finished, and the next step of its journey.
 */
export function nextMove(f: MoveFacts): NextMove {
  if (!f.projects) return { label: 'Start', hint: 'Start your first project', tone: 'go', ask: { kind: 'start' } }
  if (f.waiting) {
    const w = f.waiting
    return { label: w.count > 1 ? `${w.count} need you` : 'Needs you', hint: `${w.projectName}: ${w.what}`, tone: 'needs', ask: { kind: 'item', item: w.item, projectId: w.projectId } }
  }
  const p = f.project
  if (!p) return { label: 'All quiet', hint: 'Nothing is waiting on you', tone: 'quiet', ask: { kind: 'board' } }
  const at = (kind: BoardCmdKind): BoardAsk => ({ kind, projectId: p.id })
  if (p.paused) return { label: 'Continue', hint: `${p.name} stopped part of the way. See where, and carry on`, tone: 'go', ask: at('project') }
  if (p.yours.length) return { label: 'Your call', hint: `${p.name}: ${n(p.yours.length, 'goal')} only you can judge`, tone: 'needs', ask: { ...at('goal'), goal: p.yours[0] } }
  if (p.running) return { label: 'Building', hint: `${p.name}: ${n(p.running, 'agent')} at work. Watch`, tone: 'quiet', ask: { kind: 'watch' } }
  if (p.ready) return { label: `Ship ${p.ready}`, hint: `${p.name}: ${n(p.ready, 'finished piece')} of work, not shipped yet`, tone: 'go', ask: at('ready') }
  switch (p.step) {
    case 'describe':
    case 'pick':
      return { label: 'Describe', hint: `Say what ${p.name} should become`, tone: 'go', ask: at('plan') }
    case 'plan':
      return { label: 'See plan', hint: `${p.name} has a plan. Look it over and approve it`, tone: 'go', ask: at('plan') }
    case 'build':
      return { label: 'See build', hint: `${p.name} is part of the way there`, tone: 'quiet', ask: at('project') }
    case 'check':
      return { label: 'Check it', hint: `Everything in ${p.name} is built. See whether each goal works`, tone: 'go', ask: at('check') }
    default:
      return { label: 'Launch', hint: `Every goal of ${p.name} works. Show it to people`, tone: 'go', ask: at('launch') }
  }
}

/** Two letters for a project's tile: its first two words' initials, or its first two letters. */
export function monogram(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const two = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2)
  return two.toUpperCase()
}
