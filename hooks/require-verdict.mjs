#!/usr/bin/env node
// Stop hook: while a render-doctor session is ACTIVE, the agent cannot finish without a
// fresh IMPROVED verdict that was measured AFTER the last source edit.
// Opt-in: it only acts when .react-perf/ACTIVE exists (the skill creates it at the start of a
// session and removes it at the end); see lib/session.mjs for where it is looked up.
// Output contract (Claude Code hooks): {"decision":"block","reason":…} blocks the stop.
// It blocks at most once in a row (stop_hook_active); if Claude stops again without proof,
// the user gets a visible systemMessage instead of silence.
// A verdict that changed what the user sees (BEHAVIOR-CHANGED) is not proof either. When the
// agent declared the visible change intended (compare.mjs --allow-behavior-change), the stop is
// allowed and the user is told what changed: that decision is theirs to review.
import { existsSync, statSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readHookInput, findSession } from './lib/session.mjs';

const input = readHookInput() || {};
const session = findSession(input.cwd || process.cwd());
if (!session) process.exit(0);

const mtime = (p) => { try { return p ? statSync(p).mtimeMs : 0; } catch { return 0; } };
const clearActive = () => {
  if (session.symlinked) return false;
  try { rmSync(join(session.dir, 'ACTIVE'), { force: true }); return true; } catch { return false; }
};
// An abandoned/crashed session from hours ago must not trap later turns in the same workspace.
const STALE_MS = 8 * 60 * 60 * 1000;
if (!session.symlinked) {
  const newest = Math.max(...['ACTIVE', 'before.json', 'after.json', 'verdict.json', 'last-edit.json'].map((f) => mtime(join(session.dir, f))));
  if (newest > 0 && Date.now() - newest > STALE_MS) {
    clearActive();
    process.stdout.write(JSON.stringify({ systemMessage: 'render-doctor:cleared stale .react-perf/ACTIVE from an earlier session.' }));
    process.exit(0);
  }
}
const guidance = {
  'no-change': 'The last change did not measurably help: revert it (speculative memoization is clutter) and try the next hypothesis.',
  regressed: 'The last change made performance worse: revert it.',
  inconclusive: 'The last change moved a metric but not significantly: re-measure BOTH sides with --runs 10, then compare again.',
  invalid: 'The comparison is invalid (page errors, a broken measurement or a setup mismatch): fix the cause, re-measure, and compare again.',
  'behavior-changed': 'The last change alters what the user sees, so it is not a performance fix: make it keep the visible output (or revert it), re-measure and compare again. Only if the user asked for that visible change, run compare.mjs again with --allow-behavior-change and tell them what changed.',
};
// The visible differences a verdict lists ("after toggle-theme: 33 visible texts: color … → …").
const visibleChanges = (v, max = 3) => {
  const list = Array.isArray(v.behavior?.differences) ? v.behavior.differences.filter((d) => d && typeof d.message === 'string') : [];
  const lines = list.slice(0, max).map((d) => `after ${d.step}: ${d.message}`);
  return lines.length ? lines.join(' | ') + (list.length > max ? ` | and ${list.length - max} more` : '') : '';
};

// Returns why the session is not proven, or null when it is.
function unproven() {
  const { dir } = session;
  if (session.symlinked)
    return '.react-perf is a symlink, which the render-doctor hooks do not follow, so edits are not tracked. Replace it with a real folder.';
  if (!existsSync(join(dir, 'before.json')))
    return 'A render-doctor session is active but there is no baseline. Run measure.mjs to create .react-perf/before.json before changing code.';

  const verdictPath = join(dir, 'verdict.json');
  if (!existsSync(verdictPath) || mtime(verdictPath) < mtime(join(dir, 'ACTIVE')))
    return 'Performance changes are not proven yet. Re-measure (.react-perf/after.json) and run compare.mjs before finishing.';
  let v = null;
  try { v = JSON.parse(readFileSync(verdictPath, 'utf8')); } catch { /* handled below */ }
  if (!v || typeof v !== 'object' || typeof v.verdict !== 'string')
    return '.react-perf/verdict.json is unreadable. Re-run compare.mjs to produce a valid verdict.';

  const afterPath = typeof v.after === 'string' ? resolve(session.root, v.after) : join(dir, 'after.json');
  if (!existsSync(afterPath))
    return `The after report the verdict refers to (${v.after || 'after.json'}) is missing. Re-measure and re-run compare.mjs.`;
  if (Array.isArray(v.mismatches) && v.mismatches.length)
    return `The verdict compares different setups (${v.mismatches.join('; ')}; --allow-mismatch), so it proves nothing. Re-measure with the same setup and compare again.`;
  if (v.sameCodeCheck === 'identical')
    return 'The verdict compares two measurements of identical code (--allow-mismatch), so it shows noise, not a change. Make sure the dev server reloaded your edit, re-measure and compare again.';

  // Edits after the measurement invalidate it (recorded by the PostToolUse hook).
  const lastEditPath = join(dir, 'last-edit.json');
  const lastEdit = mtime(lastEditPath);
  if (lastEdit && (lastEdit > mtime(verdictPath) || lastEdit > mtime(afterPath))) {
    let file = 'a source file';
    try { file = JSON.parse(readFileSync(lastEditPath, 'utf8')).file || file; } catch { /* name is cosmetic */ }
    return `${file} was edited after the last measurement. Re-measure (after.json) and re-run compare.mjs so the verdict covers the final code.`;
  }
  if (v.verdict !== 'improved') {
    const seen = v.verdict === 'behavior-changed' ? visibleChanges(v) : '';
    return `Last verdict is "${v.verdict}"${seen ? ` (${seen})` : ''}. ${guidance[v.verdict] || 'Re-measure and compare again.'}`;
  }
  // compare.mjs never writes IMPROVED over a visible change that was not declared intended.
  if (v.behavior?.status === 'changed' && v.behavior.allowed !== true)
    return `The verdict lists a change in what the user sees (${visibleChanges(v) || 'behavior.differences'}) that was not accepted with --allow-behavior-change. ${guidance['behavior-changed']}`;
  // Proven. What the user still has to know about the proof:
  if (v.behavior?.status === 'changed')
    notice = `render-doctor:the verdict is IMPROVED, but the change also alters what the user sees (accepted with --allow-behavior-change): ${visibleChanges(v) || 'see .react-perf/verdict.json'}. Check that this is intended.`;
  else if (v.behavior?.status === 'skipped')
    notice = `render-doctor:the verdict is IMPROVED, but nothing checked that the page still shows the same (visible-behavior check skipped: ${v.behavior.reason || 'no snapshots'}).`;
  return null;
}

let notice = null;
const reason = unproven();
if (!reason) {
  if (notice) process.stdout.write(JSON.stringify({ systemMessage: notice }));
  process.exit(0);
}
if (input.stop_hook_active) {
  // Claude already continued once because of this hook: never block twice in a row (no loops),
  // clear ACTIVE so future turns are not stuck, and tell the user the work ends unproven.
  const cleared = clearActive();
  process.stdout.write(JSON.stringify({ systemMessage: `render-doctor:finished without a fresh IMPROVED verdict${cleared ? ' (cleared .react-perf/ACTIVE)' : ''}. ${reason}` }));
  process.exit(0);
}
process.stdout.write(JSON.stringify({ decision: 'block', reason: `${reason} If the session is finished or abandoned (all unproven changes reverted), remove .react-perf/ACTIVE.` }));
