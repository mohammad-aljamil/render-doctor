// CPU profiles of the scenario steps (measure.mjs --profile): where the main thread's time went,
// by function, once the render report says renders are not the whole story ("renders dropped but
// INP is still 456 ms, 428 ms of it processing").
//
// measure.mjs records one Chrome CPU profile per step in an extra run that is not measured, and
// maps every sampled function to its original file:line. This module adds the samples up:
//   - time per category: your code, React, libraries, browser work (style/layout/paint), GC;
//   - the heaviest functions by self time, with library and built-in time traced back to the
//     app function that called it ("format (date-fns) ← via Row src/Row.jsx:12");
//   - your functions by total time (what they call included).
// The collector's own frames (its script is named COLLECTOR_URL in the profiled run) and the
// driver's evaluations are reported apart, never in the shares.
import { cleanSourcePath, inLibrary, shortenLibPath } from './paths.mjs';
import { round } from './stats.mjs';

export const COLLECTOR_URL = 'render-doctor-collector.js';
export const PROFILE_SAMPLING_US = 200;

export const CATEGORY_LABEL = {
  app: 'your code',
  react: 'React (rendering and committing)',
  library: 'libraries',
  browser: 'browser work (style, layout, paint, parsing)',
  gc: 'garbage collection',
};
const SPECIAL = { '(idle)': 'idle', '(root)': 'idle', '(program)': 'browser', '(garbage collector)': 'gc' };
const MEASUREMENT = /(^|\/)render-doctor-collector\.js$|^__playwright|^pptr:|^debugger:/;
// React itself, however it is served: a package path, Vite's pre-bundled files, Next.js's own copy.
const REACT = /(^|\/)node_modules\/(react|react-dom|scheduler|react-reconciler|react-server-dom-[\w-]+)\/|next[/_]dist[/_]compiled[/_](react|react-dom|scheduler)([/_-]|$)|\.vite\/deps\/(react|react-dom|scheduler)[_.]/;
const VITE_DEPS = /\.vite\/deps\//;
// The dev server's own code in the page (hot reload, error overlay): not the app's.
const DEV_TOOLING = /^\/?@(react-refresh|vite\/)|(^|\/)(react-refresh|webpack\/hot|next-devtools)\//;

const frameKey = (cf) => `${cf.url}|${cf.lineNumber}|${cf.columnNumber}|${cf.functionName}`;
const dropQuery = (s) => String(s || '').replace(/[?#].*$/, '');

// Every code location sampled in the profiles, once, for measure.mjs to map to original sources.
// line/col are 1-based (the profile's are 0-based).
export function profileFrames(profiles) {
  const out = new Map();
  for (const p of profiles || []) for (const n of p?.nodes || []) {
    const cf = n.callFrame;
    if (!cf?.url || MEASUREMENT.test(cf.url)) continue;
    const k = frameKey(cf);
    if (!out.has(k)) out.set(k, { key: k, url: cf.url, name: cf.functionName, line: cf.lineNumber + 1, col: cf.columnNumber + 1 });
  }
  return [...out.values()];
}

const packageOf = (file) => {
  if (VITE_DEPS.test(file)) return dropQuery(file.split('/').pop()).replace(/\.js$/, '').replace(/^chunk-\w+$/, 'a pre-bundled dependency');
  const m = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  return m ? m[1] : null;
};

// The category of a code location, from its original file when it was mapped.
export function classifyFile(file) {
  const f = shortenLibPath(String(file || ''));
  if (DEV_TOOLING.test(f)) return { category: 'library', pkg: 'dev server (hot reload)' };
  if (REACT.test(f)) return { category: 'react', pkg: 'react' };
  if (inLibrary(f) || VITE_DEPS.test(f) || /(^|\/)node_modules_/.test(f)) return { category: 'library', pkg: packageOf(f) };
  return { category: 'app', pkg: null };
}

// One profile: every node described once (its category, and for a built-in, the code that called it).
function describeNodes(p, mapped) {
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of p.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const memo = new Map();
  const describe = (id) => {
    if (memo.has(id)) return memo.get(id);
    const n = byId.get(id);
    const cf = n?.callFrame || {};
    const up = parent.has(id) ? describe(parent.get(id)) : null;
    let d;
    if (!n || SPECIAL[cf.functionName] && !cf.url) d = { key: cf.functionName || '?', category: SPECIAL[cf.functionName] || 'idle' };
    else if (MEASUREMENT.test(cf.url || '') || up?.category === 'measurement') d = { key: 'measurement', category: 'measurement' };
    else if (!cf.url) {
      // A built-in (Array.prototype.sort, JSON.parse…) or code without a script: its time belongs
      // to whoever called it, so it is filed under the caller's category and named with it.
      const caller = up && up.category !== 'idle' ? up : null;
      d = { key: `builtin|${cf.functionName}|${caller?.key || ''}`, name: cf.functionName || '(anonymous)', builtin: true,
        category: caller ? caller.category : 'browser', pkg: caller?.pkg || null, caller };
    } else {
      const k = frameKey(cf);
      const m = mapped.get(k);
      // Not mapped: the served URL without its host. A module webpack runs through eval() has no
      // URL but a name ("webpack-internal:///(app-pages-browser)/./node_modules/@mui/…"), which
      // was filed as your code because nothing recognized node_modules in it.
      const file = m?.file || (/^webpack(?:-internal)?:\/\//.test(cf.url) ? cleanSourcePath(cf.url) : dropQuery(shortenLibPath(cf.url.replace(/^https?:\/\/[^/]+/, ''))));
      d = { key: k, name: m?.name || cf.functionName || '(anonymous)', file, line: m?.line ?? cf.lineNumber + 1, mapped: !!m?.mapped, ...classifyFile(file) };
    }
    // The closest function of your own above this one (itself excluded): where library time comes from.
    d.appAbove = up ? (up.category === 'app' && !up.builtin ? up : up.appAbove) : null;
    memo.set(id, d);
    return d;
  };
  return { byId, parent, describe };
}

const where = (d) => (d.file ? `${d.file}:${d.line}${d.mapped || d.category !== 'app' ? '' : ' (bundle position)'}` : '');

// Adds up the profiles of one step. `mapped`: frame key -> { file, line, name, mapped } (original
// positions, from measure.mjs). Times are in ms of the profiled run (at the measured CPU throttling).
export function summarizeProfiles(profiles, mapped = new Map(), { top = 12 } = {}) {
  const self = new Map(), total = new Map(), via = new Map(), info = new Map(), cats = {};
  // An arrow or callback of yours without a name: which of your functions it ran under, by time.
  const anonUnder = new Map();
  const isAnon = (a) => a.category === 'app' && !a.builtin && a.name === '(anonymous)';
  let cpu = 0, measurement = 0;
  for (const p of profiles || []) {
    if (!p?.nodes?.length || !p.samples?.length) continue;
    const { parent, describe } = describeNodes(p, mapped);
    // Time per node: a sample lasts until the next one (the last until the profile's end).
    const nodeMs = new Map();
    let t = p.startTime;
    const ts = p.samples.map((_, i) => (t += p.timeDeltas?.[i] || 0));
    for (let i = 0; i < p.samples.length; i++) {
      const dur = Math.max(0, ((i + 1 < ts.length ? ts[i + 1] : p.endTime) - ts[i]) / 1000);
      nodeMs.set(p.samples[i], (nodeMs.get(p.samples[i]) || 0) + dur);
    }
    for (const [id, ms] of nodeMs) {
      const d = describe(id);
      if (d.category === 'idle') continue;
      if (d.category === 'measurement') { measurement += ms; continue; }
      cpu += ms;
      cats[d.category] = (cats[d.category] || 0) + ms;
      self.set(d.key, (self.get(d.key) || 0) + ms);
      if (!info.has(d.key)) info.set(d.key, d);
      // Library and built-in time, traced back to the nearest function of your own.
      const app = d.category === 'app' && !d.builtin ? null : d.appAbove;
      if (app) {
        const v = via.get(d.key) || new Map();
        v.set(app.key, (v.get(app.key) || 0) + ms);
        via.set(d.key, v);
        if (!info.has(app.key)) info.set(app.key, app);
      }
      // Total time: every function on the stack once (a recursive one is not counted twice).
      const seen = new Set();
      for (let x = id; x != null; x = parent.get(x)) {
        const a = describe(x);
        if (a.category === 'idle' || a.category === 'measurement' || seen.has(a.key)) continue;
        seen.add(a.key);
        total.set(a.key, (total.get(a.key) || 0) + ms);
        if (!info.has(a.key)) info.set(a.key, a);
        if (isAnon(a) && a.appAbove) {
          const u = anonUnder.get(a.key) || new Map();
          u.set(a.appAbove.name, (u.get(a.appAbove.name) || 0) + ms);
          anonUnder.set(a.key, u);
        }
      }
    }
  }
  const pct = (ms) => (cpu ? round((100 * ms) / cpu, 1) : 0);
  // An anonymous function of yours is named by the function of yours it ran under most: the call
  // stack, not where it is written (its file:line says that).
  const nameOf = (k) => {
    const d = info.get(k);
    const u = anonUnder.get(k);
    return u ? `(anonymous, called from ${[...u].sort((a, b) => b[1] - a[1])[0][0]})` : d.name;
  };
  const fn = (k) => {
    const d = info.get(k);
    const v = via.get(k);
    const caller = d.builtin ? d.caller : null;
    // A built-in called straight from your function already names it as its location.
    const [vk, vms] = v ? [...v].sort((a, b) => b[1] - a[1]).find(([k2]) => k2 !== caller?.key) || [] : [];
    return {
      name: d.builtin ? `${d.name} (built-in)` : nameOf(k), category: d.category, pkg: d.pkg || null,
      location: d.builtin ? (caller?.file ? `in ${info.has(caller.key) ? nameOf(caller.key) : caller.name} ${where(caller)}` : null) : where(d) || null,
      selfMs: round(self.get(k) || 0, 1), totalMs: round(total.get(k) || 0, 1), pct: pct(self.get(k) || 0),
      via: vk && info.get(vk) ? { name: nameOf(vk), location: where(info.get(vk)), ms: round(vms, 1) } : null,
    };
  };
  // React's own functions are left out of the list: their time is the cost of the renders the
  // render report counts, and fewer or cheaper renders are the lever, not React's code.
  const ranked = [...self.keys()].filter((k) => info.get(k)?.category !== 'react' && !['browser', 'gc'].includes(info.get(k)?.category))
    .sort((a, b) => self.get(b) - self.get(a));
  const packages = new Map();
  for (const k of self.keys()) {
    const d = info.get(k);
    if (d.category !== 'library') continue;
    const name = d.pkg || 'unknown package';
    const row = packages.get(name) || { pkg: name, ms: 0, via: new Map() };
    row.ms += self.get(k);
    for (const [ak, ms] of via.get(k) || []) row.via.set(ak, (row.via.get(ak) || 0) + ms);
    packages.set(name, row);
  }
  return {
    cpuMs: round(cpu, 1), measurementMs: round(measurement, 1),
    categories: Object.entries(cats).map(([category, ms]) => ({ category, label: CATEGORY_LABEL[category] || category, ms: round(ms, 1), pct: pct(ms) }))
      .sort((a, b) => b.ms - a.ms),
    functions: ranked.slice(0, top).map(fn),
    app: [...total.keys()].filter((k) => info.get(k)?.category === 'app' && !info.get(k).builtin)
      .sort((a, b) => total.get(b) - total.get(a)).slice(0, top).map(fn),
    packages: [...packages.values()].sort((a, b) => b.ms - a.ms).slice(0, 8).map((r) => {
      const [ak, ams] = [...r.via].sort((a, b) => b[1] - a[1])[0] || [];
      return { pkg: r.pkg, ms: round(r.ms, 1), pct: pct(r.ms), via: ak ? { name: nameOf(ak), location: where(info.get(ak)), ms: round(ams, 1) } : null };
    }),
  };
}

// The step to show when none is named: the interaction step with the most CPU time.
export function heaviestStep(cpuProfile) {
  const steps = Object.entries(cpuProfile?.steps || {});
  const journey = steps.filter(([s]) => s !== 'load');
  const pool = journey.length ? journey : steps;
  return pool.sort((a, b) => b[1].cpuMs - a[1].cpuMs)[0]?.[0] ?? null;
}

// Plain text for the agent.
export function formatProfile(summary, step, { top = 8, cpu = null } = {}) {
  if (!summary) return [`CPU PROFILE — no profile of step "${step}" (steps profiled: none matching).`];
  const lines = [
    `CPU PROFILE — step "${step}": ${summary.cpuMs} ms of main-thread time in one extra run${cpu ? ` at cpu ${cpu}x` : ''} (not a measured run; the collector's ${summary.measurementMs} ms left out)`,
    `  ${summary.categories.map((c) => `${c.label} ${c.pct}% (${c.ms} ms)`).join(' · ') || 'no CPU time recorded'}`,
  ];
  if (summary.functions.length) {
    lines.push('  Heaviest functions (self time; ← via = the function of yours that called it):');
    summary.functions.slice(0, top).forEach((f, i) => {
      const tag = f.category === 'library' ? ` [${f.pkg || 'library'}]` : '';
      const total = f.totalMs > f.selfMs + 0.5 ? `, ${f.totalMs} ms total` : '';
      lines.push(`    ${String(i + 1).padStart(2)}. ${f.name}${tag}  ${f.selfMs} ms self (${f.pct}%)${total}${f.location ? `  ${f.location}` : ''}${f.via ? `  ← via ${f.via.name} ${f.via.location}` : ''}`);
    });
  }
  const app = summary.app.filter((f) => f.totalMs >= 1).slice(0, Math.min(5, top));
  if (app.length) lines.push(`  Your code by total time (what it calls included): ${app.map((f) => `${f.name} ${f.totalMs} ms (${f.location})`).join(', ')}`);
  if (summary.packages.length) lines.push(`  Libraries: ${summary.packages.slice(0, 5).map((p) => `${p.pkg} ${p.ms} ms${p.via ? ` (via ${p.via.name} ${p.via.location})` : ''}`).join(', ')}`);
  const react = summary.categories.find((c) => c.category === 'react');
  if (react && react.pct >= 25) lines.push(`  React is ${react.pct}% of it: that is the cost of the renders themselves — fewer renders (render report) or cheaper components lower it, not React's code.`);
  const browser = summary.categories.find((c) => c.category === 'browser');
  if (browser && browser.pct >= 25) lines.push(`  Browser work is ${browser.pct}%: style, layout and paint after DOM changes — a smaller DOM (F6), fewer layout reads after writes, or CSS containment.`);
  return lines;
}
