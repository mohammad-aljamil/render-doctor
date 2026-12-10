// What a change introduced, resolved or made worse (ci/findings-diff.mjs). The findings below
// have the shape diagnose.mjs writes for the demo app; one test runs the real diagnose.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { report, component, tmp, writeJson, runScript } from './helpers/report.mjs';
import { diffFindings, parseLocation, describeCause } from '../skills/fix-rerenders/scripts/ci/findings-diff.mjs';

// ---------- findings as diagnose.mjs writes them ----------
const rowF1F2 = (over = {}) => ({
  kind: 'avoidable-renders', symptom: 'memo-defeated-unstable-props', fix: 'F1+F2',
  causes: [{ symptom: 'memo-defeated-unstable-props', fix: 'F1', detail: 'props [style (object), onSelect (function)] are new references…' },
    { symptom: 'context-value-unstable', fix: 'F2', context: 'ThemeContext', detail: 'ThemeContext Provider passes a new object…' }],
  component: 'Row', location: 'src/App.jsx:42', definedAt: 'src/App.jsx:26', owner: 'List', instances: 400, props: ['style', 'onSelect'], context: 'ThemeContext',
  evidence: '400 × Row: 9600 avoidable re-renders/run (~0.141ms each).', impactMs: 1354.94, alsoFixedBy: 'P1', action: 'apply all listed fixes in one change', scope: 'app', id: 'P4', ...over,
});
const statsF4 = (over = {}) => ({
  kind: 'avoidable-renders', symptom: 'wasted-parent-render', fix: 'F4', causes: [{ symptom: 'wasted-parent-render', fix: 'F4', detail: 're-rendered with props identical to last time…' }],
  component: 'Stats', location: 'src/App.jsx:102', definedAt: 'src/App.jsx:19', owner: 'App', instances: 1, props: [],
  evidence: '1 × Stats: 13 avoidable re-renders/run (~9.364ms each).', impactMs: 121.73, alsoFixedBy: 'P2', action: 'apply the fix', scope: 'app', id: 'P7', ...over,
});
const statsF5 = (over = {}) => ({
  kind: 'cost', symptom: 'expensive-render', fix: 'F5', component: 'Stats', location: 'src/App.jsx:102', definedAt: 'src/App.jsx:19',
  evidence: 'Stats: 9.36ms per render (max 14.9ms), 13 renders/run.', impactMs: 121.73, alsoFixedBy: 'P2', action: 'Move heavy work out of the render body', scope: 'app', id: 'P8', ...over,
});
const statsMemoF15 = (over = {}) => ({
  kind: 'wasted-work', symptom: 'unstable-hook-deps', fix: 'F15', component: 'Stats', location: 'src/App.jsx:21', componentAt: 'src/App.jsx:102', definedAt: 'src/App.jsx:19',
  hook: { i: 0, kind: 'memo', name: 'Memo', label: 'useMemo `{ min, max, acc }` in Stats at src/App.jsx:21', deps: ['items', 'options'], unstableDeps: { 1: 13 }, depKinds: { 1: 'object' } },
  evidence: 'useMemo `{ min, max, acc }` in Stats at src/App.jsx:21 recomputed 13×/run', impactMs: 121.73, alsoFixedBy: 'P2', action: 'Make the dependencies stable', scope: 'app', id: 'P9', ...over,
});
const appF7 = (over = {}) => ({
  kind: 'root-cause', symptom: 'state-too-high', fix: 'F7', component: 'App', location: 'src/main.jsx:3', definedAt: 'src/App.jsx:82',
  stateHooks: { 'hook#0': { perRun: 11, last: 'string "hello world"', steps: { 'type-query': 11 } } },
  evidence: 'App state changed 13×/run; 8 component types are below it.', impactMs: 1030.75, action: 'Colocate the changing state', scope: 'app', id: 'P2', ...over,
});
const listF16 = (over = {}) => ({
  kind: 'root-cause', symptom: 'equal-value-update', fix: 'F16', component: 'List', location: 'src/App.jsx:38', componentAt: 'src/App.jsx:103', definedAt: 'src/App.jsx:35',
  hooks: [{ i: 0, label: 'useState `[pointer, setPointer]` in List at src/App.jsx:38', equalChangesPerRun: 12, changesPerRun: 14, last: 'object{inside}' }],
  evidence: 'useState `[pointer, setPointer]` in List at src/App.jsx:38 was set to a NEW object with the SAME content 12 of 14 times/run', impactMs: 1072.35, action: 'Do not store a new object', scope: 'app', id: 'P1', ...over,
});
const slowInput = { kind: 'interaction', symptom: 'slow-interaction', fix: 'F8', component: null, location: 'INPUT#q', step: 'type-query', evidence: 'Worst interaction: keypress on INPUT#q took 480ms', impactMs: 0, action: '…', scope: 'app', id: 'P20' };
const loadScript = { kind: 'load-only', symptom: 'long-script', fix: 'F10', component: null, location: '? @ /src/main.jsx [http://localhost:5173/src/main.jsx]', evidence: 'Script … spent 227.7ms/run', impactMs: 227.7, action: '…', scope: 'app', id: 'P21' };
const compilerHint = { kind: 'systemic', symptom: 'systemic-memoization', fix: 'F11', component: null, location: 'build config', evidence: '7 components with avoidable re-renders and React Compiler not detected.', impactMs: 0, action: '…', scope: 'app', id: 'P22' };

// One side: findings.json plus what the report and the render report say about each component.
// comps: name → [renders, selfMs, avoidable renders, renders in the commits it scheduled]
function side(findings, comps = {}) {
  const names = Object.keys(comps);
  return {
    findings: { findings },
    report: { components: names.map((name) => ({ name, renders: comps[name][0], selfMs: comps[name][1], ...(comps[name][3] != null ? { triggerAvoidablePerRun: comps[name][3] } : {}) })) },
    renderReport: { components: names.filter((n) => comps[n][2] != null).map((name) => ({ name, avoidable: comps[name][2] })), componentCount: names.filter((n) => comps[n][2] != null).length },
  };
}
const names = (xs) => xs.map((e) => `${e.component} ${e.fix}`);

// ---------- locations ----------
test('a location is a file and a line; the dev server origin and the bundle mark are not part of it', () => {
  assert.deepEqual(parseLocation('src/App.jsx:42'), { file: 'src/App.jsx', line: 42 });
  assert.deepEqual(parseLocation('src/App.jsx:42:7'), { file: 'src/App.jsx', line: 42 });
  assert.deepEqual(parseLocation('assets/index-abc.js:1 (bundle position)'), { file: 'assets/index-abc.js', line: 1 });
  assert.deepEqual(parseLocation('? @ /src/main.jsx [http://localhost:5173/src/main.jsx]'), { file: '? @ /src/main.jsx', line: null });
  assert.equal(parseLocation('http://localhost:5173/src/a.js:9').file, parseLocation('http://localhost:5186/src/a.js:12').file, 'two ports, one file');
  assert.deepEqual(parseLocation('?'), { file: null, line: null });
  assert.deepEqual(parseLocation(undefined), { file: null, line: null });
});

// ---------- matching ----------
test('the same findings on both sides are unchanged: nothing is introduced or resolved', () => {
  const all = [listF16(), appF7(), rowF1F2(), statsF4(), statsF5(), statsMemoF15()];
  const d = diffFindings(side(all), side(all));
  assert.deepEqual([d.new.length, d.resolved.length, d.worse.length, d.better.length], [0, 0, 0, 0]);
  assert.equal(d.unchanged.length, 6);
  assert.deepEqual(d.totals, { base: 6, head: 6 });
});

test('a finding whose line moved is the same finding', () => {
  const moved = [rowF1F2({ location: 'src/App.jsx:57', definedAt: 'src/App.jsx:41', id: 'P1' }), statsMemoF15({ location: 'src/App.jsx:36',
    hook: { ...statsMemoF15().hook, label: 'useMemo `{ min, max, acc }` in Stats at src/App.jsx:36' } })];
  const d = diffFindings(side([rowF1F2(), statsMemoF15()]), side(moved));
  assert.deepEqual([d.new.length, d.resolved.length], [0, 0]);
  assert.equal(d.unchanged.length, 2);
  assert.equal(d.unchanged[0].location, 'src/App.jsx:57', 'the head location is the one to open');
});

test('a finding only on head is introduced, with component, cause, fix id and line; one only on base is resolved', () => {
  const d = diffFindings(side([statsF4()]), side([rowF1F2()]));
  assert.deepEqual(names(d.new), ['Row F1+F2']);
  assert.deepEqual(names(d.resolved), ['Stats F4']);
  const row = d.new[0];
  assert.equal(row.location, 'src/App.jsx:42');
  assert.equal(row.headId, 'P4');
  assert.equal(row.baseId, null);
  assert.deepEqual(row.impactMs, { base: null, head: 1354.94 });
  assert.match(row.cause, /memo is defeated: props are new references with equal values \(`style`, `onSelect`\); context value is a new object with identical content \(`ThemeContext`\)/);
  assert.deepEqual(d.resolved[0].impactMs, { base: 121.73, head: null });
});

test('a component with the same finding at two places: each is matched to the nearest line, the third is new', () => {
  const at = (line, id) => statsF4({ component: 'Card', location: `src/Board.jsx:${line}`, id });
  const d = diffFindings(side([at(10, 'P1'), at(80, 'P2')]), side([at(84, 'P1'), at(12, 'P2'), at(200, 'P3')]));
  assert.equal(d.unchanged.length, 2);
  assert.deepEqual(d.new.map((e) => e.location), ['src/Board.jsx:200']);
  assert.deepEqual(d.unchanged.map((e) => [e.baseId, e.headId]).sort(), [['P1', 'P2'], ['P2', 'P1']]);
});

test('a finding that moved to another file with its component is still the same finding', () => {
  const d = diffFindings(side([statsF4()]), side([statsF4({ location: 'src/components/Dashboard.jsx:14' })]));
  assert.deepEqual([d.new.length, d.resolved.length, d.unchanged.length], [0, 0, 1]);
});

test('two hooks of one component are two findings: fixing one resolves that one only', () => {
  const effect = statsMemoF15({ location: 'src/App.jsx:30', hook: { i: 2, kind: 'effect', label: 'useEffect in Stats at src/App.jsx:30', deps: ['options'] }, id: 'P10' });
  const d = diffFindings(side([statsMemoF15(), effect]), side([effect]));
  assert.deepEqual(d.resolved.map((e) => e.cause), ['hook re-runs because a dependency is a new reference with the same value: useMemo `{ min, max, acc }`']);
  assert.equal(d.unchanged.length, 1);
  assert.equal(d.new.length, 0);
});

test('a cause that is gone is progress on the same finding, a cause that was added makes it worse', () => {
  const both = statsF4({ fix: 'F4+F1', causes: [...statsF4().causes, { symptom: 'unstable-props', fix: 'F1', detail: 'props [onSelect (function)]…' }], props: ['onSelect'] });
  const fewer = diffFindings(side([both]), side([statsF4()]));
  assert.deepEqual([fewer.new.length, fewer.resolved.length], [0, 0], 'not a resolved finding plus a new one');
  assert.deepEqual(names(fewer.better), ['Stats F4']);
  assert.deepEqual(fewer.better[0].removedFixes, ['F1']);
  const more = diffFindings(side([statsF4()]), side([both]));
  assert.deepEqual(names(more.worse), ['Stats F4+F1']);
  assert.deepEqual(more.worse[0].addedFixes, ['F1']);
  assert.equal(more.worse[0].basis, 'cause');
});

// ---------- worse / better: counts are exact, timings are not ----------
test('more avoidable renders of the same finding is worse, by the count', () => {
  const d = diffFindings(side([rowF1F2()], { Row: [10400, 1400, 9600] }), side([rowF1F2({ impactMs: 2800 })], { Row: [20000, 2900, 19200] }));
  assert.deepEqual(names(d.worse), ['Row F1+F2']);
  assert.equal(d.worse[0].basis, 'count');
  assert.deepEqual(d.worse[0].count, { base: 9600, head: 19200, what: 'avoidable renders' });
});

test('the same count with a different time is unchanged: a slower runner makes no finding worse', () => {
  const d = diffFindings(side([rowF1F2()], { Row: [10400, 1400, 9600] }), side([rowF1F2({ impactMs: 2400 })], { Row: [10400, 2500, 9600] }));
  assert.equal(d.worse.length, 0);
  assert.equal(d.unchanged.length, 1);
});

test('a root cause is judged by the renders in the commits it scheduled', () => {
  const d = diffFindings(side([appF7()], { App: [14, 30, null, 4460] }), side([appF7({ impactMs: 1100 })], { App: [14, 30, null, 9000] }));
  assert.deepEqual(names(d.worse), ['App F7']);
  assert.deepEqual(d.worse[0].count, { base: 4460, head: 9000, what: 'renders scheduled' });
  const fewer = diffFindings(side([appF7()], { App: [14, 30, null, 4460] }), side([appF7()], { App: [14, 30, null, 2000] }));
  assert.deepEqual(names(fewer.better), ['App F7']);
});

test('a cost finding is judged by time when the component renders as often: 25% and 2 ms beyond the measured drift', () => {
  const comps = { Stats: [14, 130] };
  const slower = (ms) => diffFindings(side([statsF5()], comps), side([statsF5({ impactMs: ms })], comps));
  assert.equal(slower(140).worse.length, 0, '+15% is inside what identical code shows on a runner');
  assert.deepEqual(names(slower(200).worse), ['Stats F5']);
  assert.equal(slower(200).worse[0].basis, 'time');
  assert.deepEqual(names(slower(60).better), ['Stats F5']);
  const drifted = diffFindings(side([statsF5()], comps), side([statsF5({ impactMs: 200 })], comps), { verdict: { machineDrift: { pct: 45 }, controlDrift: null } });
  assert.equal(drifted.worse.length, 0, 'the runner was 45% slower for head: +64% is not beyond 25% + 45%');
});

// What compare.mjs says about React render time (the two metrics the gate judges it by).
const gateSays = (status, drift = {}) => ({ metrics: [{ metric: 'interactionSelfMs', status }, { metric: 'reactSelfMs', status: 'same' }], machineDrift: null, controlDrift: null, ...drift });

test('time makes a finding worse only when the gate found React render time worse: a loaded runner blames nobody', () => {
  // Measured on identical code while the machine was busy: Stats F5 ~186 → ~297 ms, the gate said NO-CHANGE.
  const comps = { Stats: [14, 186] }, busy = { Stats: [14, 297] };
  const pair = (verdict) => diffFindings(side([statsF5({ impactMs: 186 }), statsMemoF15({ impactMs: 186 })], comps), side([statsF5({ impactMs: 297 }), statsMemoF15({ impactMs: 297 })], busy), { verdict });
  assert.deepEqual([pair(gateSays('same')).worse.length, pair(gateSays('same')).unchanged.length], [0, 2]);
  assert.deepEqual([pair(gateSays('worse?')).worse.length], [0], 'visible but not significant is not proof');
  assert.deepEqual(names(pair(gateSays('worse')).worse), ['Stats F5', 'Stats F15']);
  assert.equal(pair(gateSays('worse')).better.length, 0);
  const faster = (verdict) => diffFindings(side([statsF5({ impactMs: 297 })], busy), side([statsF5({ impactMs: 186 })], comps), { verdict });
  assert.equal(faster(gateSays('same')).better.length, 0);
  assert.deepEqual(names(faster(gateSays('better')).better), ['Stats F5']);
});

test('a cost finding on one side only needs the gate too: same renders and no change in React render time is a threshold', () => {
  const base = side([], { Stats: [14, 12] }), head = side([statsF5({ impactMs: 21 })], { Stats: [14, 21] }); // 0.86 → 1.5 ms per render
  assert.deepEqual(names(diffFindings(base, head, { verdict: gateSays('same') }).withinNoise), ['Stats F5']);
  assert.deepEqual(names(diffFindings(base, head, { verdict: gateSays('worse') }).new), ['Stats F5']);
  assert.deepEqual(names(diffFindings(head, base, { verdict: gateSays('same') }).withinNoise), ['Stats F5']);
  assert.deepEqual(names(diffFindings(head, base, { verdict: gateSays('better') }).resolved), ['Stats F5']);
  // More renders is a count: it needs no confirmation.
  assert.deepEqual(names(diffFindings(side([], { Stats: [2, 2] }), head, { verdict: gateSays('same') }).new), ['Stats F5']);
});

test('the renders a root cause scheduled move with batching: 21% apart on identical code is unchanged, twice as many is worse', () => {
  const queryInfo = appF7({ component: 'QueryInfo', location: 'src/App.jsx:100' });
  const same = diffFindings(side([queryInfo], { QueryInfo: [25, 10, null, 971] }), side([{ ...queryInfo, impactMs: 939 }], { QueryInfo: [25, 12, null, 1179] }), { verdict: gateSays('same') });
  assert.deepEqual([same.worse.length, same.unchanged.length], [0, 1]);
  const twice = diffFindings(side([queryInfo], { QueryInfo: [25, 10, null, 971] }), side([queryInfo], { QueryInfo: [25, 12, null, 2100] }), { verdict: gateSays('same') });
  assert.deepEqual(names(twice.worse), ['QueryInfo F7']);
  // On one side only, having scheduled about as many renders on the other: a threshold, not a change.
  const flip = diffFindings(side([], { QueryInfo: [25, 10, null, 971] }), side([queryInfo], { QueryInfo: [25, 12, null, 1179] }), { verdict: gateSays('same') });
  assert.deepEqual([flip.new.length, flip.withinNoise.length], [0, 1]);
});

test('without reports there are no counts: time decides, with the same margin', () => {
  const d = diffFindings({ findings: { findings: [rowF1F2()] } }, { findings: { findings: [rowF1F2({ impactMs: 2800 })] } });
  assert.deepEqual(names(d.worse), ['Row F1+F2']);
  assert.equal(d.worse[0].basis, 'time');
  assert.equal(d.countsAvailable, false);
});

// ---------- thresholds: a finding that only crossed one is not attributed to the change ----------
test('a cost finding only on head, for a component that did the same work on base, is within noise and not introduced', () => {
  // Stats costs 0.98 ms per render on base (under diagnose.mjs's 1 ms) and 1.03 ms on head.
  const d = diffFindings(side([], { Stats: [14, 13.7] }), side([statsF5({ impactMs: 14.4 })], { Stats: [14, 14.4] }));
  assert.equal(d.new.length, 0);
  assert.deepEqual(names(d.withinNoise), ['Stats F5']);
  assert.equal(d.withinNoise[0].side, 'head');
});

test('the same finding is introduced when the component really does more', () => {
  const more = diffFindings(side([], { Stats: [14, 13.7] }), side([statsF5()], { Stats: [14, 130] }));
  assert.deepEqual(names(more.new), ['Stats F5'], '9× the render time');
  const oftener = diffFindings(side([], { Stats: [2, 13.7] }), side([statsF5()], { Stats: [14, 14] }));
  assert.deepEqual(names(oftener.new), ['Stats F5'], 'renders 7× as often');
  const added = diffFindings(side([], {}), side([statsF5()], { Stats: [14, 14] }));
  assert.deepEqual(names(added.new), ['Stats F5'], 'a component base does not have');
});

test('an avoidable-render finding only on base is resolved unless head still wastes as many renders', () => {
  const resolved = diffFindings(side([statsF4()], { Stats: [14, 130, 13] }), side([], { Stats: [1, 9, 0] }));
  assert.deepEqual(names(resolved.resolved), ['Stats F4']);
  const still = diffFindings(side([statsF4()], { Stats: [14, 130, 13] }), side([], { Stats: [14, 128, 13] }));
  assert.equal(still.resolved.length, 0);
  assert.deepEqual(still.withinNoise.map((e) => e.side), ['base']);
});

test('a finding without a count of its own is never called noise', () => {
  // A hook that started to re-run: the component renders exactly as often as before.
  const hook = diffFindings(side([], { Stats: [14, 130, 0] }), side([statsMemoF15()], { Stats: [14, 131, 0] }));
  assert.deepEqual(names(hook.new), ['Stats F15']);
  // A remount finding whose component has no avoidable renders in the render report (count 0).
  const footer = { kind: 'avoidable-renders', symptom: 'component-defined-in-render', fix: 'F13', component: 'Footer', location: 'src/App.jsx:104', impactMs: 3.2, id: 'P16' };
  const gone = diffFindings(side([footer], { Footer: [14, 3.3, 0] }), side([], { Footer: [14, 3.1, 0] }));
  assert.deepEqual(names(gone.resolved), ['Footer F13']);
});

// ---------- what is left out ----------
test('the page load, browser-timing findings and the compiler hint are counted, not attributed', () => {
  // A long script during the journey is a cost finding without a component: read from long frames alone.
  const journeyScript = { ...loadScript, kind: 'cost', location: '? @ ? [PerformanceObserverCallback]', id: 'P23' };
  const d = diffFindings(side([statsF4()]), side([statsF4(), slowInput, loadScript, compilerHint, journeyScript]));
  assert.deepEqual([d.new.length, d.resolved.length], [0, 0]);
  assert.deepEqual(d.leftOut, { base: 0, head: 4 });
  assert.deepEqual(d.totals, { base: 1, head: 1 });
});

test('the copy of a finding at another creation site (duplicateOf) is not counted twice', () => {
  const d = diffFindings(side([]), side([statsF4(), statsF4({ location: 'src/Other.jsx:9', id: 'P8', duplicateOf: 'P7' })]));
  assert.equal(d.new.length, 1);
});

test('findings keep the order of diagnose.mjs (root causes first), and third-party ones say so', () => {
  const lib = statsF4({ component: 'DataGrid', location: 'node_modules/grid/dist/index.js:900', thirdParty: true, scope: undefined, id: 'P9' });
  const d = diffFindings(side([]), side([listF16(), appF7(), rowF1F2(), lib]));
  assert.deepEqual(names(d.new), ['List F16', 'App F7', 'Row F1+F2', 'DataGrid F4']);
  assert.deepEqual(d.new.map((e) => e.scope), ['app', 'app', 'app', 'third-party']);
});

test('missing or malformed input gives an empty diff, and fields this version does not know are ignored', () => {
  const empty = diffFindings(null, undefined);
  assert.deepEqual([empty.new, empty.resolved, empty.worse, empty.unchanged], [[], [], [], []]);
  const odd = diffFindings({ findings: { findings: [null, 'x', { kind: 'avoidable-renders', symptom: 'brand-new-symptom', fix: 'F99', component: 'X', location: 'src/x.tsx:1', impactMs: 3, futureField: { a: 1 } }] } }, { findings: {} });
  assert.deepEqual(names(odd.resolved), ['X F99']);
  assert.equal(odd.resolved[0].cause, 'brand new symptom');
});

test('the cause line names the hook call without repeating component and place', () => {
  assert.equal(describeCause(listF16()), 'state is set to a new object with the same content: useState `[pointer, setPointer]`');
  assert.equal(describeCause(appF7()), 'state lives too high: every update re-renders the subtree below it');
  const hookInCustomHook = statsMemoF15({ hook: { label: 'useEffect inside useWindowWidth (src/App.jsx:74), called from App at src/App.jsx:86' } });
  assert.match(describeCause(hookInCustomHook), /: useEffect inside useWindowWidth \(src\/App\.jsx:74\), called from App$/);
});

// ---------- through the real diagnose.mjs ----------
function diagnosed(rep) {
  const dir = tmp();
  const out = join(dir, 'findings.json');
  const r = runScript('diagnose.mjs', [writeJson(dir, 'report.json', rep), '--out', out]);
  assert.equal(r.code, 0, r.stderr);
  return { findings: JSON.parse(readFileSync(out, 'utf8')), report: rep };
}
const app = (extra = []) => report({ steps: ['load', 'type'], components: [
  component({ name: 'App', line: 3, owner: null, renders: 13, selfMs: 7, updatesPerRun: 12, reasonsPerRun: { state: 12 }, stateHooks: { 'hook#0': { perRun: 11, last: 'string "hello"', steps: { type: 11 } } } }),
  component({ name: 'Header', line: 46, owner: 'App', renders: 2, selfMs: 0.2, updatesPerRun: 1, reasonsPerRun: { props: 1 } }),
  ...extra] });

test('diagnose.mjs output of a base and a head: the wasted re-renders the head added are the introduced findings', () => {
  const stats = component({ name: 'Stats', line: 50, owner: 'App', instances: 1, renders: 13, selfMs: 39, maxSelfMs: 3.9, updatesPerRun: 12, reasonsPerRun: { 'parent-equal-props': 12 } });
  const d = diffFindings(diagnosed(app()), diagnosed(app([stats])));
  const added = d.new.filter((e) => e.component === 'Stats');
  assert.ok(added.length >= 1, JSON.stringify(d.new));
  assert.ok(added.some((e) => /F4/.test(e.fix) && e.location === 'src/App.jsx:50'), JSON.stringify(added));
  assert.equal(d.resolved.length, 0);
  const back = diffFindings(diagnosed(app([stats])), diagnosed(app()));
  assert.ok(back.resolved.some((e) => e.component === 'Stats' && /F4/.test(e.fix)));
  assert.equal(back.new.length, 0);
});
