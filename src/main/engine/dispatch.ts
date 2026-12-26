// Which company does a step: the one the person chose for its job in Settings, Models (Claude by default).
// A step that resumes a session goes back to the company that started it, whatever the settings say now: a
// Codex thread cannot be carried on by Claude Code, nor the other way round.
import type { ProviderId } from '../../shared/models/providers'
import { providerFor, type ModelSettings } from '../../shared/models/providers'
import type { AgentAdapter, StepRequest, StepResult } from './adapter'

export interface Owned extends AgentAdapter {
  /** True for a session this adapter started (one it alone can resume). */
  owns(session: string): boolean
}

export class DispatchAdapter implements AgentAdapter {
  constructor(
    private readonly o: {
      /** Claude Code: does every step no other company was chosen for, and owns every session no other one does. */
      claude: AgentAdapter
      /** The other companies Agent Ship can drive. */
      others: Partial<Record<Exclude<ProviderId, 'anthropic'>, Owned>>
      settings: () => ModelSettings
    }
  ) {}

  /** The company that will do this step. */
  which(req: Pick<StepRequest, 'resume' | 'sessionId' | 'role'>): ProviderId {
    if (req.resume) {
      for (const [id, a] of Object.entries(this.o.others)) if (a?.owns(req.sessionId)) return id as ProviderId
      return 'anthropic'
    }
    const chosen = providerFor(this.o.settings(), req.role)
    return chosen !== 'anthropic' && this.o.others[chosen] ? chosen : 'anthropic'
  }

  run(req: StepRequest): Promise<StepResult> {
    const id = this.which(req)
    return id === 'anthropic' ? this.o.claude.run(req) : this.o.others[id]!.run(req)
  }
}
