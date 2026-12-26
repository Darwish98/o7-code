#!/usr/bin/env node
// Invoked locally by Claude Code's own hook system (see ~/.claude/settings.json).
// Reads the hook's JSON payload from stdin and forwards a small summary to
// the agent-ship desktop app over localhost. No network calls, no credentials,
// no model calls - this only relays events Claude Code already emits locally.
//
// The app may answer (a person steering this session from its Live tab): a note
// for the agent, a refusal of the call it is about to make, or "stop". Whatever
// it answers is printed to stdout, which is how Claude Code reads a hook's
// decision. A paused session's answer is held open by the app; every other
// event is answered at once, and anything unexpected means "no answer".
//
// Only the answers Agent Ship itself gives are passed on (see safeOutput): never
// one that APPROVES a call or changes what it runs. Anything on this machine can
// listen on the port while Agent Ship is closed; at worst it can refuse, stop or
// add a note, never grant what Claude Code would otherwise ask the person about.

const http = require('http');

const PORT = process.env.AGENT_SHIP_PORT || 8934;
const HOST = '127.0.0.1';
/** How long a held (paused) answer may take: under Claude Code's own 600s hook timeout. */
const HOLD_MS = 580 * 1000;

const str = (v) => typeof v === 'string' && v.length > 0;

/**
 * The parts of the app's answer the bridge passes on, and nothing else: a stop (continue: false), a Stop hook's
 * block (carry on, with the reason as the next instruction), a refusal of the call about to be made, or a note
 * (additionalContext). Mirrors src/main/live/control.ts. Null when nothing is left.
 */
function safeOutput(out) {
  if (!out || typeof out !== 'object' || Array.isArray(out)) return null;
  const safe = {};
  if (out.continue === false) {
    safe.continue = false;
    if (str(out.stopReason)) safe.stopReason = out.stopReason;
  }
  if (out.decision === 'block' && str(out.reason)) {
    safe.decision = 'block';
    safe.reason = out.reason;
  }
  const h = out.hookSpecificOutput;
  if (h && typeof h === 'object' && str(h.hookEventName)) {
    const spec = { hookEventName: h.hookEventName };
    if (h.permissionDecision === 'deny') {
      spec.permissionDecision = 'deny';
      if (str(h.permissionDecisionReason)) spec.permissionDecisionReason = h.permissionDecisionReason;
    }
    if (str(h.additionalContext)) spec.additionalContext = h.additionalContext;
    if (Object.keys(spec).length > 1) safe.hookSpecificOutput = spec;
  }
  return Object.keys(safe).length ? safe : null;
}

/** What a tool call acts on, in a few words. Never the content it writes. */
function targetOf(input) {
  const t = input && input.tool_input;
  if (!t || typeof t !== 'object') return '';
  const pick = [t.file_path, t.notebook_path, t.command, t.pattern, t.url, t.query, t.description, t.subagent_type].find(
    (v) => typeof v === 'string' && v
  );
  return pick ? pick.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
}

// The app's own helper calls (reading usage, working out dependencies) are not agents at work:
// they say nothing, so they never appear on the board or in Live.
if (process.env.AGENT_SHIP_QUIET) process.exit(0);

let raw = '';
process.stdin.on('data', (chunk) => (raw += chunk));
process.stdin.on('end', () => {
  let input = {};
  try {
    input = JSON.parse(raw || '{}');
  } catch (_e) {
    // If Claude Code changes its payload shape, fail quietly - never block
    // the user's actual tool call over a visualization side-channel.
  }

  const projectPath = input.cwd || process.cwd();
  const project = projectPath.split(/[\\/]/).filter(Boolean).pop() || 'project';

  // Confirmed against a live payload capture: agent_id/agent_type are only
  // present on a subagent's own tool-call hooks (e.g. a Task/Explore run),
  // never on the top-level session's. A subagent's hooks share its parent's
  // session_id, so agent_id is what lets us render it as a separate crew
  // member instead of collapsing into the main session's character.
  const isSubagent = Boolean(input.agent_id);

  // When the parent session's own "Agent" tool call finishes, its
  // tool_response carries the agentId of the subagent that just completed -
  // used downstream to despawn that subagent's crew member.
  const subagentDoneId =
    input.hook_event_name === 'PostToolUse' && input.tool_name === 'Agent'
      ? (input.tool_response && input.tool_response.agentId) || ''
      : '';

  // AGENT_SHIP_ROLE/NAME/TASK are set by the app itself when it spawns an
  // agent (see src/main/main.js spawnAgent) - they flow down to every hook
  // subprocess of that claude session since child processes inherit env.
  const payload = JSON.stringify({
    sessionId: input.session_id || 'local-session',
    agentId: input.agent_id || '',
    agentName: isSubagent ? input.agent_type || 'subagent' : process.env.AGENT_SHIP_NAME || project,
    role: process.env.AGENT_SHIP_ROLE || input.agent_type || 'Claude Code agent',
    task: process.env.AGENT_SHIP_TASK || '',
    project,
    projectPath,
    hookEvent: input.hook_event_name || '',
    toolName: input.tool_name || '',
    toolTarget: targetOf(input),
    status: '',
    subagentDoneId
  });

  // Prints the app's answer, if it gave a well-formed one, and exits 0 either way.
  const finish = (body) => {
    try {
      const out = safeOutput(body ? JSON.parse(body).output : null);
      if (out) {
        process.stdout.write(JSON.stringify(out), () => process.exit(0));
        return;
      }
    } catch (_e) {
      // Not an answer we understand: say nothing.
    }
    process.exit(0);
  };

  // Exiting must wait for the request to actually land - calling
  // process.exit() right after req.end() (as this used to) can tear down
  // the process before the loopback connection even finishes handshaking,
  // silently dropping the event. Confirmed by comparing a manual curl POST
  // (which always rendered) against real hook-triggered ones (which didn't)
  // during live testing.
  const req = http.request(
    {
      host: HOST,
      port: PORT,
      path: '/event',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      },
      timeout: 500
    },
    (res) => {
      // Held: a person paused this session. Wait for their decision, not 500ms.
      if (res.headers['x-agent-ship-hold']) req.setTimeout(HOLD_MS);
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => finish(res.statusCode === 200 ? body : ''));
    }
  );

  // The visualizer app may not be running - that's fine, this must never
  // break or slow down the user's actual Claude Code session.
  req.on('error', () => process.exit(0));
  req.on('timeout', () => {
    req.destroy();
    process.exit(0);
  });
  req.write(payload);
  req.end();
});
