// When the scenario may start (lib/ready.mjs): a page on which React has not committed yet is
// never "ready", however quiet it looks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitUntilReady, readyTimeouts, QUIET_MS } from '../skills/fix-rerenders/scripts/lib/ready.mjs';

// `timeline(t)` is the commit count at time t; the clock moves only when the wait sleeps.
function page(timeline) {
  let t = 0;
  return { commits: async () => timeline(t), sleep: async (ms) => { t += ms; }, now: () => t };
}
const wait = (timeline, over = {}) => waitUntilReady({ ...page(timeline), firstCommitMs: 20000, quietTimeoutMs: 6000, ...over });

test('ready: React committed and then made no commit for the quiet window', async () => {
  const r = await wait((t) => (t < 300 ? 0 : t < 600 ? 2 : 5)); // mounts at 300 ms, a lazy chunk renders at 600 ms
  assert.equal(r.state, 'ready');
  assert.equal(r.firstCommitMs, 300);
  assert.equal(r.waitedMs >= 600 + QUIET_MS && r.waitedMs < 600 + QUIET_MS + 150, true, `quiet is counted from the last commit (waited ${r.waitedMs} ms)`);
});

test('zero commits are never "ready": a page that has not hydrated yet is not quiet, it has not started', async () => {
  const r = await wait(() => 0, { firstCommitMs: 6000 });
  assert.equal(r.state, 'no-commit');
  assert.equal(r.firstCommitMs, null);
  assert.equal(r.waitedMs >= 6000 && r.waitedMs < 6200, true, `waited the whole first-commit timeout (${r.waitedMs} ms)`);
});

test('a hydration that starts after 6 s is waited for (the old fixed timeout started the scenario before it)', async () => {
  const r = await wait((t) => (t < 9000 ? 0 : t < 11000 ? 1 + Math.floor((t - 9000) / 100) : 21));
  assert.equal(r.state, 'ready');
  assert.equal(r.firstCommitMs, 9000);
  assert.equal(r.waitedMs >= 11000 + QUIET_MS, true);
});

test('busy: React committed but never went quiet (an animation, a poll); the scenario starts after the quiet timeout', async () => {
  const r = await wait((t) => 1 + Math.floor(t / 100), { quietTimeoutMs: 6000 });
  assert.equal(r.state, 'busy');
  assert.equal(r.firstCommitMs, 0);
  assert.equal(r.waitedMs >= 6000 && r.waitedMs < 6200, true);
});

test('--ready-timeout 0: no wait at all for a page whose React is mounted by the scenario', async () => {
  const r = await wait(() => 0, { firstCommitMs: 0 });
  assert.deepEqual(r, { state: 'no-commit', firstCommitMs: null, waitedMs: 0 });
});

test('the timeouts grow with the CPU throttle and --ready-timeout overrides the first-commit wait', () => {
  assert.deepEqual(readyTimeouts(4), { firstCommitMs: 20000, quietTimeoutMs: 6000, quietMs: QUIET_MS });
  assert.deepEqual(readyTimeouts(1), { firstCommitMs: 10000, quietTimeoutMs: 6000, quietMs: QUIET_MS });
  assert.deepEqual(readyTimeouts(6), { firstCommitMs: 30000, quietTimeoutMs: 9000, quietMs: QUIET_MS });
  assert.equal(readyTimeouts(4, 45000).firstCommitMs, 45000);
  assert.equal(readyTimeouts(4, 0).firstCommitMs, 0);
});
