// Small, dependency-free statistics used to decide whether a change is real.
export const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Median absolute deviation (robust noise estimate).
export const mad = (xs) => {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
};

export const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

// Hodges–Lehmann estimate of the shift from `before` to `after`: the median of
// all pairwise differences (after_j - before_i). It is the effect size that
// matches the Mann–Whitney test and is robust to outlier runs.
export function hodgesLehmann(before, after) {
  const diffs = [];
  for (const b of before) for (const a of after) diffs.push(a - b);
  return median(diffs);
}

function ranksOf(values) {
  const idx = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(values.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[idx[k][1]] = r;
    i = j + 1;
  }
  return ranks;
}

function* combinations(n, k, start = 0, acc = []) {
  if (acc.length === k) { yield acc; return; }
  for (let i = start; i <= n - (k - acc.length); i++) {
    acc.push(i); yield* combinations(n, k, i + 1, acc); acc.pop();
  }
}

function binom(n, k) { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; }

// Two-sided Mann-Whitney U test. Exact (permutation over ranks) for small
// samples, normal approximation with tie correction otherwise.
export function mannWhitney(a, b) {
  const n1 = a.length, n2 = b.length;
  if (!n1 || !n2) return { p: 1, u: 0 };
  const all = [...a, ...b];
  const ranks = ranksOf(all);
  const r1 = ranks.slice(0, n1).reduce((s, r) => s + r, 0);
  const u1 = r1 - (n1 * (n1 + 1)) / 2;
  const mu = (n1 * n2) / 2;
  const obs = Math.abs(u1 - mu);
  if (all.every((v) => v === all[0])) return { p: 1, u: u1 };
  if (binom(n1 + n2, n1) <= 200000) {
    let extreme = 0, total = 0;
    for (const c of combinations(n1 + n2, n1)) {
      let r = 0; for (const i of c) r += ranks[i];
      const u = r - (n1 * (n1 + 1)) / 2;
      if (Math.abs(u - mu) >= obs - 1e-9) extreme++;
      total++;
    }
    return { p: extreme / total, u: u1 };
  }
  const counts = {}; all.forEach((v) => (counts[v] = (counts[v] || 0) + 1));
  const n = n1 + n2;
  const tie = Object.values(counts).reduce((s, t) => s + (t ** 3 - t), 0);
  const sigma = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tie / (n * (n - 1))));
  const z = (obs - 0.5) / (sigma || 1);
  const p = 2 * (1 - normCdf(z));
  return { p: Math.min(1, p), u: u1 };
}

function normCdf(z) {
  // Abramowitz-Stegun approximation
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}
