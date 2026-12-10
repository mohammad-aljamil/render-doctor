// lib/cpu-profile.mjs: CPU profiles of the scenario steps (measure.mjs --profile), without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileFrames, summarizeProfiles, classifyFile, heaviestStep, formatProfile, COLLECTOR_URL } from '../skills/fix-rerenders/scripts/lib/cpu-profile.mjs';

const ORIGIN = 'http://localhost:5173';
const fr = (functionName, url = '', lineNumber = 0) => ({ functionName, scriptId: '1', url, lineNumber, columnNumber: 0 });
// A CDP Profiler.Profile from a list of nodes and how many 1 ms samples land in each.
function profile(nodes, hits) {
  const samples = [];
  for (const [id, n] of hits) for (let i = 0; i < n; i++) samples.push(id);
  return { nodes, startTime: 0, endTime: samples.length * 1000, samples, timeDeltas: samples.map((_, i) => (i ? 1000 : 0)) };
}
const REACT_DOM = `${ORIGIN}/node_modules/.vite/deps/react-dom_client.js?v=1`;
const DATE_FNS = `${ORIGIN}/node_modules/.vite/deps/date-fns.js?v=1`;
const LIST = `${ORIGIN}/src/List.jsx?t=1`;
// root ─ (program), (idle), (garbage collector)
//      ├ dispatchEvent [react-dom] ─ onChange [app] ─ filterRows [app] ─ sort (built-in)
//      │                           │               └ format [date-fns]
//      │                           └ beginWork [react-dom]
//      └ collector [measurement] ─ (built-in)
const NODES = [
  { id: 1, callFrame: fr('(root)'), children: [2, 3, 9, 11, 12] },
  { id: 2, callFrame: fr('(program)') },
  { id: 3, callFrame: fr('dispatchEvent', REACT_DOM, 100), children: [4, 8] },
  { id: 4, callFrame: fr('onChange', LIST, 40), children: [5, 6] },
  { id: 5, callFrame: fr('filterRows', LIST, 8), children: [7] },
  { id: 6, callFrame: fr('format', DATE_FNS, 500) },
  { id: 7, callFrame: fr('sort') },
  { id: 8, callFrame: fr('beginWork', REACT_DOM, 900) },
  { id: 9, callFrame: fr('onCommitFiberRoot', COLLECTOR_URL, 3), children: [10] },
  { id: 10, callFrame: fr('') },
  { id: 11, callFrame: fr('(idle)') },
  { id: 12, callFrame: fr('(garbage collector)') },
];
const HITS = [[5, 10], [7, 6], [6, 8], [8, 20], [2, 4], [12, 2], [10, 5], [11, 30]];
// Original positions, as measure.mjs maps them (app files mapped; react-dom left unmapped here).
const MAPPED = new Map([
  [`${LIST}|40|0|onChange`, { file: 'src/List.jsx', line: 41, name: 'onChange', mapped: true }],
  [`${LIST}|8|0|filterRows`, { file: 'src/List.jsx', line: 9, name: 'filterRows', mapped: true }],
  [`${DATE_FNS}|500|0|format`, { file: 'node_modules/date-fns/format.js', line: 12, name: 'format', mapped: true }],
]);

test('every sampled code location is listed once, without built-ins, idle or the collector', () => {
  const frames = profileFrames([profile(NODES, HITS), profile(NODES, HITS)]);
  assert.deepEqual(frames.map((f) => f.name).sort(), ['beginWork', 'dispatchEvent', 'filterRows', 'format', 'onChange']);
  assert.deepEqual(frames.find((f) => f.name === 'filterRows'), { key: `${LIST}|8|0|filterRows`, url: LIST, name: 'filterRows', line: 9, col: 1 });
});

test('CPU time is split into your code, React, libraries, browser work and GC; idle and the collector are left out', () => {
  const s = summarizeProfiles([profile(NODES, HITS)], MAPPED);
  assert.equal(s.cpuMs, 50);
  assert.equal(s.measurementMs, 5);
  assert.deepEqual(s.categories.map((c) => [c.category, c.ms, c.pct]),
    [['react', 20, 40], ['app', 16, 32], ['library', 8, 16], ['browser', 4, 8], ['gc', 2, 4]]);
});

test('the heaviest functions name the file:line, and library time names the function of yours that called it', () => {
  const s = summarizeProfiles([profile(NODES, HITS)], MAPPED);
  assert.deepEqual(s.functions.map((f) => [f.name, f.selfMs, f.totalMs]), [['filterRows', 10, 16], ['format', 8, 8], ['sort (built-in)', 6, 6]]);
  const [filterRows, format, sort] = s.functions;
  assert.deepEqual([filterRows.category, filterRows.location, filterRows.via], ['app', 'src/List.jsx:9', null]);
  assert.deepEqual([format.category, format.pkg, format.location], ['library', 'date-fns', 'node_modules/date-fns/format.js:12']);
  assert.deepEqual(format.via, { name: 'onChange', location: 'src/List.jsx:41', ms: 8 });
  // A built-in is filed under its caller, and named with it.
  assert.deepEqual([sort.category, sort.location, sort.via], ['app', 'in filterRows src/List.jsx:9', null]);
  // React's own functions are not in the list: their time is the renders themselves.
  assert.ok(!s.functions.some((f) => f.category === 'react'));
  assert.deepEqual(s.app.map((f) => [f.name, f.totalMs]), [['onChange', 24], ['filterRows', 16]]);
  assert.deepEqual(s.packages, [{ pkg: 'date-fns', ms: 8, pct: 16, via: { name: 'onChange', location: 'src/List.jsx:41', ms: 8 } }]);
});

test('profiles of the same step add up; a recursive function is counted once per sample in its total', () => {
  const rec = [
    { id: 1, callFrame: fr('(root)'), children: [2] },
    { id: 2, callFrame: fr('walk', LIST, 1), children: [3] },
    { id: 3, callFrame: fr('walk', LIST, 1), children: [4] },
    { id: 4, callFrame: fr('walk', LIST, 1) },
  ];
  const s = summarizeProfiles([profile(rec, [[4, 3], [3, 1]]), profile(rec, [[2, 2]])]);
  const walk = s.functions.find((f) => f.name === 'walk');
  assert.deepEqual([walk.selfMs, walk.totalMs], [6, 6]);
  assert.equal(walk.location, '/src/List.jsx:2 (bundle position)'); // not mapped: said so
});

test('an anonymous function of yours is named by the function of yours it was called from', () => {
  // useMemo(() => summarize(...)) inside Stats: Stats -> React's updateMemo -> the arrow.
  const nodes = [
    { id: 1, callFrame: fr('(root)'), children: [2] },
    { id: 2, callFrame: fr('Stats', LIST, 18), children: [3] },
    { id: 3, callFrame: fr('updateMemo', REACT_DOM, 7000), children: [4] },
    { id: 4, callFrame: fr('', LIST, 20) },
  ];
  const s = summarizeProfiles([profile(nodes, [[4, 5]])]);
  assert.equal(s.functions[0].name, '(anonymous, called from Stats)');
  assert.equal(s.functions[0].selfMs, 5);
});

test('an anonymous function called from several of your functions is named by the one with the most time, whatever the sample order', () => {
  const nodes = [
    { id: 1, callFrame: fr('(root)'), children: [2, 3] },
    { id: 2, callFrame: fr('Alpha', LIST, 10), children: [4] },
    { id: 3, callFrame: fr('Beta', LIST, 50), children: [5] },
    { id: 4, callFrame: fr('', LIST, 98) },
    { id: 5, callFrame: fr('', LIST, 98) },
  ];
  for (const hits of [[[4, 1], [5, 8]], [[5, 8], [4, 1]]]) {
    const s = summarizeProfiles([profile(nodes, hits)]);
    assert.deepEqual([s.functions[0].name, s.functions[0].selfMs, s.functions[0].location], ['(anonymous, called from Beta)', 9, '/src/List.jsx:99 (bundle position)']);
  }
});

test('files are classified wherever React and libraries are served from', () => {
  const cases = {
    'node_modules/react-dom/cjs/react-dom-client.development.js': 'react',
    'node_modules/scheduler/cjs/scheduler.development.js': 'react',
    'node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.development.js': 'react',
    '/_next/static/chunks/node_modules_next_dist_compiled_react-dom_1e674e59._.js': 'react',
    '/node_modules/.vite/deps/react-dom_client.js': 'react',
    '/node_modules/.vite/deps/react.js': 'react',
    '/node_modules/.vite/deps/chunk-QWERTY12.js': 'library',
    'node_modules/@tanstack/react-table/build/lib/index.mjs': 'library',
    '../../node_modules/.pnpm/lodash@4.17.21/node_modules/lodash/lodash.js': 'library',
    '/_next/static/chunks/node_modules_zod_lib_index_mjs_1a2b._.js': 'library',
    '/@react-refresh': 'library',
    '/@vite/client': 'library',
    'node_modules/next/dist/compiled/react-refresh/runtime.js': 'library',
    'src/components/Table.tsx': 'app',
    'packages/ui/src/Button.tsx': 'app',
  };
  for (const [file, category] of Object.entries(cases)) assert.equal(classifyFile(file).category, category, file);
  assert.equal(classifyFile('node_modules/@tanstack/react-table/build/lib/index.mjs').pkg, '@tanstack/react-table');
  assert.equal(classifyFile('../../node_modules/.pnpm/lodash@4.17.21/node_modules/lodash/lodash.js').pkg, 'lodash');
  assert.equal(classifyFile('/node_modules/.vite/deps/chunk-QWERTY12.js').pkg, 'a pre-bundled dependency');
  assert.equal(classifyFile('/@react-refresh').pkg, 'dev server (hot reload)');
});

test('the step shown by default is the interaction step with the most CPU time', () => {
  assert.equal(heaviestStep({ steps: { load: { cpuMs: 900 }, type: { cpuMs: 300 }, toggle: { cpuMs: 120 } } }), 'type');
  assert.equal(heaviestStep({ steps: { load: { cpuMs: 900 } } }), 'load');
  assert.equal(heaviestStep(null), null);
});

test('the text names categories, the heaviest functions with their callers, and what React and browser time mean', () => {
  const text = formatProfile(summarizeProfiles([profile(NODES, HITS)], MAPPED), 'type', { cpu: 4 }).join('\n');
  assert.match(text, /CPU PROFILE — step "type": 50 ms of main-thread time in one extra run at cpu 4x \(not a measured run; the collector's 5 ms left out\)/);
  assert.match(text, /React \(rendering and committing\) 40% \(20 ms\) · your code 32% \(16 ms\) · libraries 16% \(8 ms\)/);
  assert.match(text, / 1\. filterRows  10 ms self \(20%\), 16 ms total  src\/List\.jsx:9/);
  assert.match(text, / 2\. format \[date-fns\]  8 ms self \(16%\)  node_modules\/date-fns\/format\.js:12  ← via onChange src\/List\.jsx:41/);
  assert.match(text, /Your code by total time \(what it calls included\): onChange 24 ms \(src\/List\.jsx:41\), filterRows 16 ms/);
  assert.match(text, /React is 40% of it: that is the cost of the renders themselves/);
  assert.match(formatProfile(null, 'save').join('\n'), /no profile of step "save"/);
});

test('an empty or malformed profile adds nothing instead of failing', () => {
  const s = summarizeProfiles([null, {}, { nodes: [], samples: [] }, profile([{ id: 1, callFrame: fr('(root)') }], [[1, 3]])]);
  assert.deepEqual([s.cpuMs, s.functions, s.categories], [0, [], []]);
});

test('functions of modules webpack runs through eval() are classified by their module name when they could not be mapped', () => {
  // Next.js with webpack: a sampled function has no URL the server serves, only the module's name.
  const WP = 'webpack-internal:///(app-pages-browser)/./';
  const nodes = [
    { id: 1, callFrame: fr('(root)'), children: [2] },
    { id: 2, callFrame: fr('performWork', `${WP}node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.development.js`, 10), children: [3] },
    { id: 3, callFrame: fr('Grid', `${WP}src/components/Grid.tsx`, 20), children: [4] },
    { id: 4, callFrame: fr('styled', `${WP}node_modules/.pnpm/@mui+system@6.1.0/node_modules/@mui/system/esm/createStyled.js`, 30) },
  ];
  const s = summarizeProfiles([profile(nodes, [[2, 5], [3, 10], [4, 20]])]);
  assert.deepEqual(Object.fromEntries(s.categories.map((c) => [c.category, c.ms])), { library: 20, app: 10, react: 5 });
  const styled = s.functions.find((f) => f.name === 'styled');
  assert.deepEqual([styled.category, styled.pkg, styled.location], ['library', '@mui/system', 'node_modules/@mui/system/esm/createStyled.js:31']); // was "your code"
  assert.equal(styled.via.name, 'Grid');
  assert.equal(s.app[0].location, 'src/components/Grid.tsx:21 (bundle position)');
});

test('React served from another folder\'s node_modules is React, not your code', () => {
  // demo-app-react18: react-dom lives in examples/demo-app-react18/node_modules and is served through /@fs/.
  for (const f of ['examples/demo-app-react18/node_modules/react-dom/cjs/react-dom.development.js', '../demo-app-react18/node_modules/react-dom/cjs/react-dom.development.js',
    '/@fs/Users/me/repo/examples/demo-app-react18/node_modules/.vite/deps/react-dom_client.js', 'http://localhost:5174/@fs/Users/me/repo/examples/demo-app-react18/node_modules/.vite/deps/react-dom_client.js'])
    assert.equal(classifyFile(f).category, 'react', f);
  assert.deepEqual(classifyFile('examples/demo-app-react18/node_modules/date-fns/format.js'), { category: 'library', pkg: 'date-fns' });
  assert.equal(classifyFile('examples/demo-app/src/App.jsx').category, 'app');
});
