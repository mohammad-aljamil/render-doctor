// The render report: how many times components rendered, why, and how much of it was avoidable.
//
// The collector puts every render in exactly one bucket, per scenario step (collector/src.js,
// `why`). This module adds them up into what an agent needs before it reads the findings:
// a score, the causes by size, the steps, who scheduled the renders and which components
// re-rendered for nothing. Everything here is a count of renders. On a fixed demo it is the same
// in every run; on real apps timers, network and React's batching move it between runs, so the
// score is also computed per run (runScore) and its spread reported.
import { round } from './stats.mjs';
import { inLibrary, shortenLibPath } from './paths.mjs';

// bucket -> [avoidable (true), needed (false) or not judged (null), fix id, what it means]
export const RENDER_CAUSES = {
  parent: [true, 'F4', 'the parent re-rendered and passed identical props'],
  'unstable-props': [true, 'F1', 'props (or children) are new references with equal values'],
  'unstable-context': [true, 'F2', 'a context value is a new object with identical content'],
  'equal-state': [true, 'F16', 'state or a store value was set to a new object with equal content'],
  remount: [true, 'F12/F13', 'unmounted and mounted again with the same data'],
  state: [false, null, "the component's own state or store value changed"],
  props: [false, null, 'a prop really changed'],
  context: [false, null, 'a context value really changed'],
  children: [null, null, 'only `children` changed, and they differ or are too deep to compare: not judged, not in the score'],
  // A value is "equal" only when all of it could be read and compared with what it was when it
  // last rendered. What cannot be read is never called avoidable (collector/values.js).
  'unknown-props': [null, null, 'a prop is a new reference whose content cannot be compared (a function that may run during render, a class instance, getters, a large or deep object): not judged, not in the score'],
  'unknown-context': [null, null, 'a context value is a new object whose content cannot be compared: not judged, not in the score'],
  self: [false, null, 'the component updated itself (a deferred value, a Suspense retry, forceUpdate)'],
  mount: [false, null, 'first render of a new instance'],
};
export const avoidable = (bucket) => RENDER_CAUSES[bucket]?.[0] === true;
export const unjudged = (bucket) => RENDER_CAUSES[bucket]?.[0] === null;
const classOf = (bucket) => (avoidable(bucket) ? 'avoidable' : unjudged(bucket) ? 'unknown' : 'needed');
// A hook by the call the app makes: `[query, setQuery]`, or `useLocation()` for a hook inside a
// custom hook (its variable is a name inside the library, such as `value`).
const hookName = (h, k) => (h?.path?.length ? `use${String(h.path[0]).replace(/^use/, '')}()` : h?.variable ? `\`${h.variable}\`` : String(k ?? `hook #${h?.i}`).replace('hook#', 'hook #'));

// The score is the share of renders that were needed, 0–100. The bands are the ones react-doctor
// uses for its health score.
export const scoreLabel = (score) => (score >= 75 ? 'good' : score >= 50 ? 'needs work' : 'critical');
const scoreOf = (needed, total) => (total > 0 ? Math.floor((100 * needed) / total + 1e-9) : 100);

// The score of ONE run, from the collector's raw per-step buckets (dump().components[].byStep).
// Same definition as renderReport: interaction steps, or the load when there are none.
export function runScore(components) {
  const all = [...new Set((components || []).flatMap((c) => Object.keys(c.byStep || {})))];
  const journey = all.filter((s) => s !== 'load');
  const steps = new Set(journey.length ? journey : all);
  let total = 0, unknown = 0, wasted = 0;
  for (const c of components || []) for (const [st, b] of Object.entries(c.byStep || {})) {
    if (!steps.has(st)) continue;
    for (const [k, n] of Object.entries(b?.why || {})) { total += n; if (unjudged(k)) unknown += n; else if (avoidable(k)) wasted += n; }
  }
  return { score: scoreOf(total - unknown - wasted, total - unknown), avoidable: wasted, judged: total - unknown };
}

// Why a prop could not be compared (collector/values.js: unknownWhy), in words.
export const UNKNOWN_WHY = {
  function: 'a function created during render that may run while rendering: what it closes over cannot be seen',
  'function-deps': 'a memoized function whose dependencies cannot be compared',
  'bound-function': 'a bound or native function',
  instance: 'a class instance',
  'hidden-keys': 'non-enumerable or symbol keys',
  accessors: 'getters',
  large: 'too large to compare',
  deep: 'too deep to compare',
  ref: 'a new ref object',
  'react-type': 'a React type object',
  'set-of-objects': 'a Set of objects',
  'map-of-objects': 'a Map with object keys',
  throws: 'reading it throws',
  unseen: 'its previous value was never recorded',
};

const siteOf = (c) => (c.site ? `${shortenLibPath(c.site.file)}:${c.site.line}${c.site.mapped === false ? ' (bundle position)' : ''}` : '?');
const topKeys = (o, n = 3) => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);

// What exactly is unstable, for the bucket that wastes most of a component's renders, in the
// steps the report covers (a prop that is unstable only while the page loads is not named).
function detail(c, bucket, steps) {
  const inSteps = (field) => {
    const sum = {};
    for (const s of steps) for (const [k, n] of Object.entries(c.byStep?.[s]?.[field] || {})) sum[k] = (sum[k] || 0) + n;
    return sum;
  };
  if (bucket === 'unstable-props') {
    const props = topKeys(inSteps('unstableProps')).map((k) => (c.unstablePropKinds?.[k] ? `${k} (${c.unstablePropKinds[k]})` : k));
    return props.length ? `props [${props.join(', ')}]` : null;
  }
  if (bucket === 'unstable-context') { const names = topKeys(inSteps('unstableContexts')); return names.length ? names.join(', ') : null; }
  if (bucket === 'parent') return c.owner ? `${c.owner} re-rendered` : null;
  if (bucket === 'equal-state') {
    const hooks = (c.hooks || []).filter((h) => steps.some((s) => h.byStep?.[s]?.equalChangesPerRun > 0)).slice(0, 2).map((h) => hookName(h));
    return hooks.length ? hooks.join(', ') : null;
  }
  if (bucket === 'unknown-props' || bucket === 'unknown-context') {
    const props = topKeys(inSteps('unknownProps')).map((k) => (c.unknownPropKinds?.[k] ? `${k} (${UNKNOWN_WHY[c.unknownPropKinds[k]] || c.unknownPropKinds[k]})` : k));
    return props.length ? `[${props.join(', ')}]` : null;
  }
  if (bucket === 'remount') { const keys = (c.sampleKeys || []).filter((k) => k != null).slice(0, 2); return keys.length ? `keys ${keys.map((k) => JSON.stringify(k)).join(', ')}` : null; }
  return null;
}

// `step`: one scenario step; default: every step after the page load (the interactions).
export function renderReport(report, { step = null, top = 8 } = {}) {
  const comps = report?.components || [];
  if (!comps.some((c) => Object.values(c.byStep || {}).some((b) => b && b.why))) return null; // report from an older collector
  const known = report.steps?.length ? report.steps : [...new Set(comps.flatMap((c) => Object.keys(c.byStep || {})))];
  const journey = known.filter((s) => s !== 'load');
  const steps = step ? [step] : journey.length ? journey : known;
  const scope = step ? 'step' : journey.length ? 'interactions' : 'load';

  const causes = {}, causeMs = {}, stepRows = new Map(steps.map((s) => [s, { step: s, renders: 0, avoidable: 0, unknown: 0 }]));
  const rows = [], schedulers = [];
  const members = {}; // cause -> the components behind it
  for (const c of comps) {
    const own = {}, ownMs = {};
    for (const s of steps) {
      const b = c.byStep?.[s];
      if (!b || !b.why) continue;
      for (const [k, n] of Object.entries(b.why)) {
        own[k] = (own[k] || 0) + n; causes[k] = (causes[k] || 0) + n;
        const ms = b.whyMs?.[k] || 0;
        ownMs[k] = (ownMs[k] || 0) + ms; causeMs[k] = (causeMs[k] || 0) + ms;
        const row = stepRows.get(s);
        row.renders += n; if (avoidable(k)) row.avoidable += n; if (unjudged(k)) row.unknown += n;
      }
    }
    for (const [k, n] of Object.entries(own)) (members[k] ||= []).push({ name: c.name, location: siteOf(c), renders: round(n, 1) });
    const sum = (o, pick) => Object.entries(o).reduce((t, [k, v]) => t + (pick(k) ? v : 0), 0);
    const renders = sum(own, () => true);
    if (renders > 0) {
      const wasted = Object.entries(own).filter(([k]) => avoidable(k)).sort((a, b) => b[1] - a[1]);
      const lost = sum(own, avoidable);
      rows.push({
        name: c.name, location: siteOf(c), definedAt: c.definedAt ? `${shortenLibPath(c.definedAt.file)}:${c.definedAt.line}` : null,
        owner: c.owner || null, memo: !!c.memo,
        // Created by a library, or with no location and defined in one: not editable where it is reported.
        thirdParty: c.site ? c.site.lib === true || inLibrary(c.site.file) : inLibrary(c.definedAt?.file),
        renders: round(renders, 1), avoidable: round(lost, 1), ms: round(sum(ownMs, () => true), 1), avoidableMs: round(sum(ownMs, avoidable), 1),
        causes: Object.fromEntries(Object.entries(own).map(([k, v]) => [k, round(v, 1)])),
        // The causes that explain most of the waste, with what exactly is unstable.
        why: wasted.filter(([, n]) => n >= 0.1 * lost).slice(0, 2).map(([k, n]) => ({ cause: k, renders: round(n, 1), fix: RENDER_CAUSES[k][1], detail: detail(c, k, steps) })),
        // Renders that were not judged, and which props or context values could not be compared.
        unknown: round(sum(own, unjudged), 1), notCompared: own['unknown-props'] || own['unknown-context'] ? detail(c, 'unknown-props', steps) : null,
      });
    }
    const t = steps.reduce((acc, s) => {
      const x = c.triggerByStep?.[s];
      return x ? { commits: acc.commits + x.commits, renders: acc.renders + x.renders, ms: acc.ms + x.ms } : acc;
    }, { commits: 0, renders: 0, ms: 0 });
    if (t.commits > 0) {
      const hooks = [...new Set(Object.entries(c.stateHooks || {}).filter(([, h]) => steps.some((s) => h.steps?.[s]))
        .map(([k]) => hookName((c.hooks || []).find((x) => 'hook#' + x.i === k), k)))].slice(0, 3);
      schedulers.push({ name: c.name, location: siteOf(c), commits: round(t.commits, 1), renders: round(t.renders, 1), ms: round(t.ms, 1), state: hooks });
    }
  }

  const total = Object.values(causes).reduce((a, b) => a + b, 0);
  const unknown = Object.entries(causes).reduce((t, [k, n]) => t + (unjudged(k) ? n : 0), 0);
  const wasted = Object.entries(causes).reduce((t, [k, n]) => t + (avoidable(k) ? n : 0), 0);
  const ms = Object.values(causeMs).reduce((a, b) => a + b, 0);
  const wastedMs = Object.entries(causeMs).reduce((t, [k, n]) => t + (avoidable(k) ? n : 0), 0);
  // Of the renders that could be judged: the rest is reported next to the score, not hidden in it.
  const score = scoreOf(total - unknown - wasted, total - unknown);
  // The score of each run (measure.mjs): its spread is the noise a score difference has to beat.
  // Only for the whole journey; a single step has no per-run score.
  const raw = !step ? report.metrics?.renderScore?.samples : null;
  const sc = Array.isArray(raw) ? raw.filter(Number.isFinite) : [];
  const perRun = sc.length > 1 ? { min: Math.min(...sc), max: Math.max(...sc), samples: sc } : null;
  return {
    scope, steps, score, label: scoreLabel(score), perRun,
    renders: round(total, 1), needed: round(total - unknown - wasted, 1), avoidable: round(wasted, 1), unknown: round(unknown, 1),
    ms: round(ms, 1), avoidableMs: round(wastedMs, 1), hasTimings: ms > 0,
    causes: Object.entries(causes).map(([cause, n]) => ({
      cause, renders: round(n, 1), pct: total ? round((100 * n) / total, 1) : 0, ms: round(causeMs[cause] || 0, 1),
      avoidable: avoidable(cause), class: classOf(cause), fix: RENDER_CAUSES[cause]?.[1] || null, meaning: RENDER_CAUSES[cause]?.[2] || cause,
      // The components behind this cause, largest first, so the summary alone says where to look.
      components: (members[cause] || []).sort((a, b) => b.renders - a.renders).slice(0, 3), componentCount: (members[cause] || []).length,
    })).sort((a, b) => ORDER[a.class] - ORDER[b.class] || b.renders - a.renders),
    bySteps: [...stepRows.values()].map((r) => ({ step: r.step, renders: round(r.renders, 1), avoidable: round(r.avoidable, 1), score: scoreOf(r.renders - r.unknown - r.avoidable, r.renders - r.unknown) })),
    schedulers: schedulers.sort((a, b) => b.renders - a.renders).slice(0, 5),
    components: [...rows].sort((a, b) => b.avoidable - a.avoidable || b.renders - a.renders).slice(0, top),
    componentCount: rows.length,
    // The components with the most renders nobody could judge, with what could not be compared:
    // the agent reads the code there instead of trusting a count.
    notJudged: rows.filter((r) => r.notCompared).sort((a, b) => b.unknown - a.unknown).slice(0, 3)
      .map((r) => ({ name: r.name, location: r.location, owner: r.owner, renders: r.unknown, notCompared: r.notCompared })),
  };
}

const ORDER = { avoidable: 0, unknown: 1, needed: 2 };
export const scoreLine = (rr) => `${rr.score}/100 (${rr.label}${rr.perRun && rr.perRun.max !== rr.perRun.min ? `, per run ${rr.perRun.min}–${rr.perRun.max}` : ''})`;

// Plain text for the agent. `compact`: the score and the causes only.
export function formatRenderReport(rr, { compact = false } = {}) {
  const where = rr.scope === 'step' ? `step "${rr.steps[0]}"` : rr.scope === 'load' ? 'page load only (the scenario has no steps)' : `interactions (steps: ${rr.steps.join(', ')})`;
  const time = rr.hasTimings ? `; ~${rr.avoidableMs} of ${rr.ms} ms React render time` : '';
  const out = [
    `RENDER REPORT — ${where}, mean per run`,
    rr.renders > 0
      ? `  Render score ${scoreLine(rr)}: ${rr.avoidable} of ${rr.renders} renders were avoidable${time}.`
        + (rr.unknown > 0 ? ` ${rr.unknown} could not be judged and are not in the score.` : '') + (rr.renders - rr.unknown < 50 ? ' (Few renders: read the counts, not the score.)' : '')
        + (rr.perRun && rr.perRun.max - rr.perRun.min >= 5 ? ` The score moved ${rr.perRun.max - rr.perRun.min} points between runs of this same code: a difference smaller than that between two measurements is noise.` : '')
      : '  No component rendered here, so there is nothing to score.',
    '  Why components rendered (each render counted once):',
    ...rr.causes.flatMap((c) => [
      `    ${(c.class || (c.avoidable ? 'avoidable' : 'needed')).padEnd(9)} ${c.cause.padEnd(17)} ${String(c.renders).padStart(8)}  ${String(c.pct).padStart(5)}%  ${c.fix ? `→ ${c.fix}  ` : ''}${c.meaning}`,
      // Which components: the summary alone says where to look.
      ...(c.components?.length ? [`${' '.repeat(14)}in: ${c.components.map((m) => `${m.name} ${m.renders} (${m.location})`).join(', ')}${c.componentCount > c.components.length ? `, +${c.componentCount - c.components.length} more` : ''}`] : []),
    ]),
  ];
  if (compact) return out;
  if (rr.bySteps.length > 1) out.push('  By step (renders, avoidable, score):',
    ...rr.bySteps.map((s) => `    ${s.step.padEnd(20)} ${String(s.renders).padStart(8)} ${String(s.avoidable).padStart(8)}  ${s.renders > 0 ? `${s.score}/100` : '-'}`));
  if (rr.schedulers.length) out.push('  Who scheduled the renders (the state to look at first):',
    ...rr.schedulers.map((s) => `    ${s.name} @ ${s.location}: ${s.commits} commits → ${s.renders} renders${rr.hasTimings ? `, ${s.ms} ms` : ''}${s.state.length ? `  (changed: ${s.state.join(', ')})` : ''}`));
  const wasteful = rr.components.filter((c) => c.avoidable > 0);
  if (wasteful.length) out.push(`  Components that re-rendered for nothing (${wasteful.length} of ${rr.componentCount} shown; renders · avoidable · cause → where the element is created):`,
    ...wasteful.map((c) => `    ${c.name}${c.thirdParty ? ' [third-party]' : ''}: ${c.renders} · ${c.avoidable} · `
      + (c.why.map((w) => `${w.cause}${w.detail ? ` ${w.detail}` : ''} [${w.fix}]`).join(' + ') || 'mixed')
      + ` → ${c.location}${c.location === '?' && c.definedAt ? ` (defined ${c.definedAt})` : ''}${c.owner ? ` (in ${c.owner})` : ''}`));
  if (rr.notJudged?.length) out.push('  Not judged (a value could not be compared, so these renders are neither needed nor avoidable here; read the code before changing it):',
    ...rr.notJudged.map((c) => `    ${c.name}: ${c.renders} · ${c.notCompared} → ${c.location}${c.owner ? ` (in ${c.owner})` : ''}`));
  return out;
}
