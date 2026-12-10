// Builders for synthetic measure.mjs reports, so diagnose/compare can be tested
// without a browser. Shapes mirror references/report-schema.md.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { median, mad } from '../../skills/fix-rerenders/scripts/lib/stats.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const SCRIPTS = resolve(here, '../../skills/fix-rerenders/scripts');
export const REPO = resolve(here, '../..');

export const metric = (samples) => ({ median: median(samples), mad: mad(samples), samples });
export const flat = (v, n = 5) => metric(Array(n).fill(v));

export function component(over = {}) {
  const name = over.name || 'C';
  return {
    key: `${name}|src/App.jsx:${over.line || 10}`,
    name,
    site: { file: 'src/App.jsx', line: over.line || 10, col: 5, mapped: true },
    definedAt: { file: 'src/App.jsx', line: 1 },
    owner: 'App', memo: false, compiler: false,
    renders: 12, selfMs: 0.5, maxSelfMs: 0.1, instances: 1,
    mountsPerRun: 1, updatesPerRun: 11,
    reasonsPerRun: {}, unstableProps: {}, changedProps: {}, contexts: {}, unstableContexts: {},
    stepsPerRun: { load: 1, type: 11 }, stateHooks: {},
    ...over,
  };
}

const METRIC_KEYS = ['interactionRenders', 'interactionSelfMs', 'interactionLoafMs', 'commits', 'renders', 'reactSelfMs',
  'inpMs', 'loafCount', 'loafBlockingMs', 'longTaskMs', 'scriptMs', 'layoutMs', 'taskMs', 'heapMB', 'collectorOverheadMs'];

export function report(over = {}) {
  const runs = over.runs || 5;
  const metrics = Object.fromEntries(METRIC_KEYS.map((k) => [k, flat(k === 'reactSelfMs' ? 100 : 10, runs)]));
  Object.assign(metrics, over.metrics || {});
  return {
    tool: 'render-doctor', version: 1, label: over.label || null, createdAt: '2026-12-10T00:00:00.000Z',
    config: { url: 'http://localhost:5173', path: '/', scenario: '/abs/scenario.mjs', scenarioHash: 'abc', runs, cpu: 4, warmup: 1,
      viewport: '1280x800', ...(over.config || {}) },
    react: { version: '19.2.0', buildType: 'development', ...(over.react || {}) },
    served: over.served ?? null, network: over.network ?? null,
    warnings: over.warnings || [], pageErrors: over.pageErrors || [], metrics,
    components: over.components || [],
    interactions: over.interactions || [], loafScripts: over.loafScripts || [],
    steps: over.steps || ['load', 'type'],
    stepMetrics: over.stepMetrics || {},
    trace: null,
  };
}

export function tmp() { return mkdtempSync(join(tmpdir(), 'rpa-test-')); }

export function writeJson(dir, name, obj) {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(obj));
  return p;
}

// Run a script from skills/fix-rerenders/scripts; returns { code, stdout, stderr }.
export function runScript(file, args = [], opts = {}) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, file), ...args], { encoding: 'utf8', ...opts });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// One scenario step of a component (report.components[].byStep[step]): `why` puts every render in
// exactly one bucket; `reasons` are the collector's per-render reasons. `msEach`: ms per render.
export function stepBuckets(why, reasons = {}, { msEach = 0.1, ...extra } = {}) {
  const mounts = (why.mount || 0) + (why.remount || 0);
  const all = Object.values(why).reduce((a, b) => a + b, 0);
  return { mounts, updates: all - mounts, selfMs: +(all * msEach).toFixed(3), maxSelfMs: msEach, maxPerCommit: 1, newTypes: 0, cascadeMs: 0, reasons, why,
    whyMs: Object.fromEntries(Object.entries(why).map(([k, n]) => [k, +(n * msEach).toFixed(3)])),
    unstableProps: {}, changedProps: {}, unknownProps: {}, contexts: {}, unstableContexts: {}, ...extra };
}
