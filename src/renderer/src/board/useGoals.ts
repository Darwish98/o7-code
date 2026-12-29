import { useEffect, useMemo, useState } from 'react'
import type { WorkItem } from '../../../shared/board'
import { deriveGoalBoard, type GoalBoardModel } from '../../../shared/plan/goalBoard'
import { goalsOf } from '../../../shared/plan/goals'
import { parsePlan } from '../../../shared/plan/planGraph'
import type { PlanRunState } from '../../../shared/plan/planRun'

export interface ProjectGoals {
  overview: string
  direction: string
  model: GoalBoardModel
  /** The goals still wanted, in the person's own order: their colours follow it. */
  listed: string[]
}

/** One project's goals and where each stands, or null until its plan has been read. Read again when the plan may have changed. */
export function useGoals(projectId: string | null, run: PlanRunState | undefined, items: readonly WorkItem[], changed: unknown): ProjectGoals | null {
  const [docs, setDocs] = useState<{ id: string; overview: string; direction: string; plan: string } | null>(null)
  const moved = run ? `${run.status}:${run.tasks.length}:${run.tasks.filter((t) => t.status === 'landed').length}` : ''
  useEffect(() => {
    if (!projectId) return
    let live = true
    void Promise.all([window.agentShip.readPlanDocs(projectId).catch(() => null), window.agentShip.readPlan(projectId).catch(() => null)]).then(([d, p]) => {
      if (live) setDocs({ id: projectId, overview: d?.overview ?? '', direction: d?.direction ?? '', plan: p?.text ?? '' })
    })
    return () => {
      live = false
    }
  }, [projectId, moved, changed])

  return useMemo(() => {
    if (!docs || docs.id !== projectId) return null
    const goals = goalsOf(docs.overview, docs.direction)
    const model = deriveGoalBoard({
      goals,
      tasks: parsePlan(docs.plan),
      run,
      items: items.filter((i) => i.projectId === docs.id),
      checks: run?.qa?.checks,
      checkedLanded: run?.qa?.checkedLanded
    })
    return { overview: docs.overview, direction: docs.direction, model, listed: goals.filter((g) => !g.dropped).map((g) => g.id) }
  }, [docs, projectId, run, items])
}
