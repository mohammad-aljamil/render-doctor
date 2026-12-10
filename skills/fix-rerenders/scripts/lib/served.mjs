// Fingerprint of the code the browser was served during one scenario run.
//
// A before/after verdict only means something when the after run executed different code. A dev
// server that missed a file change (a watcher that did not fire, the wrong server, a build that
// has not finished) serves the old code, and the gate would then judge noise: usually NO-CHANGE,
// so a correct fix gets reverted. compare.mjs refuses a verdict when both reports ran the same
// code.
//
// The check must never be wrong in the direction that refuses a real edit, and it should not
// silently stop working either. Both happened on real frameworks, so what is hashed is split in
// two (fingerprint version 2):
//
//   code   the app's own scripts and stylesheets. Static files: after the stamps below are
//          removed, the same source gives the same bytes on every load. Only this part can say
//          "different".
//   rest   everything that can change between two loads of the SAME code, or change without a
//          script changing: documents (server-rendered HTML carries request ids, nonces, data),
//          server-rendered payloads fetched later (React Server Component payloads on a client
//          navigation, Remix / React Router loader data, Next.js pages-router data) and scripts
//          from another site (tag managers, widgets). A difference here proves nothing either
//          way, so it never says "different", but it does keep the answer from being
//          "identical": a Server Component or loader edit reaches the browser only this way.
//
//   identical  code and rest are both known and equal: every byte the browser got was the same.
//   different  the app's own scripts or stylesheets differ.
//   skipped    anything else (a body that could not be read, a request still unanswered when
//              the run ended, reports written by different versions, or equal code with a
//              different rest). Skipped never blocks a verdict.
//
// Not seen at all: code that reaches the page another way (fetch()ed and evaluated, wasm, some
// worker scripts) and plain API responses. An edit that only changes those looks identical;
// compare.mjs names --allow-mismatch for that case.
import { createHash } from 'node:crypto';

export const FINGERPRINT_VERSION = 2;

const CODE_TYPES = new Set(['document', 'script', 'stylesheet']);
const sha = (data) => createHash('sha256').update(data).digest('hex');

// ---------- what is not code ----------
// Everything removed here was observed to differ between two loads of identical source
// (Vite 7, Next.js 16.5 with Turbopack and with webpack), or is a per-request token by
// definition. Each rule removes a value that is not executed as app code, so two different
// sources can only become equal when a timestamp-like number in a query string is the ONLY
// thing an edit changed.
const SEP = '(?:&amp;|\\\\u0026|&)'; // "&" as it appears in JS, in HTML attributes and in JSON inside HTML
// A cache-busting query parameter: any short name, and a value that is a Unix time in seconds or
// milliseconds between 2014 and 2039 ("?t=1796903297889" Vite stamps on the importers of a
// hot-updated module, "?v=1796932318596" Next.js dev puts on its CSS, fonts and entry scripts,
// "?ts=", "?_="). A number of another length, or one followed by more characters, is kept.
const STAMP = new RegExp(`(\\?|${SEP})[A-Za-z_][\\w.-]{0,15}=(?:1[4-9]|2[01])(?:\\d{8}|\\d{11})(?![\\w.%+-])(${SEP})?`, 'g');
// "?t=1&x=2" -> "?x=2", "?x=2&t=1" -> "?x=2", "?t=1" -> "". Repeated, because a match takes the
// separator the next stamp would need ("?t=1&v=2"). Also used on request URLs (lib/har.mjs).
export function unstamped(s) {
  for (let i = 0; i < 4; i++) {
    const next = s.replace(STAMP, (all, lead, sep) => (!sep ? '' : lead === '?' ? '?' : sep));
    if (next === s) break;
    s = next;
  }
  return s;
}
const RULES = [
  // Inline source maps are never executed, and webpack repeats the build hash inside them.
  [/(sourceMappingURL=data:)[^\s'"\\]*/g, '$1'],
  // webpack's hash of the whole compilation in the runtime chunk. It changes when a route is
  // compiled for the first time, with no source changed; a changed module changes its own chunk.
  [/(__webpack_require__\.h\s*=\s*(?:\(\)\s*=>|function\s*\(\)\s*\{\s*return)\s*\(?\s*)(["'])[0-9a-f]{8,64}\2/g, '$1$2$2'],
  [/(\bhotCurrentHash\s*=\s*)(["'])[0-9a-f]{8,64}\2/g, '$1$2$2'], // webpack 4 (not verified on a real build)
];
// Only in documents and server-rendered payloads.
const RENDERED_RULES = [
  [/(\b__next_r\s*=\s*)(["'])[\w-]{6,64}\2/g, '$1$2$2'], // Next.js: id of this request
  [/(\b__nextHmrInitialVersion\s*=\s*)(["'])\d+\2/g, '$1$2$2'], // Next.js + Turbopack: counts hot updates since the server started
  // Next.js RSC payloads key the viewport and metadata boundaries with the request id
  // (["$","$L5c","a6aecda5v",{…}], the id of the x-nextjs-request-id header).
  [/("\$L?[0-9a-f]+",")[0-9a-f]{8}([vm]",)/g, '$1$2'],
  // Per-request tokens by definition (not verified on a real app): CSP nonces and CSRF tokens.
  [/(\snonce=)(["'])[^"']{8,}\2/g, '$1$2$2'],
  [/(\\?"nonce\\?":\\?")[^"\\]{8,}/g, '$1'],
  [/(<meta\s+name=["']csrf-token["']\s+content=)(["'])[^"']*\2/gi, '$1$2$2'],
  [/(name=["'](?:authenticity_token|csrfmiddlewaretoken|_csrf|_token|__RequestVerificationToken)["'][^>]*?\svalue=)(["'])[^"']*\2/gi, '$1$2$2'],
];
const STATIC_TYPES = new Set(['script', 'stylesheet']);
// The body as text without the stamps above. `type` is the Playwright resource type, or
// 'payload'; unknown types get every rule.
export function stampless(data, type) {
  let s = unstamped(Buffer.isBuffer(data) ? data.toString('latin1') : String(data));
  for (const [re, to] of RULES) s = s.replace(re, to);
  if (!STATIC_TYPES.has(type)) for (const [re, to] of RENDERED_RULES) s = s.replace(re, to);
  return s;
}

// Playwright resource type of a request that carries code.
export const isCodeRequest = (resourceType) => CODE_TYPES.has(resourceType);
// ... and the HTTP status of a response to it that has a body.
const hasBody = (status) => status >= 200 && status < 300 && status !== 204 && status !== 205;
export const isCodeResponse = (resourceType, status) => isCodeRequest(resourceType) && hasBody(status);

// A fetch()/XHR whose response is rendered by the app's server code, not data from an API:
// 'rsc' (React Server Components: Next.js App Router navigations, refreshes and server actions,
// Waku, anything answering text/x-component) or 'loader' (React Router 7 / Remix single fetch
// "*.data", Remix "?_data=", Next.js pages router "/_next/data/…json"). Null for everything else.
// At request time only the URL and the request headers are known; pass `contentType` when the
// response is there.
export function payloadKind({ resourceType, url, requestHeaders = {}, contentType = '' } = {}) {
  if (resourceType !== 'fetch' && resourceType !== 'xhr') return null;
  let u = null;
  try { u = new URL(String(url)); } catch { /* not a URL: only headers can tell */ }
  if (/^text\/x-component\b/i.test(contentType) || requestHeaders.rsc || u?.searchParams.has('_rsc')) return 'rsc';
  if (u && (u.pathname.endsWith('.data') || u.searchParams.has('_data') || u.pathname.includes('/_next/data/'))) return 'loader';
  return null;
}

// Host and path, without the query: dev servers append cache-busting queries (?t=, ?v=) that
// change between page loads of the same code. A hot-update chunk has the build hash in its name.
function resourceId(url) {
  let id;
  try { const u = new URL(url); id = u.host + u.pathname; } catch { id = String(url).split('?')[0]; }
  return id.replace(/\.[0-9a-f]{8,64}(\.hot-update\.)/, '.*$1');
}
// A webpack hot update that carries no module (only the runtime's new build hash): it arrives
// when the dev server compiles a route for the first time while the page is open. Not code.
// One that does carry modules is hashed like any script: the code changed under the run.
const EMPTY_HOT_UPDATE = /^\s*(?:["']use strict["'];?\s*)?(?:self|globalThis|window|this)\[["']webpackHotUpdate[^"']*["']\]\(\s*["'][^"']*["']\s*,\s*\{\s*\}\s*,/;
const isNoise = (id, text) => id.includes('.hot-update.') && EMPTY_HOT_UPDATE.test(text);

const LOOPBACK = /^(localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\]|.*\.localhost)$/i;
// Same machine or same hostname, whatever the port (an asset or module-federation server).
export function sameSite(a, b) {
  try {
    const x = new URL(a).hostname, y = new URL(b).hostname;
    return x === y || (LOOPBACK.test(x) && LOOPBACK.test(y));
  } catch { return false; }
}

export function servedTracker({ timeoutMs = 10000 } = {}) {
  const pending = [];
  const outstanding = new Map(); // request -> part ('code' | 'rest'), no response yet
  const scripts = new Set(); // URLs of the scripts seen, for lib/symbolicate.mjs registerScripts()
  let finished = false;
  return {
    // A request started / got its response or failed. `request` is any object identity.
    // `part` is 'rest' for documents, server-rendered payloads and scripts of another site.
    requested(request, part = 'code') { outstanding.set(request, part === 'rest' ? 'rest' : 'code'); },
    settled(request) { outstanding.delete(request); },
    // `read` returns the response body (Buffer or string), or a promise of it. `type` is the
    // Playwright resource type or 'payload'. Without `part`, the body counts as code, as every
    // body did before version 2 (a caller that cannot tell documents from scripts).
    add(url, read, { type = null, part = 'code' } = {}) {
      if (finished) return; // the result is already out: the run is over
      const id = resourceId(url);
      if (type === 'script') scripts.add(String(url));
      const where = part === 'rest' ? 'rest' : 'code';
      let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });
      pending.push(Promise.race([Promise.resolve().then(read), timeout])
        .then((data) => {
          if (!Buffer.isBuffer(data) && typeof data !== 'string') throw new Error('not a body');
          const text = stampless(data, type);
          return isNoise(id, text) ? null : { id, part: where, payload: type === 'payload', hash: sha(text) };
        })
        .catch(() => ({ id, part: where, payload: type === 'payload', hash: null }))
        .finally(() => clearTimeout(timer)));
    },
    scripts: () => [...scripts],
    async finish() {
      // Bodies whose response arrived while earlier ones were being read are waited for too.
      let all;
      do { all = await Promise.all(pending); } while (all.length !== pending.length);
      finished = true;
      const entries = all.filter(Boolean);
      const waiting = (part) => [...outstanding.values()].filter((p) => p === part).length;
      const digest = (part) => {
        const mine = entries.filter((e) => e.part === part);
        const unread = mine.filter((e) => e.hash === null).length + waiting(part);
        const lines = [...new Set(mine.filter((e) => e.hash !== null).map((e) => `${e.id} ${e.hash}`))].sort();
        return { unread, lines };
      };
      const code = digest('code'), rest = digest('rest');
      const resources = code.lines.length + rest.lines.length;
      const unread = code.unread + rest.unread;
      const payloads = new Set(entries.filter((e) => e.payload).map((e) => e.id)).size;
      const out = { hash: null, resources, unread, v: FINGERPRINT_VERSION, code: null, rest: null, payloads };
      if (!resources) return out; // nothing was served: nothing can be proven
      if (!code.unread) out.code = sha(code.lines.join('\n')).slice(0, 16);
      if (!rest.unread) out.rest = sha(rest.lines.join('\n')).slice(0, 16);
      // One hash over everything, for readers that only know version 1: equal only when all is.
      if (out.code && out.rest) out.hash = sha(`${out.code} ${out.rest}`).slice(0, 16);
      return out;
    },
  };
}

// The tracker wired to a Playwright page: every document, script, stylesheet and
// server-rendered payload the page is served, each in its part. Call finish() before the page
// closes (bodies are read from it).
//
// A script the page requests twice (a preload, then the real load) is answered once with 200
// and once with 304, and the browser may hand back an empty body for the 200 (measured on
// Next.js + Turbopack: the same chunk had 35 KB in one load and 0 bytes in the next). Hashing
// that would make identical code look different, so a script or stylesheet of the app whose
// body the browser no longer has is read again from the server it came from.
export function trackPage(page, { refetch, ...opts } = {}) {
  const tracker = servedTracker(opts);
  const again = refetch || (async (url) => {
    // The context's own request API sends its cookies; it does not fire page events.
    if (page.request?.get) { const r = await page.request.get(url, { timeout: opts.timeoutMs || 10000 }); if (!r.ok()) throw new Error(`HTTP ${r.status()}`); return r.body(); }
    const r = await fetch(url, { signal: AbortSignal.timeout(opts.timeoutMs || 10000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  });
  let site = null; // URL of the first document: the app being measured
  const info = (req, contentType = '') => ({ resourceType: req.resourceType(), url: req.url(), requestHeaders: safe(() => req.headers()) || {}, contentType });
  const partOf = (req, contentType) => {
    const type = req.resourceType();
    if (type === 'document') { site ||= req.url(); return { part: 'rest', type }; }
    if (type === 'script' || type === 'stylesheet') return { part: !site || sameSite(site, req.url()) ? 'code' : 'rest', type };
    return payloadKind(info(req, contentType)) ? { part: 'rest', type: 'payload' } : null;
  };
  page.on('request', (req) => { const p = partOf(req); if (p) tracker.requested(req, p.part); });
  page.on('requestfailed', (req) => tracker.settled(req));
  page.on('response', (res) => {
    const req = res.request();
    const status = res.status();
    const p = hasBody(status) || status === 304 ? partOf(req, safe(() => res.headers()['content-type']) || '') : null;
    if (p && p.part === 'code') {
      tracker.add(res.url(), async () => {
        const body = status === 304 ? null : await Promise.resolve(res.body()).catch(() => null);
        return body && body.length ? body : again(res.url());
      }, p);
    } else if (p && status !== 304) tracker.add(res.url(), () => res.body(), p);
    tracker.settled(req);
  });
  return tracker;
}
const safe = (fn) => { try { return fn(); } catch { return null; } };

// ---------- comparing two reports ----------
const known = (x) => (typeof x === 'string' && x ? x : null);
const versionOf = (served) => (served && Number.isFinite(served.v) ? served.v : 1);
const whyNone = (served) => (!served ? 'has none (older report or --warmup 0)' : 'could not read every served file');

// Did two reports run the same code? { check, reason, message }: `check` is 'identical',
// 'different' or 'skipped' (see the top of this file); `reason` says why a check was skipped
// ('no-fingerprint', 'version', 'server-output') and `message` is a sentence for the summary.
export function servedCheck(before, after) {
  const skipped = (reason, message) => ({ check: 'skipped', reason, message });
  if (!before || !after) return skipped('no-fingerprint', `it needs a code fingerprint in both reports (before ${before ? 'has one' : whyNone(before)}, after ${after ? 'has one' : whyNone(after)})`);
  if (versionOf(before) !== versionOf(after))
    return skipped('version', 'the two reports were written by different versions of measure.mjs, whose code fingerprints cannot be compared: measure both sides with the same version');
  if (versionOf(after) < 2) {
    // Version 1: one hash over documents, scripts and stylesheets.
    const a = known(before.hash), b = known(after.hash);
    if (!a || !b) return skipped('no-fingerprint', `it needs a code fingerprint in both reports (before ${a ? 'has one' : whyNone(before)}, after ${b ? 'has one' : whyNone(after)})`);
    return a === b ? { check: 'identical', reason: null, message: 'every document, script and stylesheet served is byte-identical' }
      : { check: 'different', reason: null, message: 'the served code differs' };
  }
  const a = known(before.code), b = known(after.code);
  if (!a || !b) return skipped('no-fingerprint', `it needs a code fingerprint in both reports (before ${a ? 'has one' : whyNone(before)}, after ${b ? 'has one' : whyNone(after)})`);
  if (a !== b) return { check: 'different', reason: null, message: "the app's scripts or stylesheets differ" };
  const ra = known(before.rest), rb = known(after.rest);
  if (ra && rb && ra === rb) {
    const n = after.payloads ? ` and ${after.payloads} server-rendered payload(s)` : '';
    return { check: 'identical', reason: null, message: `every document, script and stylesheet${n} served is byte-identical` };
  }
  return skipped('server-output', "every script and stylesheet the app served is byte-identical to before, so a client-side edit did NOT reach the browser. "
    + `Only server-rendered output (the HTML${before.payloads || after.payloads ? ', Server Component or loader payloads' : ''}) or third-party scripts ${ra && rb ? 'differ' : 'could not be compared'}, `
    + 'and those can differ between two loads of the same code: a server-side edit (Server Component, loader, template) may or may not have arrived');
}

// 'identical' only when both fingerprints are known and equal; an unknown fingerprint on either
// side is 'skipped', never a refusal.
export function compareServed(before, after) {
  return servedCheck(before, after).check;
}
