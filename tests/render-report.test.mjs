// The render report: counts of renders by cause, the score, and one step of a journey.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderReport, formatRenderReport, scoreLabel, scoreLine, runScore } from '../skills/fix-rerenders/scripts/lib/render-report.mjs';
import { stepComponents, stepReport, hasStepData } from '../skills/fix-rerenders/scripts/lib/steps.mjs';
import { report, component, tmp, writeJson, runScript, flat, SCRIPTS as SCRIPTS_DIR } from './helpers/report.mjs';

// One step of a component: `why` buckets (each render in exactly one), 0.1 ms per render.
const stepOf = (why, reasons = {}, extra = {}) => {
  const mounts = (why.mount || 0) + (why.remount || 0);
  const all = Object.values(why).reduce((a, b) => a + b, 0);
  return { mounts, updates: all - mounts, selfMs: +(all * 0.1).toFixed(3), maxSelfMs: 0.1, maxPerCommit: 1, newTypes: 0, cascadeMs: 0, reasons, why,
    whyMs: Object.fromEntries(Object.entries(why).map(([k, n]) => [k, +(n * 0.1).toFixed(3)])),
    unstableProps: {}, changedProps: {}, contexts: {}, unstableContexts: {}, ...extra };
};
// A small app: App owns typed state; 400 memo(Row)s re-render for unstable props; Header for nothing.
function app(over = {}) {
  return report({
    steps: ['load', 'type', 'toggle'],
    components: [
      component({ name: 'Row', line: 42, owner: 'List', memo: true, unstableProps: { style: 4400, onSelect: 4400 }, unstablePropKinds: { style: 'object', onSelect: 'function' },
        updatesPerRun: 4800, byStep: { load: stepOf({ mount: 400 }, {}, { maxPerCommit: 400 }),
          type: stepOf({ 'unstable-props': 4400 }, { 'unstable-props': 4400 }, { maxPerCommit: 400, unstableProps: { style: 4400, onSelect: 4400 } }),
          toggle: stepOf({ context: 400 }, { context: 400 }, { maxPerCommit: 400, contexts: { ThemeContext: 400 } }) } }),
      component({ name: 'Header', line: 95, owner: 'App', updatesPerRun: 12,
        byStep: { load: stepOf({ mount: 1 }), type: stepOf({ parent: 11 }, { 'parent-equal-props': 11 }), toggle: stepOf({ parent: 1 }, { 'parent-equal-props': 1 }) } }),
      component({ name: 'App', line: 3, owner: null, ownerKeys: [], updatesPerRun: 12, triggersPerRun: 12,
        stateHooks: { 'hook#0': { perRun: 11, last: 'string "hello"', steps: { type: 11 } }, 'hook#1': { perRun: 1, last: 'string "dark"', steps: { toggle: 1 } } },
        hooks: [{ i: 0, kind: 'state', variable: '[query, setQuery]', changesPerRun: 11, equalChangesPerRun: 0 }, { i: 1, kind: 'state', variable: '[theme, setTheme]', changesPerRun: 1, equalChangesPerRun: 0 }],
        triggerByStep: { type: { commits: 11, renders: 4422, ms: 440 }, toggle: { commits: 1, renders: 402, ms: 40 } },
        byStep: { load: stepOf({ mount: 1 }), type: stepOf({ state: 11 }, { state: 11 }), toggle: stepOf({ state: 1 }, { state: 1 }) } }),
    ],
    ...over,
  });
}

test('the score is the share of interaction renders that were needed; page load is left out', () => {
  const rr = renderReport(app());
  assert.equal(rr.scope, 'interactions');
  assert.deepEqual(rr.steps, ['type', 'toggle']);
  assert.equal(rr.renders, 4824); // 4400 + 400 + 11 + 1 + 11 + 1, no mounts from load
  assert.equal(rr.avoidable, 4412); // 4400 unstable props + 12 parent renders
  assert.equal(rr.needed, 412);
  assert.equal(rr.score, 8); // floor(100 * 412 / 4824)
  assert.equal(rr.label, 'critical');
});

test('every render is counted once, under one cause, avoidable causes first', () => {
  const rr = renderReport(app());
  assert.equal(rr.causes.reduce((n, c) => n + c.renders, 0), rr.renders);
  assert.deepEqual(rr.causes.map((c) => c.cause), ['unstable-props', 'parent', 'context', 'state']);
  const top = rr.causes[0];
  assert.deepEqual([top.avoidable, top.fix, top.renders, top.pct], [true, 'F1', 4400, 91.2]);
  assert.equal(rr.causes.find((c) => c.cause === 'state').avoidable, false);
});

test('every cause names the components behind it, largest first, in the summary itself', () => {
  const rr = renderReport(app());
  const of = (cause) => rr.causes.find((c) => c.cause === cause);
  assert.deepEqual(of('unstable-props').components, [{ name: 'Row', location: 'src/App.jsx:42', renders: 4400 }]);
  assert.deepEqual(of('parent').components, [{ name: 'Header', location: 'src/App.jsx:95', renders: 12 }]);
  assert.deepEqual(of('context').components.map((m) => m.name), ['Row']);
  const text = formatRenderReport(rr, { compact: true }).join('\n'); // also in the compact form
  assert.match(text, /avoidable unstable-props .*\n\s+in: Row 4400 \(src\/App\.jsx:42\)\n/);
  assert.match(text, /needed    state .*\n\s+in: App 12 \(src\/App\.jsx:3\)/);
});

test('a cause with many components lists the three largest and says how many more', () => {
  const comps = ['A', 'B', 'C', 'D', 'E'].map((name, i) => component({ name, line: i + 1, byStep: { type: stepOf({ parent: 10 * (i + 1) }) } }));
  const rr = renderReport(report({ steps: ['load', 'type'], components: comps }));
  assert.deepEqual(rr.causes[0].components.map((m) => m.name), ['E', 'D', 'C']);
  assert.match(formatRenderReport(rr).join('\n'), /in: E 50 \(src\/App\.jsx:5\), D 40 \(src\/App\.jsx:4\), C 30 \(src\/App\.jsx:3\), \+2 more/);
});

test('components are ranked by avoidable renders and say what exactly is unstable and where', () => {
  const rr = renderReport(app());
  assert.deepEqual(rr.components.map((c) => c.name), ['Row', 'Header', 'App']);
  const row = rr.components[0];
  assert.equal(row.location, 'src/App.jsx:42');
  assert.equal(row.avoidable, 4400);
  assert.deepEqual(row.why, [{ cause: 'unstable-props', renders: 4400, fix: 'F1', detail: 'props [style (object), onSelect (function)]' }]);
  assert.deepEqual(rr.components[1].why[0], { cause: 'parent', renders: 12, fix: 'F4', detail: 'App re-rendered' });
  assert.deepEqual(rr.components[2].why, []); // every render of App was needed
});

test('who scheduled the renders: the component, its commits, what they rendered and the state that changed', () => {
  const [first] = renderReport(app()).schedulers;
  assert.deepEqual(first, { name: 'App', location: 'src/App.jsx:3', commits: 12, renders: 4824, ms: 480, state: ['`[query, setQuery]`', '`[theme, setTheme]`'] });
});

test('by step: each step has its own counts and score', () => {
  const rr = renderReport(app());
  assert.deepEqual(rr.bySteps, [
    { step: 'type', renders: 4422, avoidable: 4411, score: 0 },
    { step: 'toggle', renders: 402, avoidable: 1, score: 99 },
  ]);
});

test('one step: only that step is counted', () => {
  const rr = renderReport(app(), { step: 'toggle' });
  assert.equal(rr.scope, 'step');
  assert.deepEqual([rr.renders, rr.avoidable, rr.score, rr.label], [402, 1, 99, 'good']);
  assert.deepEqual(rr.schedulers[0].state, ['`[theme, setTheme]`']);
});

test('a scenario without steps is scored on the page load, and says so', () => {
  const rep = report({ steps: ['load'], components: [component({ name: 'App', byStep: { load: stepOf({ mount: 1, parent: 1 }) } })] });
  const rr = renderReport(rep);
  assert.equal(rr.scope, 'load');
  assert.equal(rr.score, 50);
  assert.match(formatRenderReport(rr).join('\n'), /page load only/);
});

test('score bands and edges: nothing rendered is 100, almost perfect is never rounded up to 100', () => {
  assert.deepEqual([scoreLabel(100), scoreLabel(75), scoreLabel(74), scoreLabel(50), scoreLabel(49)], ['good', 'good', 'needs work', 'needs work', 'critical']);
  const none = report({ steps: ['load', 'type'], components: [component({ name: 'App', byStep: { load: stepOf({ mount: 1 }) } })] });
  assert.equal(renderReport(none).score, 100);
  const almost = report({ steps: ['load', 'type'], components: [component({ name: 'App', byStep: { type: stepOf({ state: 999, parent: 1 }) } })] });
  assert.equal(renderReport(almost).score, 99);
});

test('equal-value state, unstable context and same-data remounts are avoidable; children-only and mounts are not', () => {
  const rep = report({ steps: ['load', 'type'], components: [component({ name: 'C', sampleKeys: ['0.63'],
    byStep: { type: stepOf({ 'equal-state': 3, 'unstable-context': 5, remount: 2, children: 4, mount: 1, self: 2 }, {}, { unstableContexts: { ThemeContext: 5 } }) } })] });
  const rr = renderReport(rep);
  assert.deepEqual([rr.renders, rr.avoidable], [17, 10]); // children, mount and self-updates are needed
  assert.deepEqual(rr.causes.filter((c) => c.avoidable).map((c) => [c.cause, c.fix]), [['unstable-context', 'F2'], ['equal-state', 'F16'], ['remount', 'F12/F13']]);
  assert.equal(rr.components[0].why[0].detail, 'ThemeContext');
});

test('a report from an older collector has no render report (never a made-up score)', () => {
  assert.equal(renderReport(report({ components: [component({ name: 'App' })] })), null);
  assert.equal(renderReport(report()), null);
});

test('the text names the score, the causes, the steps, the scheduler and the components', () => {
  const text = formatRenderReport(renderReport(app())).join('\n');
  assert.match(text, /Render score 8\/100 \(critical\): 4412 of 4824 renders were avoidable; ~441\.2 of 482\.4 ms/);
  assert.match(text, /avoidable unstable-props\s+4400\s+91\.2%\s+→ F1/);
  assert.match(text, /type\s+4422\s+4411\s+0\/100/);
  assert.match(text, /App @ src\/App\.jsx:3: 12 commits → 4824 renders/);
  assert.match(text, /Row: 4800 · 4400 · unstable-props props \[style \(object\), onSelect \(function\)\] \[F1\] → src\/App\.jsx:42 \(in List\)/);
  assert.doesNotMatch(formatRenderReport(renderReport(app()), { compact: true }).join('\n'), /Who scheduled/);
});

// ---------- one step of a report (diagnose.mjs --step) ----------
test('stepComponents: renders, updates, time, reasons and scheduled commits are the step\'s own', () => {
  const [row, header, appC] = stepComponents(app().components, 'type');
  assert.deepEqual([row.renders, row.updatesPerRun, row.mountsPerRun, row.selfMs], [4400, 4400, 0, 440]);
  assert.deepEqual(row.reasonsPerRun, { 'unstable-props': 4400 });
  assert.deepEqual(row.stepsPerRun, { type: 4400 });
  assert.equal(header.updatesPerRun, 11);
  assert.deepEqual([appC.triggersPerRun, appC.triggerRendersPerRun, appC.triggerMsPerRun], [11, 4422, 440]);
  assert.deepEqual(Object.keys(appC.stateHooks), ['hook#0']);
  assert.equal(appC.stateHooks['hook#0'].perRun, 11);
});

test('stepComponents: components that did not render in the step are left out', () => {
  const comps = [component({ name: 'Idle', byStep: { load: stepOf({ mount: 1 }) } }), component({ name: 'Busy', byStep: { type: stepOf({ parent: 5 }) } })];
  assert.deepEqual(stepComponents(comps, 'type').map((c) => c.name), ['Busy']);
});

test('stepComponents: nothing of another step leaks in (props, contexts, hooks, sizes, maxima are the step\'s own)', () => {
  // Everything unstable or heavy happens in "a"; in "b" the component only re-renders with its parent.
  const chart = component({ name: 'Chart', instances: 200, maxPerCommit: 200, maxSelfMs: 60, updatesPerRun: 80, cascadeSetsPerRun: 4, cascadeMsPerRun: 12, cascadeSteps: { a: 4 },
    unstableProps: { options: 40 }, unstablePropKinds: { options: 'object' }, unstableContexts: { ThemeCtx: 40 }, interactionMountsPerRun: 6, interactionTypesPerRun: 6,
    hooks: [{ i: 0, kind: 'memo', recomputesPerRun: 40, unstablePerRun: 40, unstableDeps: { 1: 40 },
      byStep: { a: { updatesPerRun: 40, recomputesPerRun: 40, unstablePerRun: 40, unstableDeps: { 1: 40 } }, b: { updatesPerRun: 40, recomputesPerRun: 0, unstablePerRun: 0, unstableDeps: {} } } },
    { i: 1, kind: 'state', changesPerRun: 8, equalChangesPerRun: 8, byStep: { a: { updatesPerRun: 40, changesPerRun: 8, equalChangesPerRun: 8 } } }],
    stateHooks: { 'hook#1': { perRun: 8, last: 'object{x}', steps: { a: 8 } } },
    byStep: {
      a: stepOf({ 'unstable-props': 40, remount: 6 }, { 'unstable-props': 40, 'unstable-context': 40 }, { maxSelfMs: 60, maxPerCommit: 200, newTypes: 6, cascadeMs: 12, unstableProps: { options: 40 }, unstableContexts: { ThemeCtx: 40 } }),
      b: stepOf({ parent: 40 }, { 'parent-equal-props': 40 }, { maxSelfMs: 0.2, maxPerCommit: 1 }),
    } });
  const [b] = stepComponents([chart], 'b');
  assert.deepEqual([b.unstableProps, b.unstableContexts, b.unstablePropKinds], [{}, {}, {}]);
  assert.deepEqual([b.maxSelfMs, b.maxPerCommit, b.instances], [0.2, 1, 1]);
  assert.deepEqual([b.hooks[0].recomputesPerRun, b.hooks[0].unstablePerRun, b.hooks[0].unstableDeps], [0, 0, {}]);
  assert.deepEqual([b.hooks[1].changesPerRun, b.hooks[1].equalChangesPerRun], [0, 0]); // the state hook did nothing in "b"
  assert.deepEqual([b.cascadeSetsPerRun, b.cascadeMsPerRun, b.sameDataRemountsPerRun, b.interactionTypesPerRun, b.stateHooks], [0, 0, 0, 0, {}]);
  const [a] = stepComponents([chart], 'a');
  assert.deepEqual([a.unstableProps, a.unstablePropKinds, a.maxSelfMs, a.instances], [{ options: 40 }, { options: 'object' }, 60, 200]);
  assert.deepEqual([a.hooks[0].unstablePerRun, a.hooks[1].equalChangesPerRun, a.cascadeMsPerRun, a.sameDataRemountsPerRun, a.interactionTypesPerRun], [40, 8, 12, 6, 6]);
});

test('stepComponents: without updater tracking the trigger numbers stay unknown, not zero', () => {
  const [c] = stepComponents([component({ name: 'C', triggersPerRun: null, byStep: { type: stepOf({ state: 3 }) } })], 'type');
  assert.equal(c.triggersPerRun, null);
});

test('stepReport narrows interactions, long scripts and INP to the step', () => {
  const rep = app({
    interactions: [{ name: 'keydown', id: 1, run: 0, dur: 180, input: 2, proc: 150, present: 28, target: 'INPUT', step: 'type' }, { name: 'click', id: 2, run: 0, dur: 300, input: 1, proc: 290, present: 9, target: 'BUTTON', step: 'toggle' }],
    loafScripts: [{ script: 'f @ /src/a.js []', totalMs: 100, count: 4, steps: { type: 1, toggle: 3 } }, { script: 'g @ /src/b.js []', totalMs: 60, count: 1, steps: { load: 1 } }],
    stepMetrics: { type: { inpMs: { median: 180 } } },
  });
  const s = stepReport(rep, 'type');
  assert.deepEqual(s.interactions.map((e) => e.name), ['keydown']);
  assert.deepEqual(s.loafScripts.map((x) => [x.script, x.totalMs]), [['f @ /src/a.js []', 25]]);
  assert.equal(s.metrics.inpMs.median, 180);
  assert.deepEqual(s.steps, ['type']);
  assert.equal(hasStepData(rep), true);
  assert.equal(hasStepData(report({ components: [component({ name: 'App' })] })), false);
});

// ---------- diagnose.mjs ----------
function diagnose(rep, extra = []) {
  const dir = tmp();
  const input = writeJson(dir, 'report.json', rep);
  const out = join(dir, 'findings.json');
  const r = runScript('diagnose.mjs', [input, '--out', out, ...extra]);
  let json = null;
  try { json = JSON.parse(readFileSync(out, 'utf8')); } catch { /* usage errors write nothing */ }
  return { ...r, json };
}
// What diagnose.mjs reads beside byStep, for the same app.
function diagnosable() {
  const rep = app({ metrics: { reactSelfMs: flat(500) } });
  const [row, header, appC] = rep.components;
  Object.assign(row, { instances: 400, maxPerCommit: 400, renders: 5200, selfMs: 520, mountsPerRun: 400, reasonsPerRun: { 'unstable-props': 4400, context: 400 }, stepsPerRun: { load: 400, type: 4400, toggle: 400 }, contexts: { ThemeContext: 400 } });
  Object.assign(header, { renders: 13, selfMs: 1.3, mountsPerRun: 1, reasonsPerRun: { 'parent-equal-props': 12 }, stepsPerRun: { load: 1, type: 11, toggle: 1 } });
  Object.assign(appC, { renders: 13, selfMs: 1.3, mountsPerRun: 1, reasonsPerRun: { state: 12 }, stepsPerRun: { load: 1, type: 11, toggle: 1 }, triggerRendersPerRun: 4824, triggerMsPerRun: 480, triggerSteps: { type: 11, toggle: 1 } });
  return rep;
}

test('diagnose prints the render report before the findings and writes it to findings.json', () => {
  const r = diagnose(diagnosable());
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.indexOf('RENDER REPORT') >= 0 && r.stdout.indexOf('RENDER REPORT') < r.stdout.indexOf('Findings →'));
  assert.equal(r.json.renderReport.score, 8);
  assert.equal(r.json.renderReport.components[0].name, 'Row');
});

test('diagnose --step keeps the findings of that step only', () => {
  const all = diagnose(diagnosable());
  assert.ok(all.json.findings.some((f) => f.symptom === 'memo-defeated-unstable-props' && f.component === 'Row'));
  const toggle = diagnose(diagnosable(), ['--step', 'toggle']);
  assert.equal(toggle.code, 0, toggle.stderr);
  assert.equal(toggle.json.step, 'toggle');
  assert.equal(toggle.json.findings.some((f) => f.symptom === 'memo-defeated-unstable-props'), false); // Row's unstable props are in "type"
  assert.ok(toggle.json.findings.some((f) => f.symptom === 'context-broad-consumers' && f.component === 'Row'));
  assert.equal(toggle.json.renderReport.renders, 402);
  assert.match(toggle.stdout, /Only step "toggle"/);
  const root = toggle.json.findings.find((f) => f.kind === 'root-cause');
  assert.equal(root.impactMs, 40); // what App's commits cost in this step, not in the whole run
  assert.doesNotMatch(root.evidence, /query/); // the hook that changes in the other step
});

test('diagnose --step with an unknown step lists the steps and exits 2', () => {
  const r = diagnose(diagnosable(), ['--step', 'nope']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Steps: load, type, toggle/);
});

test('diagnose --step on a report without per-step data asks for a new measurement', () => {
  const r = diagnose(report({ steps: ['load', 'type'], components: [component({ name: 'App' })] }), ['--step', 'type']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Measure again/);
});

test('diagnose on a report from an older measure.mjs still works and says the render report is unavailable', () => {
  const r = diagnose(report({ steps: ['load', 'type'], components: [component({ name: 'App' })] }));
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /RENDER REPORT unavailable/);
  assert.equal(r.json.renderReport, null);
});

test('diagnose --step: a heavy mount in another step, or a namesake of an idle owner, gives no finding', () => {
  // Chart mounts slowly while the page loads and renders once, fast, in "type".
  const chart = component({ name: 'Chart', line: 60, owner: 'Panel', ownerKeys: ['Panel|src/Panel.jsx:5'], renders: 2, selfMs: 60.2, maxSelfMs: 60, mountsPerRun: 1, updatesPerRun: 1,
    reasonsPerRun: { props: 1 }, stepsPerRun: { load: 1, type: 1 },
    byStep: { load: stepOf({ mount: 1 }, {}, { maxSelfMs: 60 }), type: { ...stepOf({ props: 1 }, { props: 1 }, { maxSelfMs: 0.2 }), selfMs: 0.2 } } });
  // Its real owner (Panel in src/Panel.jsx) is idle in "type"; another Panel changes state there.
  const other = component({ name: 'Panel', line: 9, owner: null, ownerKeys: [], renders: 31, selfMs: 3, updatesPerRun: 30, reasonsPerRun: { state: 30 }, stepsPerRun: { load: 1, type: 30 },
    triggersPerRun: 30, triggerRendersPerRun: 30, triggerMsPerRun: 6, triggerSteps: { type: 30 }, triggerByStep: { type: { commits: 30, renders: 30, ms: 6 } },
    stateHooks: { 'hook#0': { perRun: 30, last: 'number 3', steps: { type: 30 } } }, byStep: { type: stepOf({ state: 30 }, { state: 30 }) } });
  const rep = report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(70) }, components: [chart, other] });
  // Ranked on the interactions, as the gate judges them: the load-time mount is not a finding
  // (fixing it would be measured as NO-CHANGE). The load step asked for by name shows it.
  assert.equal(diagnose(rep).json.findings.some((f) => f.symptom === 'expensive-render' && f.component === 'Chart'), false);
  assert.equal(diagnose(rep).json.scope, 'interactions');
  assert.ok(diagnose(rep, ['--step', 'load']).json.findings.some((f) => f.symptom === 'expensive-render' && f.component === 'Chart'));
  const r = diagnose(rep, ['--step', 'type']);
  assert.equal(r.json.findings.some((f) => f.symptom === 'expensive-render' && f.component === 'Chart'), false);
  const root = r.json.findings.find((f) => f.kind === 'root-cause' && f.component === 'Panel');
  assert.match(root.evidence, /not below it/); // Chart is not below this Panel
});

test('a component that updates itself (deferred value, Suspense retry) is not a wasted parent render', () => {
  const list = component({ name: 'Results', line: 20, renders: 21, selfMs: 40, updatesPerRun: 20, reasonsPerRun: { self: 20 } });
  const f = diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(40) }, components: [list] })).json.findings;
  assert.equal(f.some((x) => x.symptom === 'wasted-parent-render'), false);
});

test('a step in which nothing rendered has no score', () => {
  const rep = report({ steps: ['load', 'idle', 'type'], components: [component({ name: 'App', byStep: { type: stepOf({ state: 60, parent: 40 }) } })] });
  assert.match(formatRenderReport(renderReport(rep, { step: 'idle' })).join('\n'), /No component rendered here/);
  assert.match(formatRenderReport(renderReport(rep)).join('\n'), /idle\s+0\s+0\s+-\n/);
});

test('a component without a location that is defined in a library is marked third-party', () => {
  const lib = component({ name: 'Popper', byStep: { type: stepOf({ parent: 9 }) } });
  lib.site = null; lib.definedAt = { file: 'node_modules/@popperjs/core/lib/index.js', line: 3 };
  assert.equal(renderReport(report({ steps: ['load', 'type'], components: [lib] })).components[0].thirdParty, true);
});

// ---------- found by an agent following the skill on a real app ----------
test('renders that could not be judged (children changed) are out of the score and said so', () => {
  // Measured: 70% of the renders of a real app were "only children changed", counted as needed: 81/100 "good".
  const rep = report({ steps: ['load', 'type'], components: [component({ name: 'Slot', byStep: { type: stepOf({ children: 700, parent: 45, state: 255 }) } })] });
  const rr = renderReport(rep);
  assert.deepEqual([rr.renders, rr.avoidable, rr.needed, rr.unknown], [1000, 45, 255, 700]);
  assert.equal(rr.score, 85); // 255 of the 300 judged
  assert.deepEqual(rr.causes.map((c) => [c.cause, c.class]), [['parent', 'avoidable'], ['children', 'unknown'], ['state', 'needed']]);
  const text = formatRenderReport(rr).join('\n');
  assert.match(text, /45 of 1000 renders were avoidable.* 700 could not be judged and are not in the score\./);
  assert.match(text, /unknown   children/);
});

test('a hook inside a custom hook is named by the call the app makes, not by a variable inside the library', () => {
  const nav = component({ name: 'NavGroup', line: 29, triggersPerRun: 18, triggerByStep: { type: { commits: 18, renders: 2610, ms: 179 } },
    stateHooks: { 'hook#3': { perRun: 54, last: 'string "/tasks"', steps: { type: 54 } }, 'hook#7': { perRun: 54, last: 'string "/tasks"', steps: { type: 54 } } },
    hooks: [{ i: 3, kind: 'store', name: 'SyncExternalStore', variable: 'value', path: ['Location', 'RouterState', 'Store'] }, { i: 7, kind: 'store', name: 'SyncExternalStore', variable: 'value', path: ['Location', 'RouterState'] }],
    byStep: { type: stepOf({ state: 54 }) } });
  const [who] = renderReport(report({ steps: ['load', 'type'], components: [nav] })).schedulers;
  assert.deepEqual(who.state, ['useLocation()']); // named once, not `value`, `value`
});

// A store reader: its commits are scheduled by every reader of the store.
const reader = (name, line, over = {}) => component({ name, line, owner: null, ownerKeys: [], renders: 95, selfMs: 4, updatesPerRun: 94,
  reasonsPerRun: { state: 94 }, stateHooks: { 'hook#0': { perRun: 94, last: 'object{status}', steps: { type: 94 } } },
  hooks: [{ i: 0, kind: 'store', name: 'SyncExternalStore', path: ['RouterState'], changesPerRun: 94, equalChangesPerRun: 0 }],
  triggersPerRun: 94, triggerRendersPerRun: 1773, triggerMsPerRun: 119.85, triggerAvoidablePerRun: 600, triggerAvoidableMsPerRun: 40, triggerSteps: { type: 94 },
  byStep: { type: stepOf({ state: 94 }, { state: 94 }) }, ...over });

test('a store reader that wastes nothing below itself is not a root cause, whatever its share of the commits', () => {
  // Measured: a progress bar with one child was a 126 ms root cause; narrowing it removed 118 renders of 19,552.
  const bar = reader('NavigationProgress', 16);
  const child = component({ name: 'LoadingBar', line: 18, owner: 'NavigationProgress', ownerKeys: [bar.key], renders: 3, selfMs: 0.3, updatesPerRun: 2,
    reasonsPerRun: { props: 2 }, byStep: { type: stepOf({ props: 2 }, { props: 2 }) } });
  const r = diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(500) }, components: [bar, child] }));
  assert.equal(r.json.findings.some((f) => f.kind === 'root-cause'), false);
});

test('a store reader is charged with what it and its subtree wasted, not with its share of the commits', () => {
  const nav = reader('NavGroup', 29);
  const items = component({ name: 'SidebarMenuLink', line: 47, owner: 'NavGroup', ownerKeys: [nav.key], instances: 12, renders: 1140, selfMs: 30, updatesPerRun: 1128,
    reasonsPerRun: { 'parent-equal-props': 1128 }, byStep: { type: { ...stepOf({ parent: 1128 }, { 'parent-equal-props': 1128 }), selfMs: 30, whyMs: { parent: 30 } } } });
  const root = diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(500) }, components: [nav, items] })).json.findings.find((f) => f.kind === 'root-cause');
  assert.equal(root.component, 'NavGroup');
  assert.equal(root.impactMs, 30); // not 40 (its share of the commits' waste) or 119.85 (its share of the commits)
  assert.match(root.evidence, /1128 renders of NavGroup and what is below it \(~30ms\) produced the same output again/);
  assert.match(root.evidence, /useRouterState\(\) changed 94×\/run in \[type\] \(last value: object\{status\}\)/);
});

test('the slowest interaction is printed whatever --top is', () => {
  const rep = diagnosable();
  rep.interactions = [{ name: 'keypress', id: 1, run: 0, dur: 632, input: 2, proc: 580.6, present: 49.4, target: 'INPUT', step: 'type' }];
  const r = diagnose(rep, ['--top', '1']);
  assert.match(r.stdout, /SLOWEST INTERACTION \[P\d+\] → F8: Worst interaction: keypress on INPUT during "type" took 632ms/);
});

test('the same finding at several creation sites of one component is printed once', () => {
  const dialog = (line) => component({ name: 'SignOutDialog', line, owner: null, ownerKeys: [], renders: 20, selfMs: 30, updatesPerRun: 19,
    reasonsPerRun: { state: 19 }, hooks: [{ i: 0, kind: 'store', name: 'SyncExternalStore', path: ['Location'], changesPerRun: 19, equalChangesPerRun: 19, last: 'object{href}',
      via: { file: 'src/components/sign-out-dialog.tsx', line: 12 }, site: { file: 'node_modules/use-sync-external-store/shim/with-selector.js', line: 82 } }] });
  const r = diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(500) }, components: [dialog(72), dialog(121)] }));
  const f16 = r.json.findings.filter((f) => f.symptom === 'equal-value-update');
  assert.equal(f16.length, 2); // both stay in findings.json
  assert.equal(f16.filter((f) => !f.duplicateOf).length, 1);
  assert.equal((r.stdout.match(/equal-value-update → F16/g) || []).length, 1);
  assert.match(r.stdout, /The same finding at 1 more place\(s\) where SignOutDialog is created: src\/App\.jsx:121/);
});

test('runScore scores ONE run from the collector buckets, with the same rules as the report', () => {
  // Raw dump shape: components[].byStep[step].why, counts of this run only.
  const comps = [
    { byStep: { load: { why: { mount: 50 } }, type: { why: { parent: 30, state: 10 } } } },
    { byStep: { type: { why: { 'unstable-props': 20, props: 30, children: 9 } } } },
  ];
  // Interaction steps only; `children` is not judged: needed 40 of 90 judged.
  assert.deepEqual(runScore(comps), { score: 44, avoidable: 50, judged: 90 });
  // Only the load: the load is scored.
  assert.deepEqual(runScore([{ byStep: { load: { why: { mount: 4, parent: 1 } } } }]), { score: 80, avoidable: 1, judged: 5 });
  assert.deepEqual(runScore([]), { score: 100, avoidable: 0, judged: 0 });
  assert.deepEqual(runScore(undefined), { score: 100, avoidable: 0, judged: 0 });
});

test('the per-run spread of the score is shown, and a spread of 5+ points is called noise', () => {
  const steady = renderReport(app({ metrics: { renderScore: flat(8) } }));
  assert.deepEqual(steady.perRun, { min: 8, max: 8, samples: [8, 8, 8, 8, 8] });
  assert.equal(scoreLine(steady), '8/100 (critical)'); // no range when every run agrees
  assert.doesNotMatch(formatRenderReport(steady).join('\n'), /moved/);

  // Measured on a real app: identical code scored 65, then 62.
  const moving = renderReport(app({ metrics: { renderScore: { median: 63, mad: 2, samples: [61, 65, 62, 67, 63] } } }));
  assert.equal(scoreLine(moving), '8/100 (critical, per run 61–67)');
  assert.match(formatRenderReport(moving).join('\n'), /The score moved 6 points between runs of this same code: a difference smaller than that between two measurements is noise\./);

  // A single step has no per-run score; older reports have none either.
  assert.equal(renderReport(app({ metrics: { renderScore: flat(8) } }), { step: 'type' }).perRun, null);
  assert.equal(renderReport(app()).perRun, null);
});

test('per-run scores that are not numbers (a hand-edited or damaged report) are left out, never printed as NaN', () => {
  const rr = renderReport(app({ metrics: { renderScore: { median: 60, mad: 1, samples: [60, 'x', null, 62, NaN] } } }));
  assert.deepEqual(rr.perRun, { min: 60, max: 62, samples: [60, 62] });
  assert.doesNotMatch(scoreLine(rr), /NaN/);
  assert.equal(renderReport(app({ metrics: { renderScore: { samples: [null, null] } } })).perRun, null);
});

// ---------- unknown: a value that could not be compared is never an avoidable render ----------
test('renders whose props could not be compared are unknown: out of the score, never avoidable, and named with the reason', () => {
  const view = component({ name: 'FormView', line: 12, owner: 'Form', memo: true, unknownPropKinds: { formState: 'hidden-keys', renderField: 'function' },
    byStep: { load: stepOf({ mount: 1 }), type: stepOf({ 'unknown-props': 30, props: 10 }, { 'unknown-props': 30, props: 10 }, { unknownProps: { formState: 30, renderField: 12 } }) } });
  const theme = component({ name: 'Themed', line: 20, owner: 'App', byStep: { type: stepOf({ 'unknown-context': 5 }, { 'unknown-context': 5 }, { unknownProps: { 'ThemeContext (context)': 5 } }) } });
  const rep = report({ steps: ['load', 'type'], components: [view, theme] });
  const rr = renderReport(rep);
  assert.equal(rr.renders, 45);
  assert.equal(rr.unknown, 35);
  assert.equal(rr.avoidable, 0);
  assert.equal(rr.score, 100); // 10 judged, 10 needed
  const row = rr.causes.find((c) => c.cause === 'unknown-props');
  assert.equal(row.class, 'unknown');
  assert.equal(row.avoidable, false);
  assert.equal(row.fix, null);
  assert.equal(rr.causes.find((c) => c.cause === 'unknown-context').class, 'unknown');
  assert.deepEqual(rr.notJudged.map((c) => [c.name, c.renders]), [['FormView', 30], ['Themed', 5]]);
  assert.equal(rr.notJudged[0].notCompared, '[formState (non-enumerable or symbol keys), renderField (a function created during render that may run while rendering: what it closes over cannot be seen)]');
  assert.equal(rr.notJudged[1].notCompared, '[ThemeContext (context)]');
  assert.equal(rr.components.find((c) => c.name === 'FormView').avoidable, 0);
  const text = formatRenderReport(rr).join('\n');
  assert.match(text, /0 of 45 renders were avoidable.* 35 could not be judged and are not in the score\./);
  assert.match(text, /unknown\s+unknown-props\s+30\s/);
  assert.match(text, /Not judged \(a value could not be compared, so these renders are neither needed nor avoidable here; read the code before changing it\):\n    FormView: 30 · \[formState \(non-enumerable or symbol keys\)/);
  // One run, from the collector's raw buckets: the same rule.
  assert.deepEqual(runScore([{ byStep: { type: { why: { 'unknown-props': 30, props: 10, 'unstable-props': 10 } } } }]), { score: 50, avoidable: 10, judged: 20 });
});

test('a report from a collector without the unknown buckets reads as before (no "Not judged" section)', () => {
  const rr = renderReport(app());
  assert.deepEqual(rr.notJudged, []);
  assert.doesNotMatch(formatRenderReport(rr).join('\n'), /Not judged/);
});

test('the injected collector and the render report agree on the causes: every bucket the bundle can emit has a row, and the other way round', async () => {
  const { RENDER_CAUSES } = await import('../skills/fix-rerenders/scripts/lib/render-report.mjs');
  const { renderBucket, AVOIDABLE } = await import('../skills/fix-rerenders/scripts/collector/values.js');
  const bundle = readFileSync(join(SCRIPTS_DIR, 'collector/collector.iife.js'), 'utf8');
  for (const cause of Object.keys(RENDER_CAUSES)) assert.ok(bundle.includes(`"${cause}"`) || bundle.includes(`\`${cause}\``) || bundle.includes(`'${cause}'`), `collector.iife.js never emits "${cause}" (rebuild it: node build-collector.mjs)`);
  // What the collector calls avoidable is exactly what the report scores as avoidable.
  assert.deepEqual([...AVOIDABLE].sort(), Object.keys(RENDER_CAUSES).filter((k) => RENDER_CAUSES[k][0] === true).sort());
  // Every answer of renderBucket is a known cause.
  const P = (over) => ({ changed: [], unstable: [], unknown: [], sameRef: false, ...over });
  const answers = [renderBucket(true, P(), []), renderBucket(false, P({ changed: ['a'] }), []), renderBucket(false, P(), [{}]), renderBucket(false, P({ unknown: ['a'] }), []),
    renderBucket(false, P(), [{ unknown: true }]), renderBucket(false, P({ changed: ['children'] }), []), renderBucket([{ eq: true }], P(), []), renderBucket(false, P(), [{ unstable: true }]),
    renderBucket(false, P({ unstable: ['a'] }), []), renderBucket(false, P({ sameRef: true }), []), renderBucket(false, P(), [])];
  for (const a of answers) assert.ok(RENDER_CAUSES[a], a);
  assert.equal(new Set(answers).size, 11); // + mount and remount, decided at mount time
});
