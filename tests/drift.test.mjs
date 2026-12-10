// Drift between two reports, read from the components that rendered equally often in both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlDrift, weightCap } from '../skills/fix-rerenders/scripts/lib/drift.mjs';

const c = (name, renders, selfMs) => ({ name, renders, selfMs });
const many = (n, ms = 4) => Array.from({ length: n }, (_, i) => c('C' + i, 10, ms));
const scaled = (comps, f) => comps.map((x) => ({ ...x, selfMs: x.selfMs * f }));

test('the same work in the same time is no drift', () => {
  assert.deepEqual(controlDrift(many(8), many(8)), { ratio: 1, pct: 0, components: 8, weighting: 'equal' });
});

test('every unchanged component 10% slower is 10% drift', () => {
  assert.deepEqual(controlDrift(many(8), scaled(many(8), 1.1)), { ratio: 1.1, pct: 10, components: 8, weighting: 'equal' });
});

test('a component that renders more or less often is not a control', () => {
  const before = [...many(6), c('List', 100, 50)];
  const after = [...many(6), c('List', 10, 5)];
  assert.equal(controlDrift(before, after).components, 6);
});

test('the estimate is weighted by render time: heavy components say more about a sum of times than light ones', () => {
  // Measured on a real app: most components 3% slower, the few heavy ones 12%: the total moved 11%.
  const before = [...many(20, 1), ...Array.from({ length: 12 }, (_, i) => c('Heavy' + i, 50, 40))];
  const after = [...scaled(many(20, 1), 1.03), ...Array.from({ length: 12 }, (_, i) => c('Heavy' + i, 50, 44.8))];
  assert.equal(controlDrift(before, after).pct, 12);
});

test('one dominant component that got much faster is a fix, not drift (no component weighs more than a tenth)', () => {
  const before = [...many(10), c('Stats', 13, 400)];
  const after = [...many(10), c('Stats', 13, 12)];
  assert.equal(controlDrift(before, after).pct, 0);
});

test('components are matched by name: a location that moved with the edit is the same component', () => {
  const before = many(6).map((x, i) => ({ ...x, key: x.name + '|src/App.jsx:' + i }));
  const after = scaled(many(6), 1.2).map((x, i) => ({ ...x, key: x.name + '|src/App.jsx:' + (i + 9) }));
  assert.equal(controlDrift(before, after).pct, 20);
});

test('too few controls, or only components too cheap to time, give no estimate', () => {
  assert.equal(controlDrift(many(4), many(4)), null);
  assert.equal(controlDrift(many(8, 0.2), many(8, 0.2)), null);
  assert.equal(controlDrift([], []), null);
  assert.equal(controlDrift(undefined, undefined), null);
});

// ---------- how much each control weighs ----------
const plainMedianPct = (before, after) => {
  const r = before.map((x, i) => after[i].selfMs / x.selfMs).sort((a, b) => a - b);
  return Math.round((r[Math.ceil(r.length / 2) - 1] - 1) * 1000) / 10; // the lower median, as the weighted one takes it
};

test('ten or fewer controls weigh equally: a tenth each is not possible, and the result says so', () => {
  for (let n = 5; n <= 10; n++) {
    // Different render times and different drifts, the heaviest one much faster (a fix, not drift).
    const before = Array.from({ length: n }, (_, i) => c('C' + i, 10, i === 0 ? 500 : 2 + i));
    const after = before.map((x, i) => ({ ...x, selfMs: x.selfMs * (i === 0 ? 0.2 : 1 + i / 100) }));
    const d = controlDrift(before, after);
    assert.equal(d.weighting, 'equal', `n=${n}`);
    assert.equal(d.components, n);
    assert.equal(d.pct, plainMedianPct(before, after), `n=${n}`);
    assert.ok(d.pct > 0, `n=${n}: the one heavy component that got faster did not decide (${d.pct})`);
  }
});

test('more than ten controls are weighted by render time, none above a tenth', () => {
  const before = [...many(10, 1), c('Heavy', 20, 50), c('Heavier', 20, 80), c('Heaviest', 20, 900)];
  // The light ones did not move, the three heavy ones are 20% slower: by time that is the drift.
  const after = before.map((x) => ({ ...x, selfMs: x.selfMs * (x.name.startsWith('Heav') ? 1.2 : 1) }));
  const d = controlDrift(before, after);
  assert.equal(d.weighting, 'time');
  assert.equal(d.pct, 0); // capped at a tenth each, three heavy components are 30%: the ten light ones still decide
  const fourHeavy = [...before, c('H4', 20, 70), c('H5', 20, 60), c('H6', 20, 65)];
  const d2 = controlDrift(fourHeavy, fourHeavy.map((x) => ({ ...x, selfMs: x.selfMs * (x.name.startsWith('H') ? 1.2 : 1) })));
  assert.equal(d2.pct, 20); // six heavy ones carry more than half of the time
});

test('weightCap: the cap is exact, and no component ends above its share', () => {
  // One dominant component among eleven: cap = 0.1 × 1000 / (1 − 0.1) = 111.1…
  const cap = weightCap([10000, ...Array(10).fill(100)]);
  assert.ok(Math.abs(cap - 1000 / 9) < 1e-9, String(cap));
  for (const times of [[10000, ...Array(10).fill(100)], [900, 80, 50, ...Array(10).fill(1)], Array.from({ length: 40 }, (_, i) => (i + 1) ** 2), [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5000, 4000, 3000]]) {
    const k = weightCap(times);
    const w = times.map((t) => Math.min(t, k));
    const total = w.reduce((a, b) => a + b, 0);
    assert.ok(k > Math.min(...times));
    assert.ok(Math.max(...w) / total <= 0.1 + 1e-9, `${times.length} components: ${Math.max(...w) / total}`);
    assert.ok(Math.abs(k - 0.1 * total) < 1e-6 || Math.max(...times) <= k, 'the cap is a tenth of the capped total, or nothing needed capping');
  }
  assert.ok(weightCap(Array(20).fill(3)) >= 3); // nothing to cap
  // Ten or fewer: no cap keeps everyone at a tenth.
  assert.equal(weightCap([500, 3, 4, 5, 6]), null);
  assert.equal(weightCap(Array(9).fill(4)), null);
  assert.equal(weightCap([10000, ...Array(9).fill(100)]), null);
  assert.equal(weightCap([]), null);
});

test('the estimate is never decided by a weight of zero', () => {
  // Five controls: the old cap shrank towards zero here. The middle ratio must come out, not the smallest.
  const before = [c('A', 5, 100), c('B', 5, 2), c('C', 5, 3), c('D', 5, 4), c('E', 5, 5)];
  const after = [c('A', 5, 50), c('B', 5, 2.2), c('C', 5, 3.3), c('D', 5, 4.4), c('E', 5, 5.5)];
  assert.deepEqual(controlDrift(before, after), { ratio: 1.1, pct: 10, components: 5, weighting: 'equal' });
});
