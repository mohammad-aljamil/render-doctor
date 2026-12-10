#!/usr/bin/env node
// End-to-end engine self-test against examples/demo-app (planted bugs BUG-1..10).
//   cd examples/demo-app && npm i && npm run dev   (in another terminal)
//   node selftest.mjs [--url http://localhost:5173] [--runs 4]
// 1. Measures the buggy app and asserts every planted bug is diagnosed.
// 2. Measures the buggy app again, with --profile, and asserts the gate refuses to judge unchanged
//    code (and says NO-CHANGE when told to judge it anyway), that measure.mjs --expect-diff stops
//    before measuring it at all, and that the CPU profile names the slow code (Stats, BUG-1).
// 3. Measures a "fix" that is faster because it is broken (App.broken-fix.jsx: the theme toggle no
//    longer recolors the rows) and asserts the gate says BEHAVIOR-CHANGED, not IMPROVED; and that a
//    failed scenario check and a full-page navigation inside the journey fail the measurement.
// 4. Measures the fixed app (App.solution-example.jsx) and asserts no false positives.
// 5. Compares buggy and fixed and asserts the gate says IMPROVED, with the same visible behavior.
// App.jsx is restored to whatever it was before, even on failure.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const app = join(repo, 'examples/demo-app/src');
const scenario = join(repo, 'examples/scenarios/demo-typing.mjs');
const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const url = arg('--url', 'http://localhost:5173');
// Four, the documented minimum: with three a side the rank test cannot go below p = 0.1, so a render
// count that differs by one in a single run (React 18 does, from a hover) turns a 99% win into INCONCLUSIVE.
const runs = arg('--runs', '4');
const tmp = mkdtempSync(join(tmpdir(), 'rpa-selftest-'));

if (!existsSync(join(app, 'App.buggy.jsx'))) { console.error('demo app not found'); process.exit(2); }
try { await fetch(url); } catch { console.error(`Dev server not reachable at ${url}. Start it: cd examples/demo-app && npm run dev`); process.exit(2); }

const original = readFileSync(join(app, 'App.jsx'), 'utf8');
const run = (file, args) => execFileSync('node', [join(here, file), ...args], { stdio: ['ignore', 'pipe', 'inherit'] }).toString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function measureVariant(source, label) {
  writeFileSync(join(app, 'App.jsx'), readFileSync(join(app, source), 'utf8'));
  await sleep(1500); // let Vite HMR settle
  const out = join(tmp, `${label}.json`);
  run('measure.mjs', ['--url', url, '--scenario', scenario, '--runs', runs, '--out', out, '--label', label]);
  run('diagnose.mjs', [out, '--out', join(tmp, `${label}-findings.json`)]);
  return { report: out, findings: JSON.parse(readFileSync(join(tmp, `${label}-findings.json`), 'utf8')).findings };
}

// compare.mjs exits 1 for every verdict but IMPROVED, so the verdict is read from its file. A
// compare.mjs that crashed leaves no file: say that, instead of failing on the read.
function verdictOf(before, after, name, extra = []) {
  const out = join(tmp, name);
  let failure = null;
  try { run('compare.mjs', [before, after, '--out', out, ...extra]); } catch (e) { failure = e; }
  if (!existsSync(out)) throw new Error(`compare.mjs wrote no verdict (${failure ? failure.message.split('\n')[0] : 'no error reported'})`);
  return JSON.parse(readFileSync(out, 'utf8'));
}

const has = (f, sym, comp) => f.some((x) => (x.symptom === sym || (x.causes || []).some((c) => c.symptom === sym)) && (!comp || x.component === comp));
let ok = true;
const check = (name, pass) => { console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`); ok &&= pass; };

try {
  const buggy = await measureVariant('App.buggy.jsx', 'buggy');
  const f = buggy.findings;
  check('BUG-1 expensive Stats render (F5)', has(f, 'expensive-render', 'Stats'));
  check('BUG-2 unstable props on memo(Row) (F1)', has(f, 'memo-defeated-unstable-props', 'Row'));
  check('BUG-3 unstable ThemeContext value (F2)', has(f, 'context-value-unstable', 'Row'));
  check('BUG-4 wasted Header render (F4)', has(f, 'wasted-parent-render', 'Header'));
  check('BUG-5 unstable key remounts Tag (F12)', has(f, 'remount-unstable-key', 'Tag'));
  check('BUG-6 setState in effect cascades in QueryInfo (F14)', has(f, 'cascading-update', 'QueryInfo'));
  check('BUG-7 Footer defined inside App (F13)', has(f, 'component-defined-in-render', 'Footer'));
  const f15 = f.filter((x) => x.symptom === 'unstable-hook-deps');
  const statsMemo = f15.find((x) => x.component === 'Stats');
  check('BUG-8 useMemo in Stats defeated by `options` (F15, named)', !!statsMemo && /useMemo/.test(statsMemo.hook.label) && /`options`/.test(statsMemo.evidence));
  const eq = f.find((x) => x.symptom === 'equal-value-update' && x.component === 'List');
  check('BUG-9 equal-value hover state in List (F16, named)', !!eq && /\[pointer, setPointer\]/.test(eq.evidence));
  const effect = f15.find((x) => x.component === 'App' && /useEffect inside useWindowWidth/.test(x.hook.label));
  check('BUG-10 useWindowWidth effect re-subscribes every render (F15)', !!effect);
  check('no cascade reported for hover updates (pointer moves are user input)', !has(f, 'cascading-update', 'List'));
  const roots = f.filter((x) => x.kind === 'root-cause');
  check('root causes ranked first: App state too high (F7) and List equal-value state (F16)',
    f[0]?.kind === 'root-cause' && roots.some((x) => x.fix === 'F7' && x.component === 'App') && roots.some((x) => x.fix === 'F16' && x.component === 'List'));
  check('large list detected (F6)', has(f, 'large-list', 'List'));
  // Children are linked to the component that creates them by key (name + creation site), not by name.
  const comps = JSON.parse(readFileSync(buggy.report, 'utf8')).components;
  const byName = (name) => comps.find((c) => c.name === name);
  const createdBy = (child, owner) => !!byName(owner) && !!byName(child)?.ownerKeys?.includes(byName(owner).key);
  check('owners are linked by component key (Row is created by List, List by App)', createdBy('Row', 'List') && createdBy('List', 'App'));
  // The same code measured twice must be refused, whatever the numbers say: this is what happens
  // when a dev server misses a file change and the "after" run is still the old code.
  const again = join(tmp, 'buggy-again.json');
  // Three runs whatever --runs is: the refusal comes from the code fingerprint, not the numbers.
  const trace = join(tmp, 'trace.json');
  run('measure.mjs', ['--url', url, '--scenario', scenario, '--runs', '3', '--out', again, '--label', 'buggy-again', '--profile', '--trace', trace]);
  const againReport = JSON.parse(readFileSync(again, 'utf8'));
  check('measure --trace: the trace is written by an extra run, and the three measured runs are all there',
    existsSync(trace) && statSync(trace).size > 1000 && againReport.trace === trace && againReport.metrics.interactionRenders.samples.length === 3);
  check('measure: every run started on a page that had rendered and gone quiet', againReport.readiness?.states.join() === 'ready,ready,ready');
  // The render report: a score, the causes by size, and the component to fix first.
  const diagnosis = (report, name, extra = []) => {
    run('diagnose.mjs', [report, '--out', join(tmp, name), ...extra]);
    return JSON.parse(readFileSync(join(tmp, name), 'utf8'));
  };
  const rr = JSON.parse(readFileSync(join(tmp, 'buggy-findings.json'), 'utf8')).renderReport;
  check(`render report: buggy app scores critical (got ${rr?.score}/100) and most renders are avoidable`,
    !!rr && rr.label === 'critical' && rr.avoidable > 0.9 * rr.renders && Math.abs(rr.renders - rr.causes.reduce((n, c) => n + c.renders, 0)) < 1);
  // Two independent counts of the same renders: per commit (the gate's metric) and per cause.
  const gateRenders = JSON.parse(readFileSync(buggy.report, 'utf8')).metrics.interactionRenders.median;
  check(`render report: its renders equal the gate's interactionRenders (${rr?.renders} vs ${gateRenders})`, !!rr && Math.abs(rr.renders - gateRenders) <= 0.01 * gateRenders);
  check('render report: unstable props and unstable context are the top causes, Row the top component',
    !!rr && rr.causes.slice(0, 2).map((c) => c.cause).sort().join() === 'unstable-context,unstable-props' && rr.components[0]?.name === 'Row'
      && rr.components[0].why.some((w) => /style \(object\)/.test(w.detail || '')));
  check('render report: the components that scheduled the renders are named with their state (List `pointer`, App `query`)',
    !!rr && rr.schedulers.some((x) => x.name === 'List' && x.state.some((h) => /pointer/.test(h))) && rr.schedulers.some((x) => x.name === 'App' && x.state.some((h) => /query/.test(h))));
  // One step only. While typing, the theme does not change: rows re-render for unstable props
  // and an unstable context value (F1+F2). Toggling the theme really changes the context (F3).
  const typeStep = diagnosis(buggy.report, 'buggy-type-findings.json', ['--step', 'type-query']);
  const themeStep = diagnosis(buggy.report, 'buggy-theme-findings.json', ['--step', 'toggle-theme']);
  check('diagnose --step: Row is a defeated memo while typing (F1, no F3) and a real context change when the theme toggles (F3)',
    has(typeStep.findings, 'memo-defeated-unstable-props', 'Row') && !has(typeStep.findings, 'context-broad-consumers', 'Row')
      && has(themeStep.findings, 'context-broad-consumers', 'Row'));
  check('diagnose --step: the render report covers that step only',
    themeStep.renderReport.scope === 'step' && typeStep.renderReport.renders + themeStep.renderReport.renders < rr.renders
      && themeStep.renderReport.causes.some((c) => c.cause === 'context' && c.renders >= 400) && !typeStep.renderReport.causes.some((c) => c.cause === 'context'));
  // --expect-diff: the same code must stop after the warm-up, before any measured run. Also when
  // the file was edited and restored in between: the dev server then stamps its importers, and
  // those stamps are not code.
  writeFileSync(join(app, 'App.jsx'), readFileSync(join(app, 'App.buggy.jsx'), 'utf8') + '\n// edited\n');
  await sleep(1500);
  writeFileSync(join(app, 'App.jsx'), readFileSync(join(app, 'App.buggy.jsx'), 'utf8'));
  await sleep(1500);
  const early = spawnSync('node', [join(here, 'measure.mjs'), '--url', url, '--scenario', scenario, '--runs', '3', '--out', join(tmp, 'never.json'), '--expect-diff', buggy.report], { encoding: 'utf8' });
  check('measure --expect-diff: code edited and restored is still the same code; it stops after the warm-up, nothing is measured or written',
    early.status === 1 && /SAME CODE/.test(early.stderr) && !/run 1\/3 done/.test(early.stderr) && !existsSync(join(tmp, 'never.json')));
  const sameCode = verdictOf(buggy.report, again, 'same-code-verdict.json');
  check(`gate: unchanged code measured twice is refused (got ${sameCode.verdict.toUpperCase()})`,
    sameCode.verdict === 'invalid' && sameCode.broken.some((b) => /identical code/.test(b)));
  // Judged anyway, identical code must read as no change: never IMPROVED or REGRESSED, and not
  // INCONCLUSIVE either (that would send the agent to measure again for nothing).
  let noise = null;
  try { run('compare.mjs', [buggy.report, again, '--out', join(tmp, 'noise-verdict.json'), '--allow-mismatch']); } catch { /* exit 1 is expected */ }
  try { noise = JSON.parse(readFileSync(join(tmp, 'noise-verdict.json'), 'utf8')); } catch { /* checked below */ }
  check(`gate: identical code judged anyway (--allow-mismatch) is NO-CHANGE (got ${noise?.verdict?.toUpperCase()})`, noise?.verdict === 'no-change');
  check(`gate: identical code shows the same visible behavior at the end of every step (got ${noise?.behavior?.status}, ${noise?.behavior?.checkedSteps} steps)`,
    noise?.behavior?.status === 'same' && noise.behavior.checkedSteps === 5 && noise.behavior.ignored.length === 0);
  // --profile: one extra run whose CPU profile names the slow code by original file:line, React
  // and libraries apart from the app (Vite serves them from /node_modules/.vite/deps).
  const prof = JSON.parse(readFileSync(again, 'utf8')).cpuProfile?.steps?.['type-query'];
  const firstApp = prof?.functions.find((x) => x.category === 'app');
  check(`profile: the heaviest function of yours while typing is in Stats, at src/App.jsx (got ${firstApp?.name} ${firstApp?.location})`,
    !!firstApp && /Stats|summarize/.test(firstApp.name) && /^src\/App\.jsx:\d+$/.test(firstApp.location));
  const locations = (prof?.functions || []).concat(prof?.app || []).map((x) => x.location || '');
  check('profile: React is classified as React and every location is a clean path (no ../, no bundle-relative paths)',
    prof?.categories.some((c) => c.category === 'react' && c.ms > 0) && !(prof?.app || []).some((x) => /node_modules/.test(x.location))
      && locations.every((l) => !/(^|\s)\.\.\/|Usersnode_modules|\(bundle position\)/.test(l)));

  // A scenario states what must hold with `check`; a check that fails, and a full-page navigation
  // after the first step (the collector would lose what it recorded), fail the measurement in
  // the warm-up run: nothing is measured, nothing is written.
  const failing = (name, body) => {
    const file = join(tmp, `${name}.mjs`);
    writeFileSync(file, `export const path = '/';\nexport default async function ({ page, step, check, url }) {\n  await page.waitForSelector('#q');\n  await step('toggle-theme');\n  await page.click('#toggle');\n${body}\n}\n`);
    const out = join(tmp, `${name}.json`);
    const r = spawnSync('node', [join(here, 'measure.mjs'), '--url', url, '--scenario', file, '--runs', '3', '--out', out], { encoding: 'utf8' });
    return { ...r, written: existsSync(out) };
  };
  const wrongColor = failing('check-fails', "  await check.style('li', 'color', 'rgb(238, 238, 238)');\n  await check.text('#info', 'no such text', { timeout: 300 });");
  check('measure: a failed scenario check fails the run with the step and what was expected (and a passing check does not)',
    wrongColor.status === 1 && !wrongColor.written && /Scenario check failed during step "toggle-theme" \(warmup\):\s+text of #info: expected "no such text", got "0 chars, 400 matches"/.test(wrongColor.stderr));
  const navigates = failing('navigates', "  await page.goto(url + '?reloaded');\n  await step('after-navigation');");
  check('measure: a full-page navigation after the first step() fails the run and says what to do instead',
    navigates.status === 1 && !navigates.written && /loaded a new document during step "toggle-theme"/.test(navigates.stderr) && /before the first step\(\)/.test(navigates.stderr));

  // Faster because it is broken: Row stops reading the theme and never re-renders, so the theme
  // toggle no longer recolors the rows. The numbers alone say IMPROVED; the gate must not.
  const broken = await measureVariant('App.broken-fix.jsx', 'broken-fix');
  const shortcut = verdictOf(buggy.report, broken.report, 'broken-fix-verdict.json');
  const recolor = shortcut.behavior?.differences?.find((d) => d.step === 'toggle-theme' && d.kind === 'style');
  check(`gate: a "fix" that breaks the theme toggle is BEHAVIOR-CHANGED although its numbers read IMPROVED (got ${shortcut.verdict.toUpperCase()}, numbers ${shortcut.perfVerdict?.toUpperCase()})`,
    shortcut.verdict === 'behavior-changed' && shortcut.perfVerdict === 'improved');
  check(`gate: it names the step and what differs (got: ${recolor ? `after ${recolor.step}: ${recolor.message}` : 'nothing'})`,
    !!recolor && /visible texts: color rgb\(238, 238, 238\) → rgb\(17, 17, 17\)/.test(recolor.message) && shortcut.behavior.differences.every((d) => d.step === 'toggle-theme'));
  const accepted = verdictOf(buggy.report, broken.report, 'broken-fix-allowed-verdict.json', ['--allow-behavior-change']);
  check('gate: --allow-behavior-change keeps the performance verdict and records the visible change in verdict.json',
    accepted.verdict === 'improved' && accepted.behavior.status === 'changed' && accepted.behavior.allowed === true && accepted.behavior.differences.length > 0);

  const fixed = await measureVariant('App.solution-example.jsx', 'fixed');
  const g = fixed.findings;
  const lifecycle = g.filter((x) => ['remount-unstable-key', 'component-defined-in-render', 'cascading-update'].includes(x.symptom));
  check('fixed app: no remount or cascade findings (no false positives)', lifecycle.length === 0);
  const hookWaste = g.filter((x) => ['unstable-hook-deps', 'equal-value-update'].includes(x.symptom));
  check('fixed app: no hook waste findings (F15/F16)', hookWaste.length === 0);
  check('fixed app: no avoidable re-render costing >= 1 ms/run', !g.some((x) => x.kind === 'avoidable-renders' && x.impactMs >= 1));

  const fixedRr = JSON.parse(readFileSync(join(tmp, 'fixed-findings.json'), 'utf8')).renderReport;
  check(`render report: fixed app scores 100/100 with no avoidable render (got ${fixedRr?.score}/100, ${fixedRr?.avoidable} avoidable)`,
    !!fixedRr && fixedRr.score === 100 && fixedRr.avoidable === 0);
  const v = verdictOf(buggy.report, fixed.report, 'verdict.json');
  check(`gate: buggy → fixed is IMPROVED (got ${v.verdict.toUpperCase()})`, v.verdict === 'improved');
  // The fixed app restructures freely (a display: contents wrapper, a CSS variable for the row
  // color, state moved into new components) and shows the same: no false alarm.
  check(`gate: buggy → fixed shows the same visible behavior at the end of all 5 steps (got ${v.behavior?.status}: ${(v.behavior?.differences || []).map((d) => `after ${d.step}: ${d.message}`).join(' | ') || 'no differences'})`,
    v.behavior?.status === 'same' && v.behavior.checkedSteps === 5);
  check('verdict carries the render score of both sides', v.renderScore?.before.label === 'critical' && v.renderScore?.after.score === 100);
} finally {
  writeFileSync(join(app, 'App.jsx'), original);
}
console.log(ok ? `\nSelftest passed. Reports in ${tmp}` : `\nSelftest FAILED. Reports in ${tmp}`);
process.exitCode = ok ? 0 : 1;
