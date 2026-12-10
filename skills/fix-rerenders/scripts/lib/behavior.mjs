// Visible-behavior check: a change that makes the page faster by showing something else is not
// a fix. measure.mjs records what the user can see at the end of every scenario step; compare.mjs
// refuses IMPROVED when that differs between before and after.
//
// What is recorded is a projection of the page, not its DOM, so a fix may restructure freely
// (wrappers, `display: contents`, CSS variables instead of inline styles, a virtualized list):
//   - every visible text in the viewport, in document order, with the styles a user reads it by
//     (color, effective background, font size / weight / style, text decoration, opacity);
//   - form controls and stateful widgets (value, checked, selected option, disabled, aria-checked /
//     -selected / -expanded / -pressed, open) and images (alt + path);
//   - the focused element, the URL (path + query + hash) and the document title.
// Not recorded: geometry, canvas / SVG drawing, pseudo-element content, iframes. A scenario states
// what else must hold with `check` (lib/check.mjs).
//
// Snapshots are taken only in runs that are not measured (the warm-up and one extra run), after
// the page settled, so they cost the measured runs nothing and a deferred or transition render
// has landed. Two samples per side tell content that changes by itself (a clock, a random id, an
// animation) from a change made by the code: what differs between runs of the same code is left
// out, with a warning.

export const BEHAVIOR_VERSION = 1;
// The fewest snapshots of a side that can tell "changes by itself" from "changed by the code".
export const MIN_SAMPLES = 2;
export const STYLE_PROPS = ['color', 'background', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'text-transform', 'opacity'];
const LIMITS = { maxItems: 1500, maxControls: 400, maxText: 160 };

// ---------- in the page ----------
// Both functions below are serialized into the page by page.evaluate: they must not use anything
// from this module's scope.

// What React and the page are doing right now. React's own bookkeeping says whether a render is
// still scheduled (a transition, a deferred value, a Suspense retry): the commit count alone
// looks quiet while a long concurrent render is in progress.
export function probeInPage() {
  let s = window.__RD_BEHAVIOR__;
  if (!s) {
    s = window.__RD_BEHAVIOR__ = { mutations: 0, roots: [], scanned: 0 };
    try {
      new MutationObserver((list) => { s.mutations += list.length; })
        .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    } catch { /* no document element yet */ }
  }
  const now = performance.now();
  if (!s.roots.length || now - s.scanned > 1000) {
    s.scanned = now;
    const roots = new Set();
    const look = (node) => {
      const legacy = node._reactRootContainer; // ReactDOM.render: the root (18) or a wrapper of it (17)
      if (legacy) roots.add(legacy._internalRoot || legacy);
      for (const k of Object.keys(node)) {
        if (k.startsWith('__reactContainer$') && node[k] && node[k].stateNode) roots.add(node[k].stateNode);
      }
    };
    try { look(document); for (const el of document.querySelectorAll('*')) look(el); } catch { /* best effort */ }
    s.roots = [...roots];
  }
  let pending = false, animating = false;
  for (const r of s.roots) if (typeof r.pendingLanes === 'number' && r.pendingLanes !== 0) pending = true;
  try {
    // Only animations that end: a spinner runs forever and is handled as changing content.
    for (const a of document.getAnimations()) {
      const end = a.effect && a.effect.getComputedTiming().endTime;
      if (a.playState === 'running' && Number.isFinite(end)) { animating = true; break; }
    }
  } catch { /* Web Animations unavailable */ }
  return { commits: window.__RPA__ ? window.__RPA__.commitCount() : 0, mutations: s.mutations, pending, animating, roots: s.roots.length };
}

function captureInPage({ maxItems, maxControls, maxText }) {
  const view = { l: 0, t: 0, r: window.innerWidth, b: window.innerHeight };
  const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const cut = (v, n) => (v.length > n ? v.slice(0, n - 1) + '…' : v);
  const field = (v) => v.replace(/\t/g, ' ');
  const styles = [], styleIds = new Map(), texts = [], controls = [];
  let truncated = false, blocks = 0, run = null;
  const flush = () => {
    if (!run) return;
    const t = clean(run.raw);
    if (t) { if (texts.length < maxItems) texts.push(run.style + '\t' + cut(t, maxText)); else truncated = true; }
    run = null;
  };
  const transparent = (c) => !c || c === 'transparent' || /^rgba\(.*,\s*0\)$/.test(c) || /\/\s*0\)$/.test(c);
  const clips = (v) => v === 'hidden' || v === 'clip' || v === 'auto' || v === 'scroll';
  const inside = (r, clip) => r.width > 0 && r.height > 0 && r.right > clip.l && r.left < clip.r && r.bottom > clip.t && r.top < clip.b;
  const range = document.createRange();
  const textVisible = (node, clip) => {
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (inside(r, clip)) return true;
    return false;
  };
  const styleId = (cs, bg, deco, opacity) => {
    const sig = [cs.color, bg, cs.fontSize, cs.fontWeight, cs.fontStyle, deco || 'none', cs.textTransform || 'none', String(Math.round(opacity * 100) / 100)].join('|');
    let id = styleIds.get(sig);
    if (id === undefined) { id = styles.length; styles.push(sig); styleIds.set(sig, id); }
    return id;
  };
  // A name a user would recognize the element by. Generated ids (useId, uuids, counters) are not
  // names: they change when the tree is restructured.
  const nameOf = (el, withText) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return cut(clean(aria), 60);
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = clean(by.split(/\s+/).map((id) => { const n = document.getElementById(id); return n ? n.textContent : ''; }).join(' '));
      if (t) return cut(t, 60);
    }
    if (el.labels && el.labels.length) { const t = clean(el.labels[0].textContent); if (t) return cut(t, 60); }
    for (const a of ['placeholder', 'name', 'alt', 'title']) { const v = el.getAttribute(a); if (v) return cut(clean(v), 60); }
    if (withText) { const t = clean(el.textContent); if (t) return cut(t, 40); }
    return el.id && /^[A-Za-z][\w-]*$/.test(el.id) && !/\d{4,}/.test(el.id) ? '#' + el.id : '';
  };
  const FORM = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
  const ARIA = ['aria-checked', 'aria-selected', 'aria-expanded', 'aria-pressed', 'aria-current', 'aria-disabled', 'aria-invalid'];
  const kindOf = (el) => (el.tagName === 'INPUT' ? 'input:' + (el.type || 'text') : el.getAttribute('role') ? 'role=' + el.getAttribute('role') : el.tagName.toLowerCase());
  const stateOf = (el) => {
    const out = [];
    const tag = el.tagName;
    if (tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) out.push(el.indeterminate ? 'indeterminate' : el.checked ? 'checked' : 'unchecked');
    else if (tag === 'INPUT' && el.type === 'password') out.push('value=(' + el.value.length + ' characters)'); // never the secret itself
    else if (tag === 'INPUT' && el.type === 'file') out.push('files=' + (el.files ? el.files.length : 0));
    else if (tag === 'INPUT' || tag === 'TEXTAREA') out.push('value=' + JSON.stringify(cut(String(el.value), 120)));
    else if (tag === 'SELECT') out.push('selected=' + JSON.stringify(cut([...el.selectedOptions].map((o) => clean(o.label || o.textContent)).join(', '), 120)));
    else if (tag === 'DETAILS' || tag === 'DIALOG') out.push(el.open ? 'open' : 'closed');
    else if (tag === 'IMG') {
      let src = el.currentSrc || el.src || '';
      try { src = /^data:/.test(src) ? 'data:(' + src.length + ' bytes)' : new URL(src, location.href).pathname; } catch { /* keep as written */ }
      out.push('src=' + src);
    }
    if (el.disabled) out.push('disabled');
    for (const a of ARIA) if (el.hasAttribute(a)) out.push(a + '=' + el.getAttribute(a));
    return out.join(' ');
  };
  const isControl = (el) => FORM.has(el.tagName) ? el.type !== 'hidden'
    : el.tagName === 'IMG' || el.tagName === 'DETAILS' || el.tagName === 'DIALOG' || (el.tagName === 'BUTTON' && el.disabled) || ARIA.some((a) => el.hasAttribute(a));
  const describe = (el) => kindOf(el) + '\t' + field(nameOf(el, !FORM.has(el.tagName) && el.tagName !== 'IMG'));

  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'TITLE']);
  const walk = (el, ctx) => {
    if (SKIP.has(el.tagName)) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.contentVisibility === 'hidden') return;
    const shown = cs.visibility === 'visible';
    let clip = cs.position === 'fixed' ? view : ctx.clip; // a fixed element is clipped by the viewport only
    let rect = null;
    const box = () => rect || (rect = el.getBoundingClientRect());
    // A native control hidden for a styled one (opacity 0, 1 px) still holds the state the user set.
    if (isControl(el) && (shown || FORM.has(el.tagName)) && inside(box(), clip)) {
      if (controls.length < maxControls) controls.push(describe(el) + '\t' + field(stateOf(el))); else truncated = true;
    }
    if (FORM.has(el.tagName) || el.tagName === 'IMG') return; // their content is not page text
    const opacity = ctx.opacity * (Number.isFinite(parseFloat(cs.opacity)) ? parseFloat(cs.opacity) : 1);
    if (opacity <= 0.01) return;
    if (el.tagName === 'BR') { if (run) run.raw += ' '; return; }
    const inline = cs.display === 'inline' || cs.display === 'contents';
    if (cs.display !== 'contents' && (clips(cs.overflowX) || clips(cs.overflowY))) {
      const r = box();
      clip = { l: Math.max(clip.l, r.left), t: Math.max(clip.t, r.top), r: Math.min(clip.r, r.right), b: Math.min(clip.b, r.bottom) };
      if (clip.r <= clip.l || clip.b <= clip.t) return; // scrolled out of its container or off the screen
    }
    // Text that sits in one block with one style is one item, however many nodes and inline
    // wrappers hold it: "selected: " + "5" and "selected: 5" read the same.
    if (!inline) flush();
    const block = inline ? ctx.block : ++blocks;
    const bg = transparent(cs.backgroundColor) ? ctx.bg : cs.backgroundColor;
    const line = cs.textDecorationLine && cs.textDecorationLine !== 'none' ? cs.textDecorationLine : '';
    // text-decoration is drawn through descendants without being inherited by them.
    const deco = line && !ctx.deco.includes(line) ? (ctx.deco ? ctx.deco + ' ' + line : line) : ctx.deco;
    let id = -1;
    const kids = el.shadowRoot ? el.shadowRoot.childNodes : el.tagName === 'SLOT' && el.assignedNodes({ flatten: true }).length ? el.assignedNodes({ flatten: true }) : el.childNodes;
    for (const child of kids) {
      if (child.nodeType === 3) {
        if (!shown) continue;
        if (!/\S/.test(child.data)) { if (run && run.block === block) run.raw += ' '; continue; }
        if (!textVisible(child, clip)) continue;
        if (id < 0) id = styleId(cs, bg, deco, opacity);
        if (run && run.block === block && run.style === id) run.raw += child.data;
        else { flush(); run = { block, style: id, raw: child.data }; }
      } else if (child.nodeType === 1) walk(child, { clip, block, bg, deco, opacity });
    }
    if (!inline) flush();
  };
  const root = document.body || document.documentElement;
  if (root) walk(root, { clip: view, block: 0, bg: 'none', deco: '', opacity: 1 });
  flush();
  const active = document.activeElement;
  return {
    url: location.pathname + location.search + location.hash,
    title: clean(document.title),
    focus: active && active !== document.body && active !== document.documentElement ? describe(active).replace('\t', ' ').trim() : null,
    styles, texts, controls, truncated,
  };
}

// ---------- recording (measure.mjs) ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const firstLine = (e) => String(e && e.message || e).split('\n')[0].slice(0, 200);

// Settled = for `quietMs` in a row: no React commit, no DOM mutation, nothing scheduled in React,
// no CSS transition or finite animation running, no fetch/XHR in flight. Returns why it gave up
// when the page did not get there within `timeoutMs` (it is then captured as it is).
export async function settle(page, { quietMs, timeoutMs, inflight = () => 0, probe = probeInPage, wait = sleep, now = Date.now }) {
  const start = now();
  let last = null, since = start, why = null;
  for (;;) {
    let cur = null;
    try { cur = await page.evaluate(probe); } catch { await page.waitForLoadState('domcontentloaded').catch(() => {}); }
    const t = now();
    const busy = !cur ? 'the page was navigating'
      : cur.pending ? 'React still had work scheduled'
        : cur.animating ? 'a CSS transition or animation was running'
          : inflight() ? 'a fetch/XHR request was in flight'
            : last && cur.commits !== last.commits ? 'React kept committing'
              : last && cur.mutations !== last.mutations ? 'the DOM kept changing' : null;
    if (busy || !last) { since = t; why = busy || why; }
    else if (t - since >= quietMs) return { settled: true, waitedMs: t - start };
    if (cur) last = cur;
    if (t - start >= timeoutMs) return { settled: false, waitedMs: t - start, why: why || 'the page could not be read' };
    await wait(50);
  }
}

// How long a snapshot waits for the page. Under CPU throttling a transition takes that much longer.
export const settleTimeouts = (cpu = 1) => ({ quietMs: 400, timeoutMs: Math.round(5000 * Math.max(1, cpu / 4)), afterTimeoutMs: 1500 });

// One run's recorder. `take(step)` is called where the scenario leaves a step and when it ends.
// A snapshot that cannot be taken is recorded as such: it never fails the run.
export function behaviorRecorder(page, { cpu = 1, cdp = null } = {}) {
  const steps = [];
  const timeouts = settleTimeouts(cpu);
  // A request that has been open for seconds is a stream or a long poll, not a response the page waits for.
  const open = new Map();
  const isApi = (req) => req.resourceType() === 'fetch' || req.resourceType() === 'xhr';
  page.on('request', (req) => { if (isApi(req)) open.set(req, Date.now()); });
  page.on('requestfinished', (req) => open.delete(req));
  page.on('requestfailed', (req) => open.delete(req));
  const inflight = () => { let n = 0; for (const t of open.values()) if (Date.now() - t < 2000) n++; return n; };
  let gaveUp = false;
  return {
    steps,
    async take(step) {
      const entry = { step: String(step) };
      try {
        // A page that never settles (an animation, a poll) is waited for in full once per run.
        const s = await settle(page, { quietMs: timeouts.quietMs, timeoutMs: gaveUp ? timeouts.afterTimeoutMs : timeouts.timeoutMs, inflight });
        entry.settled = s.settled;
        if (!s.settled) { entry.unsettled = s.why; gaveUp = true; }
        // Reading every visible text is the tool's work, not the page's: at full speed.
        if (cdp && cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        try { Object.assign(entry, await page.evaluate(captureInPage, LIMITS)); } finally {
          if (cdp && cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu }).catch(() => {});
        }
      } catch (e) { entry.error = firstLine(e); }
      steps.push(entry);
      return entry;
    },
  };
}

// ---------- comparison (compare.mjs) ----------
const quote = (s) => JSON.stringify(s.length > 60 ? s.slice(0, 59) + '…' : s);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const usable = (snap) => snap && !snap.error && Array.isArray(snap.texts) && Array.isArray(snap.controls) && Array.isArray(snap.styles);

const textItems = (snap) => snap.texts.map((s) => { const i = s.indexOf('\t'); return { key: s.slice(i + 1), attr: snap.styles[+s.slice(0, i)] || '' }; });
const controlItems = (snap) => snap.controls.map((s) => { const [kind, name = '', state = ''] = s.split('\t'); return { key: kind + '\t' + name, attr: state }; });
const controlName = (key) => { const [kind, name] = key.split('\t'); return name ? `${kind} ${quote(name)}` : kind; };

// Longest common subsequence of the keys: which items of `a` are which items of `b`.
// Returns [i, j] pairs in order (i or j is -1 for an item that has no partner).
function align(a, b) {
  const ops = [];
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start].key === b[start].key) start++;
  while (endA > start && endB > start && a[endA - 1].key === b[endB - 1].key) { endA--; endB--; }
  for (let i = 0; i < start; i++) ops.push([i, i]);
  const n = endA - start, m = endB - start;
  if (n && m && n * m <= 6e6) {
    const w = m + 1;
    const table = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      table[i * w + j] = a[start + i].key === b[start + j].key ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[start + i].key === b[start + j].key) { ops.push([start + i, start + j]); i++; j++; }
      else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) ops.push([start + i++, -1]);
      else ops.push([-1, start + j++]);
    }
    for (; i < n; i++) ops.push([start + i, -1]);
    for (; j < m; j++) ops.push([-1, start + j]);
  } else {
    for (let i = 0; i < n; i++) ops.push([start + i, -1]);
    for (let j = 0; j < m; j++) ops.push([-1, start + j]);
  }
  for (let k = 0; endA + k < a.length; k++) ops.push([endA + k, endB + k]);
  return ops;
}

// The differences between two item lists: items gone, items new, items that took another's place
// (the k-th item gone and the k-th new one between the same neighbours), and items that kept
// their key and changed their attribute (a text its style, a control its state).
export function diffItems(a, b) {
  const out = { removed: [], added: [], replaced: [], changed: [] };
  let gone = [], fresh = [];
  const close = () => {
    const pairs = Math.min(gone.length, fresh.length);
    for (let k = 0; k < pairs; k++) out.replaced.push({ i: gone[k], j: fresh[k], from: a[gone[k]], to: b[fresh[k]] });
    for (const i of gone.slice(pairs)) out.removed.push({ i, item: a[i] });
    for (const j of fresh.slice(pairs)) out.added.push({ j, item: b[j] });
    gone = []; fresh = [];
  };
  for (const [i, j] of align(a, b)) {
    if (i >= 0 && j >= 0) { close(); if (a[i].attr !== b[j].attr) out.changed.push({ i, j, item: a[i], from: a[i].attr, to: b[j].attr }); }
    else if (i >= 0) gone.push(i); else fresh.push(j);
  }
  close();
  return out;
}

// What changes by itself: positions and keys that differ between samples of the same code.
function volatility(samples, items) {
  const v = { index: new Set(), attr: new Set(), keys: new Set(), count: 0, example: null };
  const base = items(samples[0]);
  for (const other of samples.slice(1)) {
    const d = diffItems(base, items(other));
    for (const x of d.removed) { v.index.add(x.i); v.keys.add(x.item.key); }
    for (const x of d.added) v.keys.add(x.item.key);
    for (const x of d.replaced) { v.index.add(x.i); v.keys.add(x.from.key); v.keys.add(x.to.key); }
    for (const x of d.changed) v.attr.add(x.i);
    const first = d.replaced[0] ? [d.replaced[0].from.key, d.replaced[0].to.key] : d.removed[0] ? [d.removed[0].item.key, null] : d.added[0] ? [null, d.added[0].item.key] : d.changed[0] ? [d.changed[0].item.key, d.changed[0].item.key] : null;
    v.count += d.removed.length + d.added.length + d.replaced.length + d.changed.length;
    v.example ||= first;
  }
  return v;
}

// A time of day or an age ("12:04:31", "3 min ago") differs between two measurements made minutes
// apart whatever the code does.
const CLOCK = /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]\.?m\.?)?|\b(?:\d+|an?|few)\s*(?:s|sec|secs|seconds?|m|min|mins|minutes?|h|hrs?|hours?)\s+ago\b|\bjust now\b/gi;
const withoutClock = (s) => s.replace(CLOCK, '\u23f1');
const clockOnly = (x, y) => x !== y && withoutClock(x) === withoutClock(y);

function diffStep(label, before, after) {
  const differences = [], ignored = [], notes = [];
  const add = (kind, count, message) => differences.push({ step: label, kind, count, message });
  const b0 = before[0], a0 = after[0];
  for (const [what, read, describe] of [['URL', (s) => s.url, (v) => v || '(none)'], ['document title', (s) => s.title, (v) => quote(v || '')], ['focus', (s) => s.focus, (v) => v || 'nothing focused']]) {
    if (read(b0) === read(a0)) continue;
    const moving = [before, after].some((side) => side.some((s) => read(s) !== read(side[0])));
    if (moving) ignored.push({ step: label, what, count: 1, example: `${describe(read(b0))} / ${describe(read(a0))}` });
    else add(what === 'URL' ? 'url' : what === 'focus' ? 'focus' : 'title', 1, `${what}: ${describe(read(b0))} → ${describe(read(a0))}`);
  }
  for (const [what, items] of [['text', textItems], ['control', controlItems]]) {
    const vb = volatility(before, items), va = volatility(after, items);
    const keys = new Set([...vb.keys, ...va.keys]);
    const d = diffItems(items(b0), items(a0));
    let skipped = 0;
    const keep = (list, test) => list.filter((x) => { const drop = test(x); if (drop) skipped++; return !drop; });
    const removed = keep(d.removed, (x) => vb.index.has(x.i) || keys.has(x.item.key));
    const added = keep(d.added, (x) => va.index.has(x.j) || keys.has(x.item.key));
    let replaced = keep(d.replaced, (x) => vb.index.has(x.i) || va.index.has(x.j) || keys.has(x.from.key) || keys.has(x.to.key));
    const changed = keep(d.changed, (x) => vb.attr.has(x.i) || va.attr.has(x.j) || vb.index.has(x.i) || va.index.has(x.j));
    const selfChanging = Math.max(vb.count, va.count); // the same content on both sides: counted once
    if (selfChanging) {
      const ex = vb.example || va.example;
      const show = (key) => (what === 'text' ? quote(key) : controlName(key));
      ignored.push({ step: label, what, count: selfChanging,
        example: ex[0] !== null && ex[1] !== null && ex[0] !== ex[1] ? `${show(ex[0])} / ${show(ex[1])}` : show(ex[0] ?? ex[1]) });
    }
    if (what === 'text') {
      const clocks = replaced.filter((x) => clockOnly(x.from.key, x.to.key));
      if (clocks.length) {
        notes.push(`after ${label}: ${plural(clocks.length, 'text')} differ only in a time of day or an age (${quote(clocks[0].from.key)} → ${quote(clocks[0].to.key)}): read as a clock, not as a change.`);
        replaced = replaced.filter((x) => !clocks.includes(x));
      }
      // Style changes by property: "33 visible texts: color A → B".
      const groups = new Map();
      for (const x of changed) {
        const from = x.from.split('|'), to = x.to.split('|');
        STYLE_PROPS.forEach((prop, k) => {
          if (from[k] === to[k]) return;
          const id = `${prop}\t${from[k]}\t${to[k]}`;
          const g = groups.get(id) || { prop, from: from[k], to: to[k], texts: [] };
          g.texts.push(x.item.key); groups.set(id, g);
        });
      }
      for (const g of groups.values())
        add('style', g.texts.length, `${plural(g.texts.length, 'visible text')}: ${g.prop} ${g.from} → ${g.to} (${g.texts.length > 3 ? 'e.g. ' : ''}${g.texts.slice(0, 3).map(quote).join(', ')})`);
      if (replaced.length) add('text', replaced.length, replaced.length <= 3
        ? replaced.map((x) => `text ${quote(x.from.key)} → ${quote(x.to.key)}`).join('; ')
        : `${replaced.length} texts changed (e.g. ${replaced.slice(0, 2).map((x) => `${quote(x.from.key)} → ${quote(x.to.key)}`).join('; ')})`);
      if (removed.length) add('removed', removed.length, `${plural(removed.length, 'text')} no longer visible: ${removed.slice(0, 3).map((x) => quote(x.item.key)).join(', ')}${removed.length > 3 ? ', …' : ''}`);
      if (added.length) add('added', added.length, `${plural(added.length, 'new visible text')}: ${added.slice(0, 3).map((x) => quote(x.item.key)).join(', ')}${added.length > 3 ? ', …' : ''}`);
    } else {
      for (const x of changed.slice(0, 4)) add('control', 1, `${controlName(x.item.key)}: ${x.from || '(no state)'} → ${x.to || '(no state)'}`);
      if (changed.length > 4) add('control', changed.length - 4, `${changed.length - 4} more controls changed state`);
      if (replaced.length) add('control', replaced.length, `${plural(replaced.length, 'control')} replaced: ${replaced.slice(0, 3).map((x) => `${controlName(x.from.key)} → ${controlName(x.to.key)}`).join('; ')}${replaced.length > 3 ? '; …' : ''}`);
      if (removed.length) add('control', removed.length, `${plural(removed.length, 'control or image', 'controls or images')} no longer visible: ${removed.slice(0, 3).map((x) => controlName(x.item.key)).join(', ')}${removed.length > 3 ? ', …' : ''}`);
      if (added.length) add('control', added.length, `${plural(added.length, 'new visible control or image', 'new visible controls or images')}: ${added.slice(0, 3).map((x) => controlName(x.item.key)).join(', ')}${added.length > 3 ? ', …' : ''}`);
    }
  }
  return { differences, ignored, notes };
}

// The samples of one side that can be compared: complete, and of the same journey as the first.
function samplesOf(behavior) {
  const all = (behavior?.samples || []).filter((s) => s && Array.isArray(s.steps) && s.steps.length);
  if (!all.length) return [];
  const labels = (s) => s.steps.map((x) => x.step).join('\n');
  return all.filter((s) => labels(s) === labels(all[0]));
}

// Compares the `behavior` field of two reports.
//   status 'same'     nothing a user can see differs at the end of any step
//          'changed'  something does: `differences[]` says what, after which step
//          'skipped'  it could not be checked: `reason` says why (never a refusal by itself)
export function compareBehavior(before, after) {
  const skipped = (reason) => ({ status: 'skipped', reason, differences: [], ignored: [], notes: [] });
  const missing = [['before', before], ['after', after]].filter(([, b]) => !b || !Array.isArray(b.samples)).map(([side]) => side);
  if (missing.length) return skipped(`${missing.join(' and ')} ${missing.length > 1 ? 'have' : 'has'} no behavior snapshots (measured with an older version)`);
  const bs = samplesOf(before), as = samplesOf(after);
  for (const [side, list] of [['before', bs], ['after', as]]) {
    if (list.length < MIN_SAMPLES)
      return skipped(`${side} has ${list.length} usable behavior snapshot${list.length === 1 ? '' : 's'} and the check needs ${MIN_SAMPLES} to tell a change from content that changes by itself`);
  }
  const labels = bs[0].steps.map((s) => s.step);
  if (labels.join('\n') !== as[0].steps.map((s) => s.step).join('\n'))
    return skipped(`the scenario steps differ (${labels.join(' → ')} vs ${as[0].steps.map((s) => s.step).join(' → ')})`);
  const out = { status: 'same', steps: labels.length, samples: { before: bs.length, after: as.length }, differences: [], ignored: [], notes: [] };
  let checked = 0;
  labels.forEach((label, k) => {
    const b = bs.map((s) => s.steps[k]), a = as.map((s) => s.steps[k]);
    const bad = [...b, ...a].find((s) => !usable(s));
    if (bad) { out.notes.push(`after ${label}: not checked, a snapshot could not be taken (${bad.error || 'incomplete'}).`); return; }
    checked++;
    const d = diffStep(label, b, a);
    // Said with the difference, not instead of it: a page that never settles is still compared.
    const unsettled = [...b, ...a].find((s) => s.settled === false);
    if (unsettled && d.differences.length) out.notes.push(`after ${label}: the page had not settled when it was captured (${unsettled.unsettled || 'still changing'}); if the difference above is a render that was still on its way, wait for its result in the scenario.`);
    if ([...b, ...a].some((s) => s.truncated)) out.notes.push(`after ${label}: more than ${LIMITS.maxItems} visible texts or ${LIMITS.maxControls} controls; the rest was not compared.`);
    out.differences.push(...d.differences); out.ignored.push(...d.ignored); out.notes.push(...d.notes);
  });
  if (!checked) return { ...skipped('no step could be captured on both sides'), notes: out.notes };
  out.checkedSteps = checked;
  if (out.differences.length) out.status = 'changed';
  return out;
}

// One line per difference, for compare.mjs and the Stop hook.
export const describeDifference = (d) => `after ${d.step}: ${d.message}`;
