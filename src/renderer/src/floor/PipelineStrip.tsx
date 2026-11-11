import type { JSX } from 'react'
import type { PipelineStage, StageId, StageState } from '../../../shared/floor'
import { Icon, type IconName } from '../components/Icon'

const STATE_TEXT: Record<StageState, string> = {
  idle: 'waiting',
  running: 'running',
  passed: 'passed',
  failed: 'failed',
  awaiting: 'waiting for you',
  skipped: 'not part of this',
  manual: 'done by hand, outside Agent Ship',
  paused: 'paused'
}

const STAGE_ICON: Record<StageId, IconName> = { build: 'code', test: 'flask', merge: 'merge', land: 'flag' }

/** A finished state shows its outcome; anything else shows which stage it is. */
function glyph(s: PipelineStage): IconName {
  if (s.state === 'passed' || s.state === 'manual') return 'check'
  if (s.state === 'failed') return 'x'
  if (s.state === 'awaiting' || s.state === 'paused') return 'pause'
  return STAGE_ICON[s.id]
}

interface Props {
  stages: PipelineStage[]
  /** Cards: a wordless four-segment track. The drawer: labelled, clickable stages. */
  compact?: boolean
  selected?: StageId | null
  /** When set, stages are buttons (the drawer); otherwise they are just a picture (cards). */
  onSelect?: (id: StageId) => void
}

/** Build → Test → Merge → Land, lit by what has actually happened. The same
 *  four stages are on every card, whatever the task is made of underneath. */
export function PipelineStrip({ stages, compact, selected, onSelect }: Props): JSX.Element {
  if (compact) {
    return (
      <ol className="trk" aria-label={stages.map((s) => `${s.label}: ${STATE_TEXT[s.state]}`).join(', ')}>
        {stages.map((s) => (
          <li key={s.id} className={`trk-seg trk-${s.state}`} title={`${s.label}: ${STATE_TEXT[s.state]}${s.note ? `. ${s.note}` : ''}`}>
            <Icon name={glyph(s)} size={11} strokeWidth={2.5} />
          </li>
        ))}
      </ol>
    )
  }
  return (
    <ol className="pl" aria-label="Pipeline">
      {stages.map((s, i) => {
        const Tag = onSelect ? 'button' : 'span'
        return (
          <li key={s.id} className="pl-item">
            {i > 0 && <span className={`pl-link${s.state !== 'idle' && s.state !== 'skipped' ? ' pl-link-on' : ''}`} aria-hidden />}
            <Tag
              {...(onSelect ? { type: 'button' as const, onClick: () => onSelect(s.id) } : {})}
              className={`pl-stage pl-${s.state}${selected === s.id ? ' pl-selected' : ''}`}
              title={`${s.label}: ${STATE_TEXT[s.state]}. ${s.note}`}
            >
              <span className="pl-dot" aria-hidden>
                <Icon name={glyph(s)} size={11} strokeWidth={2.5} />
              </span>
              <span className="pl-label">{s.label}</span>
            </Tag>
          </li>
        )
      })}
    </ol>
  )
}
