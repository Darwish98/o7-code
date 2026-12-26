import type { JSX } from 'react'
import type { OptionPreview as Preview } from '../../../shared/plan/interview'

/**
 * A picture of one interview option, drawn here from a few numbers the
 * interviewer sent in its normal turn. No image is generated and no extra call
 * is made, so it costs almost nothing and can never hold the interview up.
 */
export function OptionPreview({ preview }: { preview: Preview }): JSX.Element {
  if (preview.kind === 'palette') {
    return (
      <span className="ivp ivp-palette" aria-hidden="true">
        {preview.colors.map((c) => (
          <span key={c} style={{ background: c }} />
        ))}
      </span>
    )
  }
  if (preview.kind === 'flow') {
    return (
      <span className="ivp ivp-flow" aria-hidden="true">
        {preview.steps.map((s, i) => (
          <span key={`${s}-${i}`} className="ivp-step">
            {s}
          </span>
        ))}
      </span>
    )
  }
  return (
    <svg className="ivp ivp-layout" viewBox="0 0 120 80" aria-hidden="true">
      <rect className="ivp-frame" x="0.5" y="0.5" width="119" height="79" rx="4" />
      {preview.blocks.map((b, i) => (
        <g key={i}>
          <rect className={`ivp-block ivp-block-${i % 3}`} x={b.x * 10 + 2} y={b.y * 10 + 2} width={Math.max(b.w * 10 - 4, 4)} height={Math.max(b.h * 10 - 4, 4)} rx="2" />
          {b.label && b.w >= 3 && (
            <text className="ivp-label" x={b.x * 10 + (b.w * 10) / 2} y={b.y * 10 + (b.h * 10) / 2 + 2.5} textAnchor="middle">
              {b.label}
            </text>
          )}
        </g>
      ))}
    </svg>
  )
}
