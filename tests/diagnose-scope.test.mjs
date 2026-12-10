// What diagnose.mjs ranks, and that a finding's causes, count and advice agree with each other:
//  - findings are computed from the interactions (what the gate judges), not from numbers that
//    include the page load;
//  - a component that is not memoized and gets new-but-equal props needs memo AND stable props;
//  - a cascade through a store, or without React's updater tracking, says how sure it is;
//  - a render whose props could not be compared is never counted as avoidable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { report, component, tmp, writeJson, runScript, flat, stepBuckets as step } from './helpers/report.mjs';
import { scopeComponents, stepComponents, interactionComponents } from '../skills/fix-rerenders/scripts/lib/steps.mjs';

function diagnose(rep, extra = []) {
  const dir = tmp();
  const out = join(dir, 'findings.json');
  const r = runScript('diagnose.mjs', [writeJson(dir, 'report.json', rep), '--out', out, ...extra]);
  assert.equal(r.code, 0, r.stderr);
  return { ...r, json: JSON.parse(readFileSync(out, 'utf8')) };
}
// The finding on a component: the one with that symptom, or its avoidable-renders finding.
const of = (json, name, symptom) => json.findings.find((f) => f.component === name
  && (symptom ? f.symptom === symptom || (f.causes || []).some((c) => c.symptom === symptom) : !!f.causes));

// ---------- the interactions are what is ranked ----------
// Sidebar re-renders for nothing 40 times while the page loads (data arriving) and twice during
// the journey. Splash only ever renders while the page loads.
function loadHeavy() {
  const sidebar = component({ name: 'Sidebar', line: 20, renders: 43, selfMs: 86, maxSelfMs: 2, updatesPerRun: 42, reasonsPerRun: { 'parent-equal-props': 42 },
    stepsPerRun: { load: 41, type: 2 },
    byStep: { load: step({ mount: 1, parent: 40 }, { 'parent-equal-props': 40 }, { msEach: 2 }), type: step({ parent: 2 }, { 'parent-equal-props': 2 }, { msEach: 2 }) } });
  const splash = component({ name: 'Splash', line: 30, renders: 31, selfMs: 62, maxSelfMs: 2, updatesPerRun: 30, reasonsPerRun: { 'parent-equal-props': 30 },
    stepsPerRun: { load: 31 }, byStep: { load: step({ mount: 1, parent: 30 }, { 'parent-equal-props': 30 }, { msEach: 2 }) } });
  return report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(200) }, components: [sidebar, splash] });
}

test('a finding counts the interactions only: 2 wasted renders during the journey, not the 42 of the whole run', () => {
  const r = diagnose(loadHeavy());
  assert.equal(r.json.scope, 'interactions');
  const f = of(r.json, 'Sidebar', 'wasted-parent-render');
  assert.match(f.evidence, /Sidebar: 2 avoidable re-renders\/run/);
  assert.equal(f.impactMs, 4); // 2 renders × 2 ms: what a fix can win at the gate (the whole run would say 84)
  assert.equal(f.kind, 'avoidable-renders');
  assert.match(r.stdout, /Component findings count the interactions only, as the gate does/);
});

test('a component that renders only while the page loads keeps its load numbers and is ranked last as load-only', () => {
  const r = diagnose(loadHeavy());
  const f = of(r.json, 'Splash', 'wasted-parent-render');
  assert.equal(f.kind, 'load-only');
  assert.match(f.evidence, /30 avoidable re-renders\/run/);
  assert.match(f.action, /^\(Load\/mount only/);
  const ids = r.json.findings.map((x) => x.component);
  assert.ok(ids.indexOf('Sidebar') < ids.indexOf('Splash'));
});

test('expensive-render and large-list are judged on interaction renders: a slow mount during the load is not a finding', () => {
  // Grid: 300 ms to mount 200 cells while the page loads; during the journey it re-renders 3 times at 0.2 ms.
  const grid = component({ name: 'Grid', line: 40, renders: 4, selfMs: 300.6, maxSelfMs: 300, updatesPerRun: 3, reasonsPerRun: { props: 3 }, stepsPerRun: { load: 1, type: 3 },
    byStep: { load: { ...step({ mount: 1 }, {}, { msEach: 300 }), maxSelfMs: 300 }, type: step({ props: 3 }, { props: 3 }, { msEach: 0.2 }) } });
  const rep = report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(400) }, components: [grid] });
  assert.equal(of(diagnose(rep).json, 'Grid', 'expensive-render'), undefined);
  // Asked for the load by name, the mount is there.
  const load = diagnose(rep, ['--step', 'load']);
  assert.equal(load.json.scope, 'step');
  assert.ok(of(load.json, 'Grid', 'expensive-render'));
});

test('reports without per-step data, and scenarios without a step, are ranked on the whole run as before', () => {
  const old = report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(200) },
    components: [component({ name: 'Sidebar', line: 20, renders: 43, selfMs: 86, updatesPerRun: 42, reasonsPerRun: { 'parent-equal-props': 42 } })] });
  const r = diagnose(old);
  assert.equal(r.json.scope, 'run');
  assert.match(of(r.json, 'Sidebar', 'wasted-parent-render').evidence, /42 avoidable re-renders\/run/);
  const noJourney = loadHeavy();
  noJourney.steps = ['load'];
  noJourney.components = [noJourney.components[1]];
  assert.equal(diagnose(noJourney).json.scope, 'run');
});

// ---------- lib/steps.mjs ----------
test('scopeComponents adds up the steps asked for and nothing else', () => {
  const c = component({ name: 'Row', memo: true, instances: 400, triggersPerRun: 5,
    unstablePropKinds: { style: 'object', onSelect: 'function' }, unknownPropKinds: { renderCell: 'function' },
    stateHooks: { 'hook#0': { perRun: 7, last: 'number 1', steps: { load: 1, type: 4, hover: 2 } } },
    cascadeSteps: { load: 1, hover: 2 },
    triggerByStep: { load: { commits: 1, renders: 10, ms: 1, avoidable: 0, avoidableMs: 0 }, type: { commits: 3, renders: 30, ms: 3, avoidable: 20, avoidableMs: 2 }, hover: { commits: 1, renders: 5, ms: 0.5, avoidable: 5, avoidableMs: 0.5 } },
    hooks: [{ i: 0, kind: 'memo', byStep: { type: { recomputesPerRun: 4, unstablePerRun: 4, unstableDeps: { 1: 4 } }, hover: { recomputesPerRun: 2, unstablePerRun: 1, unstableDeps: { 1: 1 } }, load: { recomputesPerRun: 9 } } }],
    byStep: {
      load: step({ mount: 400 }, {}, { maxPerCommit: 400 }),
      type: step({ 'unstable-props': 800, 'unknown-props': 40 }, { 'unstable-props': 800, 'unknown-props': 40 }, { maxPerCommit: 400, unstableProps: { style: 800 }, unknownProps: { renderCell: 40 }, cascadeMs: 1 }),
      hover: step({ 'unstable-props': 100, mount: 2 }, { 'unstable-props': 100 }, { maxPerCommit: 100, unstableProps: { onSelect: 100 }, cascadeMs: 2, newTypes: 1 }),
    } });
  const [x] = scopeComponents([c], ['type', 'hover']);
  assert.equal(x.renders, 942);
  assert.equal(x.updatesPerRun, 940);
  assert.equal(x.mountsPerRun, 2);
  assert.equal(x.selfMs, 94.2);
  assert.deepEqual(x.whyPerRun, { 'unstable-props': 900, 'unknown-props': 40, mount: 2 });
  assert.deepEqual(x.reasonsPerRun, { 'unstable-props': 900, 'unknown-props': 40 });
  assert.deepEqual(x.unstableProps, { style: 800, onSelect: 100 });
  assert.deepEqual(x.unknownProps, { renderCell: 40 });
  assert.deepEqual(x.unknownPropKinds, { renderCell: 'function' });
  assert.deepEqual(x.stepsPerRun, { type: 840, hover: 102 });
  assert.equal(x.maxPerCommit, 400);
  assert.equal(x.stateHooks['hook#0'].perRun, 6);
  assert.deepEqual(x.stateHooks['hook#0'].steps, { type: 4, hover: 2 });
  assert.equal(x.triggersPerRun, 4);
  assert.equal(x.triggerAvoidablePerRun ?? null, null); // the report did not have the whole-run field: not invented
  assert.equal(x.cascadeSetsPerRun, 2);
  assert.equal(x.cascadeMsPerRun, 3);
  assert.equal(x.interactionMountsPerRun, 2);
  assert.equal(x.interactionTypesPerRun, 1);
  assert.equal(x.hooks[0].recomputesPerRun, 6);
  assert.deepEqual(x.hooks[0].unstableDeps, { 1: 5 });
  // One step is the same thing with one step, and a step without renders has no component.
  assert.equal(stepComponents([c], 'hover')[0].renders, 102);
  assert.deepEqual(scopeComponents([c], ['idle']), []);
});

test('interactionComponents keeps every component in order: interaction numbers, or load numbers for a load-only one', () => {
  const both = component({ name: 'A', byStep: { load: step({ mount: 1, parent: 40 }), type: step({ parent: 2 }) } });
  const loadOnly = component({ name: 'B', line: 11, byStep: { load: step({ mount: 1, parent: 30 }) } });
  const bare = component({ name: 'C', line: 12 }); // no per-step data at all
  const [a, b, c] = interactionComponents([both, loadOnly, bare], ['load', 'type']);
  assert.deepEqual(a.whyPerRun, { parent: 2 });
  assert.deepEqual(a.stepsPerRun, { type: 2 });
  assert.deepEqual(b.stepsPerRun, { load: 31 });
  assert.equal(b.updatesPerRun, 30);
  assert.equal(c, bare);
});

// ---------- F4 and F1 on a component that is not memoized ----------
const card = (over) => component({ name: 'Card', line: 70, owner: 'Board', renders: 61, selfMs: 61, updatesPerRun: 60, ...over });

test('not memoized, some renders with identical props and some with new-but-equal props: memo AND stable props, one finding', () => {
  const c = card({ reasonsPerRun: { 'parent-equal-props': 20, 'unstable-props': 40 }, unstableProps: { style: 40, onOpen: 40 }, unstablePropKinds: { style: 'object', onOpen: 'function' },
    byStep: { load: step({ mount: 1 }), type: step({ parent: 20, 'unstable-props': 40 }, { 'parent-equal-props': 20, 'unstable-props': 40 }, { msEach: 1, unstableProps: { style: 40, onOpen: 40 } }) } });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [c] })).json, 'Card');
  assert.equal(f.symptom, 'wasted-parent-render');
  assert.equal(f.fix, 'F4+F1');
  assert.deepEqual(f.causes.map((x) => x.symptom), ['wasted-parent-render', 'unstable-props']);
  assert.match(f.evidence, /60 avoidable re-renders\/run/);
  assert.match(f.evidence, /Causes must be fixed TOGETHER/);
  assert.match(f.causes[0].detail, /memo it AND apply the F1 fix below in the same change \(memo alone is defeated by the new-but-equal props\)/);
  assert.match(f.causes[1].detail, /props \[style \(object\), onOpen \(function\)\] were new references with equal values in 40 of these renders/);
  assert.equal(f.impactMs, 60);
});

test('not memoized and ONLY new-but-equal props: it is a finding (the render report lists it under F1), with both fixes', () => {
  const c = card({ reasonsPerRun: { 'unstable-props': 60 }, unstableProps: { style: 60 }, unstablePropKinds: { style: 'object' },
    byStep: { load: step({ mount: 1 }), type: step({ 'unstable-props': 60 }, { 'unstable-props': 60 }, { msEach: 1, unstableProps: { style: 60 } }) } });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [c] })).json, 'Card');
  assert.equal(f.fix, 'F4+F1');
  assert.match(f.causes[0].detail, /with no prop that really changed because Board re-rendered/);
});

test('memoized: the cause is F1 alone; identical props alone: F4 alone', () => {
  const memo = card({ memo: true, reasonsPerRun: { 'unstable-props': 60 }, unstableProps: { style: 60 }, unstablePropKinds: { style: 'object' },
    byStep: { load: step({ mount: 1 }), type: step({ 'unstable-props': 60 }, { 'unstable-props': 60 }, { msEach: 1, unstableProps: { style: 60 } }) } });
  const plain = card({ name: 'Plain', line: 71, reasonsPerRun: { 'parent-equal-props': 60 },
    byStep: { load: step({ mount: 1 }), type: step({ parent: 60 }, { 'parent-equal-props': 60 }, { msEach: 1 }) } });
  const json = diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(200) }, components: [memo, plain] })).json;
  assert.equal(of(json, 'Card').fix, 'F1');
  assert.equal(of(json, 'Card').symptom, 'memo-defeated-unstable-props');
  assert.equal(of(json, 'Plain').fix, 'F4');
  assert.doesNotMatch(of(json, 'Plain').causes[0].detail, /F1 fix below/);
});

test('renders whose props could not be compared are not in the avoidable count', () => {
  // 50 renders got a new renderCell (a function that may run during render): not judged.
  const c = card({ reasonsPerRun: { 'parent-equal-props': 10, 'unknown-props': 50 },
    byStep: { load: step({ mount: 1 }), type: step({ parent: 10, 'unknown-props': 50 }, { 'parent-equal-props': 10, 'unknown-props': 50 }, { msEach: 1, unknownProps: { renderCell: 50 } }) } });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [c] })).json, 'Card');
  assert.match(f.evidence, /10 avoidable re-renders\/run/);
  assert.equal(f.impactMs, 10);
  // A report without buckets: the same answer from the reasons.
  const old = card({ reasonsPerRun: { 'parent-equal-props': 10, 'unknown-props': 50 } });
  assert.match(of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [old] })).json, 'Card').evidence, /10 avoidable re-renders\/run/);
});

// ---------- advice that cannot break the app ----------
test('a function prop: the advice is useCallback with EVERY value it reads, never a shorter dependency array', () => {
  const row = component({ name: 'Row', line: 30, memo: true, renders: 101, selfMs: 50, updatesPerRun: 100, reasonsPerRun: { 'unstable-props': 100 },
    unstableProps: { onSelect: 100 }, unstablePropKinds: { onSelect: 'function' } });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [row] })).json, 'Row');
  assert.match(f.causes[0].detail, /useCallback in the owner with EVERY value the function reads in its dependency array \(react-hooks\/exhaustive-deps must stay clean/);
  assert.match(f.causes[0].detail, /a function whose dependencies change on every render has to change, and then this render is needed/);
});

test('F15: a function dependency says what cannot be seen, and the action forbids shortening the array', () => {
  const c = component({ name: 'Search', line: 12, renders: 21, selfMs: 10, updatesPerRun: 20, hooksNamed: true,
    hooks: [{ i: 1, kind: 'effect', name: 'Effect', site: { file: 'src/Search.jsx', line: 14 }, deps: ['fetchResults'], runsPerRun: 20, unstablePerRun: 20, unstableDeps: { 0: 20 }, depKinds: { 0: 'function' } }] });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [c] })).json, 'Search', 'unstable-hook-deps');
  assert.match(f.evidence, /one that comes from useCallback\/useMemo is counted only when its own dependencies were equal by value, one created during render is always counted, and what that one closes over cannot be seen/);
  assert.match(f.action, /wrap it in useCallback listing every value it reads/);
  assert.match(f.action, /Never remove or shorten a dependency array to silence this/);
});

test('F16 no longer asks the agent to rule out mutation: a mutated-then-copied value is not reported at all', () => {
  const c = component({ name: 'List', line: 60, renders: 31, selfMs: 30, updatesPerRun: 30, reasonsPerRun: { state: 30 }, triggersPerRun: 30, triggerRendersPerRun: 300, triggerMsPerRun: 30,
    hooks: [{ i: 0, kind: 'state', name: 'State', variable: '[pointer, setPointer]', changesPerRun: 30, equalChangesPerRun: 30, last: 'object{inside}' }] });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [c] })).json, 'List', 'equal-value-update');
  assert.match(f.action, /compared as it was when it rendered, so a value that is mutated in place and then copied is not reported here/);
  assert.doesNotMatch(f.action, /First check that the code does not mutate/);
});

test('F12 says what is not counted (a key changed on purpose) and how many such resets were left out', () => {
  const tag = component({ name: 'Tag', line: 83, renders: 133, selfMs: 13, mountsPerRun: 133, updatesPerRun: 0, interactionMountsPerRun: 132, sameDataRemountsPerRun: 120, keyedResetsPerRun: 12,
    sampleKeys: ['0.42'], interactionTypesPerRun: 0, typeCount: 1 });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [tag] })).json, 'Tag', 'remount-unstable-key');
  assert.match(f.evidence, /in one commit React unmounted an instance and mounted a new one that the same owner gave the SAME data/);
  assert.match(f.evidence, /A key changed on purpose to reset a component is not counted .*: 12 such resets\/run were left out/);
  assert.match(f.action, /If the key is changed on purpose to reset Tag \(the `key=\{version\}` pattern\), that remount is the feature: leave it/);
});

// ---------- cascades: who is blamed, and how sure ----------
const cascading = (over) => component({ name: 'Total', line: 90, renders: 25, selfMs: 12, updatesPerRun: 24, reasonsPerRun: { state: 24 }, cascadeSetsPerRun: 12, cascadeMsPerRun: 6,
  cascadeSteps: { type: 12 }, triggersPerRun: 12, triggerRendersPerRun: 12, triggerMsPerRun: 6, ...over });

test('a cascade in a component whose own state changed, with React naming who scheduled it: high confidence', () => {
  const c = cascading({ hooks: [{ i: 0, kind: 'state', name: 'State', variable: '[total, setTotal]', changesPerRun: 12, equalChangesPerRun: 0 }] });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [c] })).json, 'Total', 'cascading-update');
  assert.equal(f.confidence, 'high');
  assert.match(f.evidence, /an effect, layout effect or ref callback called setState/);
  assert.match(f.action, /Find the useEffect\/useLayoutEffect in Total/);
});

test('a cascade through a store: the component is a reader, the writer may be elsewhere, and the finding says so', () => {
  const c = cascading({ hooks: [{ i: 0, kind: 'store', name: 'SyncExternalStore', path: ['CartStore'], via: { file: 'src/Total.jsx', line: 6 }, changesPerRun: 12, equalChangesPerRun: 0 }] });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [c] })).json, 'Total', 'cascading-update');
  assert.equal(f.confidence, 'low');
  assert.match(f.evidence, /because a store it reads changed \(useSyncExternalStore inside useCartStore, called from Total at src\/Total\.jsx:6\)/);
  assert.match(f.evidence, /possibly in ANOTHER component \(a store's readers schedule the update, so the writer is not named\)/);
  assert.match(f.evidence, /Low confidence: a timer or network callback that writes to the store at that moment looks the same/);
  assert.match(f.action, /it need not be in Total/);
  assert.doesNotMatch(f.action, /Find the useEffect\/useLayoutEffect in Total/);
});

test('a cascade measured without updater tracking (React 17, production) is low confidence and says why', () => {
  const c = cascading({ triggersPerRun: null, triggerRendersPerRun: null, triggerMsPerRun: null,
    hooks: [{ i: 0, kind: 'state', name: 'State', changesPerRun: 12, equalChangesPerRun: 0 }] });
  const f = of(diagnose(report({ steps: ['load', 'type'], metrics: { reactSelfMs: flat(100) }, components: [c] })).json, 'Total', 'cascading-update');
  assert.equal(f.confidence, 'low');
  assert.match(f.evidence, /this React build does not report who scheduled an update, so a timer or network callback that calls setState right after a commit looks the same/);
});
