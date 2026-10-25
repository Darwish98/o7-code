#!/usr/bin/env node
// Agent Ship brain: refuses an edit that switches tests off (skips, focuses,
// "pass with no tests"), and tells the agent why. Tests are the guardrail an
// unattended builder is measured by, so it must not be able to remove them.
// Only what the edit ADDS counts: a skip that was already there is not this
// edit's doing. Anything unexpected means "no objection" (exit 0, no output).

const PATTERNS = [
  { re: /\b(?:it|test|describe|context|suite|bench)\.(?:skip|only|todo)\s*\(/g, what: 'a skipped or focused test (.skip / .only / .todo)' },
  { re: /\b(?:xit|xtest|xdescribe|fit|fdescribe|ftest)\s*\(/g, what: 'a disabled or focused test (xit / fit)' },
  { re: /--passWithNoTests|passWithNoTests\s*:\s*true/g, what: 'pass-with-no-tests' },
  { re: /@pytest\.mark\.(?:skip|xfail)\b|\bpytest\.skip\s*\(|@unittest\.skip/g, what: 'a skipped Python test' },
  { re: /\bt\.Skip(?:Now|f)?\s*\(/g, what: 'a skipped Go test' },
  { re: /#\[ignore\]/g, what: 'an ignored Rust test' }
];

const count = (re, text) => (typeof text === 'string' ? (text.match(re) || []).length : 0);

/** Old and new text of what the tool call writes. */
function texts(tool, input) {
  if (!input || typeof input !== 'object') return [];
  if (tool === 'Edit') return [[input.old_string || '', input.new_string || '']];
  if (tool === 'MultiEdit' && Array.isArray(input.edits)) return input.edits.map((e) => [(e && e.old_string) || '', (e && e.new_string) || '']);
  if (tool === 'Write') return [['', input.content || '']];
  if (tool === 'NotebookEdit') return [['', input.new_source || '']];
  return [];
}

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  let input;
  try {
    input = JSON.parse(raw || '{}');
  } catch (_e) {
    process.exit(0);
  }
  const pairs = texts(input.tool_name, input.tool_input);
  for (const { re, what } of PATTERNS) {
    const added = pairs.reduce((n, [before, after]) => n + Math.max(0, count(re, after) - count(re, before)), 0);
    if (added > 0) {
      const file = (input.tool_input && (input.tool_input.file_path || input.tool_input.notebook_path)) || 'this file';
      const reason =
        `Agent Ship refuses edits that switch tests off: this adds ${what} in ${file}. ` +
        'Make the test pass instead. If the test itself is wrong because the task deliberately changes the behaviour, ' +
        'fix its expectation and say why in your reply. If it truly cannot run here, stop and ask with a QUESTION: line.';
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
      return;
    }
  }
  process.exit(0);
});
