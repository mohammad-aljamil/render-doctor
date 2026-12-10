// Some scenario steps of a report, in the shape diagnose.mjs reads: one step
// (`diagnose.mjs --step <name>`), or every step after the page load (what diagnose.mjs ranks
// by default, because that is what the gate judges).
//
// When one step of a journey is slow, findings from the other steps are noise; and a finding
// ranked on numbers that include the page load sends the agent to fix load-time waste the gate
// then calls NO-CHANGE. Everything diagnose.mjs counts is recorded per step by the collector and
// is exact here: renders, render time and its maximum, reasons, mounts, which props and contexts
// were unstable, how many instances rendered together, hook re-runs with their unstable
// dependencies, state changes, cascades and the commits a component scheduled. Nothing is scaled
// from the whole run.
import { round } from './stats.mjs';

// Reports written before per-step data existed cannot be narrowed.
export const hasStepData = (report) => (report.components || []).some((c) => Object.values(c.byStep || {}).some((b) => b && b.unstableProps));

const pick = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => keys.has(k)));
const HOOK_COUNTS = ['updatesPerRun', 'recomputesPerRun', 'runsPerRun', 'unstablePerRun', 'noDepsPerRun', 'changesPerRun', 'equalChangesPerRun'];
const STEP_MAPS = ['reasons', 'why', 'whyMs', 'unstableProps', 'changedProps', 'unknownProps', 'contexts', 'unstableContexts'];
const addInto = (sum, o, digits = 1) => { for (const [k, v] of Object.entries(o || {})) sum[k] = round((sum[k] || 0) + v, digits); };

// A component in the given steps. Null when it did not render in any of them.
// `whole`: where a report carries a number for the whole run but not per step (a report put
// together by hand, or by a measure.mjs between two versions), keep the whole-run number
// instead of reading it as zero. One step asked for by name is always exact.
function inSteps(c, steps, whole = false) {
  const maps = Object.fromEntries(STEP_MAPS.map((f) => [f, {}]));
  let mounts = 0, updates = 0, selfMs = 0, maxSelfMs = 0, together = 0, newTypes = 0, cascadeMs = 0, journeyMounts = 0, journeyTypes = 0;
  const stepsPerRun = {};
  for (const s of steps) {
    const b = c.byStep?.[s];
    const renders = b ? (b.mounts || 0) + (b.updates || 0) : 0;
    if (!renders) continue;
    stepsPerRun[s] = round(renders, 1);
    mounts += b.mounts || 0; updates += b.updates || 0; selfMs += b.selfMs || 0; cascadeMs += b.cascadeMs || 0;
    maxSelfMs = Math.max(maxSelfMs, b.maxSelfMs || 0);
    together = Math.max(together, b.maxPerCommit || 0); // instances that rendered in one commit of these steps
    newTypes += b.newTypes || 0;
    if (s !== 'load') { journeyMounts += b.mounts || 0; journeyTypes += b.newTypes || 0; }
    for (const f of STEP_MAPS) addInto(maps[f], b[f], f === 'whyMs' ? 3 : 1);
  }
  const renders = mounts + updates;
  if (!renders) return null;
  const tracked = c.triggersPerRun != null; // React reported who scheduled commits
  const t = { commits: 0, renders: 0, ms: 0, avoidable: 0, avoidableMs: 0 }, triggerSteps = {}, cascadeSteps = {};
  let cascades = 0;
  for (const s of steps) {
    const x = c.triggerByStep?.[s];
    if (x) { for (const k of Object.keys(t)) t[k] += x[k] || 0; if (x.commits) triggerSteps[s] = x.commits; }
    if (c.cascadeSteps?.[s]) { cascades += c.cascadeSteps[s]; cascadeSteps[s] = c.cascadeSteps[s]; }
  }
  const stateHooks = {};
  for (const [k, h] of Object.entries(c.stateHooks || {})) {
    const inScope = pick(h.steps, new Set(steps));
    const perRun = Object.values(inScope).reduce((a, b) => a + b, 0);
    if (perRun > 0) stateHooks[k] = { ...h, perRun: round(perRun, 1), steps: inScope };
  }
  const hooks = (c.hooks || []).map((h) => {
    if (whole && !h.byStep) return h;
    const sum = { ...Object.fromEntries(HOOK_COUNTS.map((f) => [f, 0])), unstableDeps: {} };
    for (const s of steps) {
      const hs = h.byStep?.[s];
      if (!hs) continue;
      for (const f of HOOK_COUNTS) sum[f] = round(sum[f] + (hs[f] || 0), 1);
      addInto(sum.unstableDeps, hs.unstableDeps);
    }
    return { ...h, ...sum };
  });
  return {
    ...c,
    renders: round(renders, 1), selfMs: round(selfMs, 3), maxSelfMs, mountsPerRun: round(mounts, 1), updatesPerRun: round(updates, 1),
    reasonsPerRun: maps.reasons, stepsPerRun, stateHooks,
    // Every render of these steps in its ONE cause (the collector's `why` buckets), and its time.
    whyPerRun: maps.why, whyMsPerRun: maps.whyMs,
    // In a step, "how many" is how many rendered together, not every instance of the run.
    maxPerCommit: together, instances: together ? Math.min(c.instances || together, together) : c.instances,
    unstableProps: maps.unstableProps, changedProps: maps.changedProps, unknownProps: maps.unknownProps,
    contexts: maps.contexts, unstableContexts: maps.unstableContexts,
    unstablePropKinds: pick(c.unstablePropKinds, new Set(Object.keys(maps.unstableProps))),
    unknownPropKinds: pick(c.unknownPropKinds, new Set(Object.keys(maps.unknownProps))),
    ...(whole && !c.triggerByStep ? {} : {
      triggersPerRun: tracked ? round(t.commits, 1) : null, triggerRendersPerRun: tracked ? round(t.renders, 1) : null,
      triggerMsPerRun: tracked ? round(t.ms, 2) : null, triggerSteps,
      triggerAvoidablePerRun: c.triggerAvoidablePerRun == null ? c.triggerAvoidablePerRun : round(t.avoidable, 1),
      triggerAvoidableMsPerRun: c.triggerAvoidableMsPerRun == null ? c.triggerAvoidableMsPerRun : round(t.avoidableMs, 2),
    }),
    ...(whole && !Object.keys(c.cascadeSteps || {}).length ? {} : { cascadeSetsPerRun: round(cascades, 1), cascadeSteps, cascadeMsPerRun: round(cascadeMs, 2) }),
    interactionMountsPerRun: round(journeyMounts, 1),
    sameDataRemountsPerRun: maps.why.remount || 0,
    interactionTypesPerRun: round(journeyTypes, 1),
    hooks,
  };
}

// The components that rendered in `steps`, each with the numbers of those steps alone.
export function scopeComponents(components, steps) {
  const out = [];
  for (const c of components || []) { const x = inSteps(c, steps); if (x) out.push(x); }
  return out;
}
export const stepComponents = (components, step) => scopeComponents(components, [step]);

// What diagnose.mjs ranks when no step is asked for: every component by what it did during the
// interactions, and the components that rendered only while the page loaded as they were then
// (diagnose marks their findings load-only and ranks them last). Components keep their order.
export function interactionComponents(components, steps) {
  const journey = (steps || []).filter((s) => s !== 'load');
  return (components || []).map((c) => inSteps(c, journey, true) || inSteps(c, Object.keys(c.byStep || {}), true) || c);
}

// The report with everything narrowed to one step.
export function stepReport(report, step) {
  const scripts = (report.loafScripts || []).filter((s) => s.steps?.[step]).map((s) => {
    const all = Object.values(s.steps).reduce((a, b) => a + b, 0);
    // Script time is recorded per script, not per step: its share by the number of long frames.
    return { ...s, totalMs: round(s.totalMs * (s.steps[step] / all), 1), steps: { [step]: s.steps[step] } };
  });
  const inp = report.stepMetrics?.[step]?.inpMs?.median;
  return {
    ...report,
    components: stepComponents(report.components || [], step),
    interactions: (report.interactions || []).filter((e) => e.step === step),
    loafScripts: scripts,
    steps: [step],
    metrics: inp == null ? report.metrics : { ...report.metrics, inpMs: { ...report.metrics.inpMs, median: inp } },
  };
}
