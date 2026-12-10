// How much render timings moved between two reports for reasons other than the code change,
// read from the reports themselves.
//
// Before and after are measured minutes apart. On real apps identical code measured 6–13% more
// or less React render time the second time, every run apart from the first block's, while the
// fixed workload both reports time (calibrationMs) stayed flat: the gate called that IMPROVED
// or REGRESSED. But a change touches a few components and leaves the rest alone, and the rest
// is a control group: a component that rendered exactly as often before and after did the same
// work, so the ratio of its render time is the drift.
//
// The estimate is the median of those ratios weighted by render time, because the metric it
// corrects is a sum of render times (on one real app the plain median said 8% where the total
// had moved 11%). No component weighs more than a tenth of the total: a fix that makes one
// heavy component faster without changing how often it renders (F5) must not be read as drift.
//
// A tenth each is only possible with more than ten components. With ten or fewer (five is the
// minimum) the nearest thing to it is an equal share, so every control weighs the same and the
// estimate is the plain median: one heavy component still cannot decide it. The result says
// which it was (`weighting`: 'time' or 'equal'). Before, the cap was found by repeating a
// formula that, for these sizes, only shrank towards zero, and the plain median came out of
// that by accident.
import { round } from './stats.mjs';

const MIN_MS = 0.5; // below this a component's time is timer noise
const MIN_CONTROLS = 5;
const MAX_SHARE = 0.1; // of the controls' render time, per component

// Renders and render time per component name (a site can move when lines are edited).
function byName(components) {
  const out = new Map();
  for (const c of components || []) {
    const x = out.get(c.name) || { renders: 0, selfMs: 0 };
    x.renders += c.renders || 0; x.selfMs += c.selfMs || 0;
    out.set(c.name, x);
  }
  return out;
}

// { ratio, pct, components } — pct > 0: unchanged components rendered slower in `after`.
// Null when fewer than five components qualify (a tiny app, or a change that touched them all).
export function controlDrift(before, after) {
  const b = byName(before), a = byName(after);
  const controls = [];
  for (const [name, x] of b) {
    const y = a.get(name);
    if (!y || x.selfMs < MIN_MS || y.selfMs < MIN_MS) continue;
    if (Math.abs(x.renders - y.renders) > Math.max(0.5, 0.005 * x.renders)) continue; // rendered more or less often: not a control
    controls.push({ ratio: y.selfMs / x.selfMs, ms: x.selfMs });
  }
  if (controls.length < MIN_CONTROLS) return null;
  const cap = weightCap(controls.map((c) => c.ms));
  const weight = (c) => (cap === null ? 1 : Math.min(c.ms, cap));
  const half = controls.reduce((t, c) => t + weight(c), 0) / 2;
  controls.sort((p, q) => p.ratio - q.ratio);
  let seen = 0, ratio = controls[controls.length - 1].ratio;
  for (const c of controls) { seen += weight(c); if (seen >= half) { ratio = c.ratio; break; } }
  return { ratio: round(ratio, 4), pct: round((ratio - 1) * 100, 1), components: controls.length, weighting: cap === null ? 'equal' : 'time' };
}

// The largest render time a control may weigh with, so that none exceeds `share` of the capped
// total: cap = share × Σ min(ms, cap). With the k heaviest capped that is
// cap = share × (sum of the others) / (1 − share × k); the smallest k that is consistent (the k
// heaviest at or above the cap, the next one at or below it) gives the largest such cap.
// Null when the only solution caps every component to the lightest one or lower, which happens
// with 1 / share components or fewer: then they can only weigh equally.
export function weightCap(times, share = MAX_SHARE) {
  const ms = [...times].sort((a, b) => b - a);
  if (ms.length <= Math.round(1 / share)) return null; // an equal share is already at or above `share`
  let rest = ms.reduce((t, x) => t + x, 0);
  for (let k = 0; k < ms.length && share * k < 1; k++) {
    const cap = (share * rest) / (1 - share * k);
    if ((k === 0 || ms[k - 1] >= cap) && ms[k] <= cap) return cap > ms[ms.length - 1] * (1 + 1e-9) ? cap : null;
    rest -= ms[k];
  }
  return null;
}
