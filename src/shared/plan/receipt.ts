// A task's receipt as a pull request: what was asked, what it cost, what proved
// it, and what changed. Pure, so the PR text is tested, not eyeballed.
import { askedOf, type WorkItem } from '../board'
import { parseGateOutput } from '../flows/gateParse'
import { LAND_FLOW } from '../flows/patterns'

const usd = (n: number): string => `$${n < 1 ? n.toFixed(3).replace(/0$/, '') : n.toFixed(2)}`

export interface PrDraft {
  title: string
  body: string
}

export function prDraft(item: WorkItem, change?: { files: number; added: number; removed: number }): PrDraft {
  const run = item.run && item.run.flowSlug !== LAND_FLOW ? item.run : undefined
  const asked = run ? askedOf(run) : ''
  const branch = item.branch?.branch ?? ''
  const title = (asked || item.session?.task?.split(/\r?\n/)[0] || item.branch?.subject || item.title || branch).trim().slice(0, 120)

  const rows: [string, string][] = []
  if (run) rows.push(['Built by', `${run.blueprint.name} (Agent Ship playbook)`])
  else if (item.authors.length) rows.push(['Built by', item.authors.join(', ')])
  if (run) rows.push(['Cost', `${usd(run.spentUsd)} of a ${usd(run.ceilingUsd)} limit`])

  const v = item.verification ?? { state: 'unverified' as const }
  if (v.state === 'verified') {
    // The last passing command gate's own summary, when a known runner printed one.
    const gate = run?.steps.filter((s) => s.state === 'passed' && run.blueprint.nodes.find((n) => n.id === s.nodeId)?.kind === 'gate').pop()
    const parsed = gate?.detail ? parseGateOutput(gate.detail) : null
    rows.push(['Proof', `✅ ${v.by}${parsed?.tool ? `: ${parsed.summary}` : ''}`])
  } else if (v.state === 'failed') {
    rows.push(['Proof', `❌ failed at ${v.by}`])
  } else {
    rows.push(['Proof', 'Not verified by a gate. CI on this pull request is the first check.'])
  }

  const commits = item.branch ? `${item.branch.ahead} commit${item.branch.ahead === 1 ? '' : 's'}` : ''
  const files = change ? `${change.files} file${change.files === 1 ? '' : 's'}, +${change.added} −${change.removed}` : ''
  if (commits || files) rows.push(['Change', [commits, files].filter(Boolean).join(', ')])

  const lines = [
    ...(asked ? ['## What was asked', '', asked, ''] : []),
    '## Receipt',
    '',
    '| | |',
    '|---|---|',
    ...rows.map(([k, val]) => `| ${k} | ${val.replace(/\|/g, '\\|')} |`),
    '',
    `<sub>Opened by Agent Ship from \`${branch}\`. The work was built in its own branch; nothing was merged locally.</sub>`
  ]
  return { title, body: lines.join('\n') }
}

/**
 * The receipt read back from a pull request's text, to show it as a card instead of Markdown. Rows the
 * person wrote in the same `| name | value |` shape come along; anything else is left to the raw text.
 */
export function readReceipt(body: string): { asked: string; rows: [string, string][] } {
  const lines = body.split(/\r?\n/)
  const rows: [string, string][] = []
  for (const line of lines) {
    const m = /^\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*$/.exec(line.replace(/\\\|/g, '\u0000'))
    if (!m || !m[1] || /^-+$/.test(m[1])) continue
    rows.push([m[1].replace(/\u0000/g, '|'), m[2].replace(/\u0000/g, '|')])
  }
  const at = lines.findIndex((l) => /^##\s+What was asked/i.test(l))
  const next = at < 0 ? -1 : lines.findIndex((l, i) => i > at && /^##\s/.test(l))
  const asked = at < 0 ? '' : lines.slice(at + 1, next < 0 ? undefined : next).join('\n').trim()
  return { asked, rows }
}
