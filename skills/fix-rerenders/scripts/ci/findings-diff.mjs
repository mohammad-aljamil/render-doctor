// Which findings a change introduced, resolved or made worse: the runtime counterpart of a
// linter's "issues introduced by this PR". Input is diagnose.mjs's findings.json of both sides
// and, when available, the two reports (they hold the exact render counts used to tell a real
// difference from a finding that merely crossed a reporting threshold).
//
// Matching. A finding is the same on both sides when fix id, symptom, component and hook agree
// and it sits in the same file; lines may move (the nearest line wins when a component has the
// same finding at several places). A second pass pairs what is left by component and kind when
// the fix ids overlap: "F4+F1" that became "F4" is one finding with one cause gone, not a
// resolved finding and a new one.
//
// Trust. A PR comment that blames a change for the runner's load is worse than none, so a
// difference needs evidence of the kind the gate itself accepts:
//  - Render counts (how often a component rendered, how many of those were avoidable) are exact:
//    more than 5% apart is a difference.
//  - The renders in the commits a component scheduled (root causes) depend on how React batched
//    the updates, which moves with load: measured on identical code they differed by 21%. They
//    need 35%.
//  - Time is admitted only when the gate found React render time significantly changed in that
//    direction (beyond the drift it measured), and then with a 25% margin on top of that drift.
//    Identical code on a busy machine showed single findings 60% slower.
// An unpaired finding whose component did the same work on the other side only crossed one of
// diagnose.mjs's thresholds: it is reported as within noise, never as introduced or resolved.

const COUNT_TOLERANCE = 0.05; // compare.mjs --min-effect, for counts
const SCHEDULED_TOLERANCE = 0.35;
const TIME_TOLERANCE = 0.25;
const MIN_TIME_MS = 2;
// Not attributed to a change, only counted: findings about the page load (the gate judges the
// journey after it), the project-level compiler hint, and findings read from browser timings
// alone (the slow interaction, long scripts) — those cross their thresholds with the runner's
// load, and no render count can confirm them.
const LEFT_OUT_KINDS = new Set(['interaction', 'load-only', 'systemic']);
const LEFT_OUT_SYMPTOMS = new Set(['slow-interaction', 'long-script']);
const leftOut = (f) => LEFT_OUT_KINDS.has(f.kind) || LEFT_OUT_SYMPTOMS.has(f.symptom);

const SYMPTOM_TEXT = {
  'state-too-high': 'state lives too high: every update re-renders the subtree below it',
  'store-subscription-broad': 'store subscription is too broad: every store update re-renders the subtree',
  'equal-value-update': 'state is set to a new object with the same content',
  'memo-defeated-unstable-props': 'memo is defeated: props are new references with equal values',
  'unstable-props': 'props are new references with equal values',
  'context-value-unstable': 'context value is a new object with identical content',
  'wasted-parent-render': 're-renders with unchanged props because its parent re-rendered',
  'remount-unstable-key': 'unmounted and mounted again with the same data (unstable key)',
  'component-defined-in-render': 'defined inside another component, so it remounts on every render',
  'cascading-update': 'setState in an effect forces an extra render pass',
  'unstable-hook-deps': 'hook re-runs because a dependency is a new reference with the same value',
  'context-broad-consumers': 'many consumers re-render whenever the context changes',
  'expensive-render': 'expensive render body',
  'large-list': 'large list rendered in full',
  'slow-interaction': 'slow interaction',
  'long-script': 'long script outside React',
  'systemic-memoization': 'many avoidable re-renders and no React Compiler',
};

// 'src/App.jsx:42' → { file, line }. The dev server's origin is dropped (it is not part of where
// the code is) and so is the "(bundle position)" mark; anything without a line keeps its text.
export function parseLocation(loc) {
  if (typeof loc !== 'string' || !loc || loc === '?') return { file: null, line: null };
  const s = loc.replace(/\s*\[https?:\/\/[^\]]*\]/g, '').replace(/https?:\/\/[^/\s]+/g, '').replace(/\s*\(bundle position\)\s*$/, '').trim();
  const m = s.match(/^(.*?):(\d+)(?::\d+)?$/);
  return m ? { file: m[1], line: +m[2] } : { file: s || null, line: null };
}

const fixIds = (f) => String(f.fix || '').split('+').filter(Boolean);
const stripLines = (s) => String(s).replace(/:\d+(?::\d+)?/g, '');
// What tells two findings of one component apart: the hook they are about (its label names the
// call; line numbers are dropped so an edit above it does not make it another hook).
function detailOf(f) {
  if (f.hook?.label) return stripLines(f.hook.label);
  if (Array.isArray(f.hooks) && f.hooks.length) return f.hooks.map((h) => stripLines(h?.label ?? `#${h?.i}`)).sort().join(',');
  if (f.symptom === 'context-broad-consumers' && f.context) return `context:${f.context}`;
  if (f.step) return `step:${f.step}`;
  return '';
}

// One line a reviewer can act on, from the structured fields (evidence texts are long).
export function describeCause(f) {
  const text = (symptom) => SYMPTOM_TEXT[symptom] || String(symptom || 'unknown cause').replace(/-/g, ' ');
  const symptoms = Array.isArray(f.causes) && f.causes.length ? [...new Set(f.causes.map((c) => c.symptom))] : [f.symptom];
  const parts = symptoms.map((s) => {
    let t = text(s);
    if (/unstable-props/.test(s) && Array.isArray(f.props) && f.props.length) t += ` (${f.props.slice(0, 4).map((p) => `\`${p}\``).join(', ')})`;
    if (/^context-/.test(s) && f.context) t += ` (\`${f.context}\`)`;
    return t;
  });
  const hook = f.hook?.label || f.hooks?.[0]?.label;
  // "useMemo `{ min, max }` in Stats at src/App.jsx:21" → the call alone: component and place have their own columns.
  if (hook) parts[0] += `: ${String(hook).replace(/\s+in\s+\S+\s+at\s+\S+$/, '').replace(/\s+at\s+\S+$/, '')}`;
  return parts.join('; ');
}

function normalize(findings) {
  return (Array.isArray(findings) ? findings : []).filter((f) => f && typeof f === 'object' && !f.duplicateOf).map((f, order) => {
    const { file, line } = parseLocation(f.location);
    return { f, order, file, line, fixes: fixIds(f), detail: detailOf(f), paired: null };
  });
}

// Greedy nearest match inside each group: same file first, then the smallest line distance.
function pairUp(as, bs, keyOf, allowed = () => true) {
  const groups = new Map();
  const slot = (k) => groups.get(k) || groups.set(k, { a: [], b: [] }).get(k);
  for (const a of as) if (!a.paired) slot(keyOf(a)).a.push(a);
  for (const b of bs) if (!b.paired) slot(keyOf(b)).b.push(b);
  for (const g of groups.values()) {
    const candidates = [];
    for (const a of g.a) for (const b of g.b) {
      if (!allowed(a, b)) continue;
      candidates.push({ a, b, cost: (a.file === b.file ? 0 : 1e6) + Math.abs((a.line ?? 0) - (b.line ?? 0)) });
    }
    candidates.sort((x, y) => x.cost - y.cost);
    for (const { a, b } of candidates) if (!a.paired && !b.paired) { a.paired = b; b.paired = a; }
  }
}

// Per-run numbers of every component of one side, by name (a component created at several
// places is one component here: sites move with an edit, the name does not).
function indexSide(side) {
  const comps = new Map();
  for (const c of side?.report?.components || []) {
    if (!c?.name) continue;
    const x = comps.get(c.name) || comps.set(c.name, { renders: 0, selfMs: 0, scheduled: null }).get(c.name);
    x.renders += c.renders || 0; x.selfMs += c.selfMs || 0;
    // Renders in the commits this component scheduled: what a root-cause finding is about.
    const scheduled = c.triggerAvoidablePerRun ?? c.triggerRendersPerRun;
    if (Number.isFinite(scheduled)) x.scheduled = (x.scheduled || 0) + scheduled;
  }
  const rr = side?.renderReport || side?.findings?.renderReport || null;
  const avoidable = new Map();
  for (const c of rr?.components || []) if (c?.name) avoidable.set(c.name, (avoidable.get(c.name) || 0) + (c.avoidable || 0));
  // The render report lists its top components: only a complete list proves "none" for the rest.
  const complete = !!rr && Array.isArray(rr.components) && rr.components.length >= (rr.componentCount ?? Infinity);
  return { comps, avoidable, complete, hasReport: comps.size > 0 };
}

// The count behind a finding on one side, with the tolerance that count deserves, or null when
// the reports do not hold one.
function countOf(f, idx) {
  const name = f.component;
  if (!name) return null;
  if (f.kind === 'root-cause') {
    const v = idx.comps.get(name)?.scheduled;
    return Number.isFinite(v) ? { value: v, what: 'renders scheduled', tol: SCHEDULED_TOLERANCE, min: 10 } : null;
  }
  if (f.kind === 'avoidable-renders') {
    const v = idx.avoidable.get(name) ?? (idx.complete && idx.comps.has(name) ? 0 : undefined);
    return Number.isFinite(v) ? { value: v, what: 'avoidable renders', tol: COUNT_TOLERANCE, min: 1 } : null;
  }
  if (f.kind === 'cost') {
    const c = idx.comps.get(name);
    return c ? { value: c.renders, what: 'renders', tol: COUNT_TOLERANCE, min: 1 } : null;
  }
  return null;
}

const near = (x, y, tol) => Math.abs(x - y) <= tol * Math.max(Math.abs(x), Math.abs(y));
const apart = (a, b) => Math.abs(a.value - b.value) >= a.min && !near(a.value, b.value, a.tol);

// A finding only one side has: did the component do the same work on the other side? Then the
// finding crossed a threshold (1 ms per render, 10 avoidable renders…), the change did not cause
// it. Said only on evidence: the component rendered as often on both sides, and what the finding
// measures is the same too — its own count, or for a cost its render time (which also counts as
// the same when the gate saw no change in React render time: `timeMoved` false). A finding
// without such a count (a hook that re-runs, a count of zero) is never called noise.
function crossedThreshold(f, here, there, timeTol, timeMoved) {
  const a = f.component ? here.comps.get(f.component) : null, b = f.component ? there.comps.get(f.component) : null;
  if (!a || !b || !near(a.renders, b.renders, COUNT_TOLERANCE)) return false;
  if (f.kind === 'cost') return !timeMoved || near(a.selfMs, b.selfMs, timeTol);
  const ca = countOf(f, here), cb = countOf(f, there);
  return !!ca && ca.value > 0 && !!cb && !apart(ca, cb);
}

const pick = (v) => (Number.isFinite(v) ? v : null);

/**
 * @param {{ findings: object, report?: object, renderReport?: object }} base  findings.json (and report.json) of the base
 * @param {{ findings: object, report?: object, renderReport?: object }} head  the same of the head
 * @param {{ verdict?: object }} [opts] compare.mjs's verdict: time counts only where it found React
 *   render time changed, beyond the drift it measured. Without a verdict, time is taken as measured.
 */
export function diffFindings(base, head, { verdict = null } = {}) {
  const A = normalize(base?.findings?.findings), B = normalize(head?.findings?.findings);
  const ia = indexSide(base), ib = indexSide(head);
  // The larger movement the gate saw in each direction (machine drift, unchanged components).
  const moves = [verdict?.machineDrift?.pct, verdict?.controlDrift?.pct].filter(Number.isFinite).map((p) => p / 100);
  const slowerBy = Math.max(0, ...moves), fasterBy = Math.max(0, ...moves.map((x) => -x));
  const reactTime = ['interactionSelfMs', 'reactSelfMs'].map((k) => (verdict?.metrics || []).find((m) => m.metric === k)?.status);
  const slower = !verdict || reactTime.includes('worse'), faster = !verdict || reactTime.includes('better');

  const judged = (xs) => xs.filter((x) => !leftOut(x.f));
  const a = judged(A), b = judged(B);
  pairUp(a, b, (x) => [x.f.fix, x.f.symptom, x.f.component ?? `@${x.file}`, x.detail].join('|'));
  pairUp(a, b, (x) => [x.f.kind, x.f.component, x.detail].join('|'), (x, y) => !!x.f.component && x.fixes.some((id) => y.fixes.includes(id)));

  const entry = (status, x, y, extra = {}) => {
    const shown = y || x; // the head side is what the reader can open; a resolved finding only has a base side
    const cb = x ? countOf(x.f, ia) : null, ch = y ? countOf(y.f, ib) : null;
    return {
      status, fix: shown.f.fix, symptom: shown.f.symptom, kind: shown.f.kind, component: shown.f.component ?? null,
      location: shown.f.location ?? null, definedAt: shown.f.definedAt ?? null,
      scope: shown.f.scope || (shown.f.thirdParty ? 'third-party' : shown.f.sharedPackage ? 'shared-package' : 'app'),
      cause: describeCause(shown.f),
      impactMs: { base: x ? pick(x.f.impactMs) : null, head: y ? pick(y.f.impactMs) : null },
      count: cb || ch ? { base: cb?.value ?? null, head: ch?.value ?? null, what: (ch || cb).what } : null,
      baseId: x?.f.id ?? null, headId: y?.f.id ?? null, ...extra,
    };
  };

  const out = { new: [], worse: [], resolved: [], better: [], unchanged: [], withinNoise: [] };
  for (const y of b) {
    const x = y.paired;
    if (!x) {
      if (crossedThreshold(y.f, ib, ia, TIME_TOLERANCE + slowerBy, slower)) out.withinNoise.push(entry('within-noise', null, y, { side: 'head' }));
      else out.new.push(entry('new', null, y));
      continue;
    }
    const added = y.fixes.filter((id) => !x.fixes.includes(id)), removed = x.fixes.filter((id) => !y.fixes.includes(id));
    const cb = countOf(x.f, ia), ch = countOf(y.f, ib);
    const mb = pick(x.f.impactMs), mh = pick(y.f.impactMs);
    let status = 'unchanged', basis = null;
    if (cb && ch && apart(cb, ch)) {
      status = ch.value > cb.value ? 'worse' : 'better'; basis = 'count';
    } else if ((!cb || !ch || y.f.kind === 'cost') && mb !== null && mh !== null && Math.abs(mh - mb) >= MIN_TIME_MS) {
      // No count, or a cost finding (its count is how often it renders; the cost per render is time).
      if (slower && mh > mb * (1 + TIME_TOLERANCE + slowerBy)) { status = 'worse'; basis = 'time'; }
      else if (faster && mh < mb * (1 - TIME_TOLERANCE - fasterBy)) { status = 'better'; basis = 'time'; }
    }
    // A cause that was not there before outweighs a count that fell; one that is gone is progress.
    if (added.length) { status = 'worse'; basis = 'cause'; } else if (removed.length && status === 'unchanged') { status = 'better'; basis = 'cause'; }
    out[status].push(entry(status, x, y, { basis, ...(added.length ? { addedFixes: added } : {}), ...(removed.length ? { removedFixes: removed } : {}) }));
  }
  for (const x of a) {
    if (x.paired) continue;
    if (crossedThreshold(x.f, ia, ib, TIME_TOLERANCE + fasterBy, faster)) out.withinNoise.push(entry('within-noise', x, null, { side: 'base' }));
    else out.resolved.push(entry('resolved', x, null));
  }
  return {
    ...out,
    leftOut: { base: A.length - a.length, head: B.length - b.length },
    totals: { base: a.length, head: b.length },
    countsAvailable: ia.hasReport && ib.hasReport,
  };
}
