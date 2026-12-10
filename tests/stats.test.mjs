import { test } from 'node:test';
import assert from 'node:assert/strict';
import { median, mad, mannWhitney, hodgesLehmann } from '../skills/fix-rerenders/scripts/lib/stats.mjs';

test('median handles odd, even and empty samples', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), 0);
});

test('mad is the median absolute deviation', () => {
  assert.equal(mad([1, 2, 3, 4, 100]), 1);
});

test('exact Mann-Whitney: fully separated 5 vs 5 gives the minimum two-sided p = 2/252', () => {
  const { p } = mannWhitney([10, 11, 12, 13, 14], [1, 2, 3, 4, 5]);
  assert.ok(Math.abs(p - 2 / 252) < 1e-9, `p=${p}`);
});

test('exact Mann-Whitney: one swapped pair gives p = 4/252', () => {
  const { p } = mannWhitney([5.5, 11, 12, 13, 14], [1, 2, 3, 4, 6]);
  assert.ok(Math.abs(p - 4 / 252) < 1e-9, `p=${p}`);
});

test('Mann-Whitney: identical samples give p = 1', () => {
  assert.equal(mannWhitney([3, 3, 3], [3, 3, 3]).p, 1);
});

test('Mann-Whitney: large samples use the normal approximation and still detect a shift', () => {
  const a = Array.from({ length: 40 }, (_, i) => 100 + (i % 7));
  const b = Array.from({ length: 40 }, (_, i) => 90 + (i % 7));
  const { p } = mannWhitney(a, b);
  assert.ok(p < 0.001, `p=${p}`);
});

test('Hodges-Lehmann shift estimate is the median of pairwise differences (after - before)', () => {
  assert.equal(hodgesLehmann([10, 11, 12], [5, 6, 7]), -5);
  assert.equal(hodgesLehmann([1, 2], [1, 2]), 0);
});
