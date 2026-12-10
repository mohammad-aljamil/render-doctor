import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { servedTracker, trackPage, isCodeResponse, payloadKind, stampless, sameSite, servedCheck, compareServed, FINGERPRINT_VERSION } from '../skills/fix-rerenders/scripts/lib/served.mjs';

const body = (text) => () => Promise.resolve(Buffer.from(text));
async function fingerprint(entries, opts) {
  const t = servedTracker(opts);
  for (const [url, read] of entries) t.add(url, read);
  return t.finish();
}

test('the same resources give the same hash, whatever order they arrived in', async () => {
  const a = await fingerprint([['http://localhost:5173/src/App.jsx', body('app')], ['http://localhost:5173/src/main.jsx', body('main')]]);
  const b = await fingerprint([['http://localhost:5173/src/main.jsx', body('main')], ['http://localhost:5173/src/App.jsx', body('app')]]);
  assert.equal(a.hash, b.hash);
  assert.match(a.hash, /^[0-9a-f]{16}$/);
  assert.equal(a.resources, 2);
});

test('one changed body changes the hash', async () => {
  const a = await fingerprint([['http://localhost:5173/src/App.jsx', body('const a = 1')], ['http://localhost:5173/src/main.jsx', body('main')]]);
  const b = await fingerprint([['http://localhost:5173/src/App.jsx', body('const a = 2')], ['http://localhost:5173/src/main.jsx', body('main')]]);
  assert.notEqual(a.hash, b.hash);
});

test('dev-server cache-busting queries do not change the hash; the path and the host do', async () => {
  const a = await fingerprint([['http://localhost:5173/src/App.jsx?t=1796894619535', body('app')]]);
  const b = await fingerprint([['http://localhost:5173/src/App.jsx?t=1796894700000', body('app')]]);
  const c = await fingerprint([['http://localhost:5173/src/Other.jsx', body('app')]]);
  const d = await fingerprint([['http://cdn.example.com/src/App.jsx', body('app')]]);
  assert.equal(a.hash, b.hash);
  assert.notEqual(a.hash, c.hash);
  assert.notEqual(a.hash, d.hash);
});

test('the same resource requested twice counts once', async () => {
  const a = await fingerprint([['http://localhost:5173/a.js', body('a')], ['http://localhost:5173/a.js', body('a')]]);
  const b = await fingerprint([['http://localhost:5173/a.js', body('a')]]);
  assert.equal(a.hash, b.hash);
  assert.equal(a.resources, 1);
});

test('a body that cannot be read makes the hash unknown, never "identical"', async () => {
  const r = await fingerprint([['http://localhost:5173/a.js', body('a')], ['http://localhost:5173/b.js', () => Promise.reject(new Error('gone'))]]);
  assert.equal(r.hash, null);
  assert.equal(r.unread, 1);
});

test('a body that never arrives times out and makes the hash unknown', async () => {
  const r = await fingerprint([['http://localhost:5173/a.js', () => new Promise(() => {})]], { timeoutMs: 20 });
  assert.equal(r.hash, null);
  assert.equal(r.unread, 1);
});

test('a read that throws synchronously is an unread body, not a crash', async () => {
  const r = await fingerprint([['http://localhost:5173/a.js', () => { throw new Error('closed'); }]]);
  assert.equal(r.hash, null);
  assert.equal(r.unread, 1);
});

test('no code resources: the hash is unknown', async () => {
  assert.deepEqual(await fingerprint([]), { hash: null, resources: 0, unread: 0, v: FINGERPRINT_VERSION, code: null, rest: null, payloads: 0 });
});

test('only successful documents, scripts and stylesheets are code', () => {
  assert.equal(isCodeResponse('script', 200), true);
  assert.equal(isCodeResponse('document', 200), true);
  assert.equal(isCodeResponse('stylesheet', 200), true);
  assert.equal(isCodeResponse('fetch', 200), false);
  assert.equal(isCodeResponse('image', 200), false);
  assert.equal(isCodeResponse('script', 304), false);
  assert.equal(isCodeResponse('script', 204), false);
  assert.equal(isCodeResponse('script', 404), false);
});

// ---------- the hash must cover everything the run was served, or be unknown ----------
test('a code request still unanswered at finish makes the hash unknown', async () => {
  const t = servedTracker();
  t.add('http://localhost:5173/a.js', body('a'));
  const lazyChunk = {};
  t.requested(lazyChunk); // requested, no response yet
  const r = await t.finish();
  assert.equal(r.hash, null);
  assert.equal(r.unread, 1);
});

test('a request that was answered or failed is no longer outstanding', async () => {
  const t = servedTracker();
  const ok = {}, failed = {};
  t.requested(ok); t.requested(failed);
  t.settled(ok); t.add('http://localhost:5173/a.js', body('a'));
  t.settled(failed);
  t.settled({}); // a request that was never tracked (not code): ignored
  const r = await t.finish();
  assert.match(r.hash, /^[0-9a-f]{16}$/);
  assert.equal(r.unread, 0);
});

test('a body added while finish() is waiting is part of the hash', async () => {
  const t = servedTracker();
  let release;
  t.add('http://localhost:5173/a.js', () => new Promise((resolve) => { release = () => resolve(Buffer.from('a')); }));
  await new Promise((r) => setImmediate(r)); // let the first read start
  const done = t.finish();
  t.add('http://localhost:5173/b.js', body('b')); // arrives during the wait
  release();
  const r = await done;
  assert.equal(r.resources, 2);
  const both = await fingerprint([['http://localhost:5173/a.js', body('a')], ['http://localhost:5173/b.js', body('b')]]);
  assert.equal(r.hash, both.hash);
});

test('a body added after finish() resolved is ignored without throwing', async () => {
  const t = servedTracker();
  t.add('http://localhost:5173/a.js', body('a'));
  const r = await t.finish();
  assert.doesNotThrow(() => t.add('http://localhost:5173/late.js', body('late')));
  assert.equal(r.resources, 1);
});

test('a body that is neither bytes nor text is unread, not a crash', async () => {
  const r = await fingerprint([['http://localhost:5173/a.js', () => undefined]]);
  assert.equal(r.hash, null);
  assert.equal(r.unread, 1);
});

test('hot-update stamps inside module bodies are not code: edited and restored source has the same fingerprint', async () => {
  // Measured: after an edit was reverted, the importers still carried "?t=<time>" and the check said "different".
  const plain = await fingerprint([['http://localhost:5173/src/main.jsx', body('import App from "/src/App.jsx";\nimport x from "/src/x.js?v=abc";')]]);
  const stamped = await fingerprint([['http://localhost:5173/src/main.jsx', body('import App from "/src/App.jsx?t=1796903297889";\nimport x from "/src/x.js?v=abc&t=1796903297889";')]]);
  assert.equal(plain.hash, stamped.hash);
  const changed = await fingerprint([['http://localhost:5173/src/main.jsx', body('import App from "/src/App2.jsx?t=1796903297889";\nimport x from "/src/x.js?v=abc";')]]);
  assert.notEqual(plain.hash, changed.hash);
  const short = await fingerprint([['http://localhost:5173/a.js', body('fetch("/api?t=5")')]]); // not a timestamp: kept
  assert.notEqual(short.hash, (await fingerprint([['http://localhost:5173/a.js', body('fetch("/api")')]])).hash);
});

// ---------- stamps that are not code (each observed on a real dev server unless noted) ----------
test('timestamp cache-busters of any short name are removed, whatever separates them', () => {
  // Next.js 16.5 (webpack) dev: "?v=<Date.now()>" on CSS, fonts and entry scripts, also inside the flight data.
  const html = (v) => `<link rel="stylesheet" href="/_next/static/css/app/layout.css?v=${v}" data-precedence="next"/>`
    + `<script src="/_next/static/chunks/main-app.js?v=${v}" async=""></script>`
    + `<script>self.__next_f.push([1,":HL[\\"/_next/static/media/a-s.p.woff2?v=${v}\\",\\"font\\"]"])</script>`;
  assert.equal(stampless(html('1796932318596'), 'document'), stampless(html('1796932324854'), 'document'));
  assert.equal(stampless('a.js?v=1796932318596', 'script'), 'a.js');
  assert.equal(stampless('a.js?ts=1796932318&x=1', 'script'), 'a.js?x=1'); // seconds, first of two
  assert.equal(stampless('a.js?x=1&_=1796932318596', 'script'), 'a.js?x=1');
  assert.equal(stampless('a.js?x=1&amp;t=1796932318596&amp;y=2', 'document'), 'a.js?x=1&amp;y=2'); // in an HTML attribute
  assert.equal(stampless('a.js?x=1\\u0026v=1796932318596', 'document'), 'a.js?x=1'); // in JSON inside HTML
  assert.equal(stampless('a.js?t=1796932318596&v=1796932318597', 'script'), 'a.js'); // two stamps in a row
});

test('what only looks like a stamp is code and stays', () => {
  for (const kept of [
    'a.js?v=abc123',                 // a content hash
    'a.js?v=1796932318596abc',       // digits that are part of a longer value
    'fetch("/api?id=42")',           // a short number
    'fetch("/api?page=179693231859612345")', // too long for a time
    'fetch("/api?since=0946684800")', // a 10-digit number outside 2014–2039
    'const t=1796932318596',         // not a query parameter
  ]) assert.equal(stampless(kept, 'script'), kept, kept);
  // Two different sources never hash alike because of the rules: one changed character is enough.
  assert.notEqual(stampless('x?v=1796932318596;let a=1', 'script'), stampless('x?v=1796932318596;let a=2', 'script'));
});

test('webpack: the build hash in the runtime and inline source maps are not code', () => {
  // Next.js 16.5 webpack dev, chunks/webpack.js: the hash changed between two loads of the same source
  // (a route compiled in between), and is repeated inside the base64 source map.
  const runtime = (h, map) => `/******/ \t(() => {\n/******/ \t\t__webpack_require__.h = () => ("${h}")\n/******/ \t})();\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${map}\n`;
  assert.equal(stampless(runtime('794e46916be8b164', 'eyJ2ZXJzaW9uIjozfQ=='), 'script'), stampless(runtime('76f6174d6cb11104', 'eyJ2ZXJzaW9uIjo0fQ=='), 'script'));
  assert.equal(stampless('__webpack_require__.h = function() { return "794e46916be8b164"; }', 'script'), stampless('__webpack_require__.h = function() { return "76f6174d6cb11104"; }', 'script'));
  // The code next to them still counts.
  assert.notEqual(stampless(runtime('794e46916be8b164', 'AAAA') + 'a()', 'script'), stampless(runtime('794e46916be8b164', 'AAAA') + 'b()', 'script'));
  // An eval()ed module (devtool eval-source-map): the map goes, the code and its sourceURL stay.
  const mod = (code, map) => `eval(__webpack_require__.ts("${code}\\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${map}\\n//# sourceURL=webpack-internal:///./src/App.tsx\\n"));`;
  assert.equal(stampless(mod('let a = 1', 'QUJD'), 'script'), stampless(mod('let a = 1', 'REVG'), 'script'));
  assert.notEqual(stampless(mod('let a = 1', 'QUJD'), 'script'), stampless(mod('let a = 2', 'QUJD'), 'script'));
  assert.match(stampless(mod('let a = 1', 'QUJD'), 'script'), /sourceURL=webpack-internal:\/\/\/\.\/src\/App\.tsx/);
});

test('Next.js request ids and hot-update counters in documents and payloads are not code', () => {
  const doc = (id, n) => `<main>hi</main><script id="_R_">self.__next_r="${id}";var __nextHmrInitialVersion="${n}";</script>`;
  assert.equal(stampless(doc('Ew-Sovowy2GNaIFRSnIIS', 0), 'document'), stampless(doc('DkEP-IR4-Ey0SXVgXvFUa', 2), 'document'));
  assert.notEqual(stampless(doc('Ew-Sovowy2GNaIFRSnIIS', 0), 'document'), stampless(doc('Ew-Sovowy2GNaIFRSnIIS', 0).replace('hi', 'ho'), 'document'));
  // RSC payload of a client navigation: the boundaries are keyed with the request id.
  const rsc = (id) => `56:["$","$L5c","${id}v",{"children":"$L5d"},"$57","$59",1]\n60:["$","$L66","${id}m",{"children":[["$","h1",null,{"children":"Other"}]]}]`;
  assert.equal(stampless(rsc('a6aecda5'), 'payload'), stampless(rsc('f4b8ca1a'), 'payload'));
  assert.notEqual(stampless(rsc('a6aecda5'), 'payload'), stampless(rsc('a6aecda5').replace('Other', 'Changed'), 'payload'));
  // In a script the same text is code.
  assert.notEqual(stampless(doc('Ew-Sovowy2GNaIFRSnIIS', 0), 'script'), stampless(doc('DkEP-IR4-Ey0SXVgXvFUa', 0), 'script'));
});

test('CSP nonces and CSRF tokens in documents are per-request (rules not verified on a real app)', () => {
  const doc = (x) => `<meta name="csrf-token" content="${x}"><script nonce="${x}" src="/a.js"></script><input type="hidden" name="authenticity_token" value="${x}">`;
  assert.equal(stampless(doc('MTIzNDU2Nzg5MA=='), 'document'), stampless(doc('QUJDREVGR0hJSg=='), 'document'));
});

// ---------- code and the rest ----------
const fake = (type, url, text, { status = 200, headers = {}, reqHeaders = {} } = {}) => {
  const req = { resourceType: () => type, url: () => url, headers: () => reqHeaders };
  return { req, res: { request: () => req, status: () => status, url: () => url, headers: () => headers, body: async () => { if (text === null) throw new Error('no body'); return Buffer.from(text); } } };
};
async function load(entries, opts) {
  const page = new EventEmitter();
  const t = trackPage(page, { refetch: async () => { throw new Error('offline'); }, ...opts });
  for (const e of entries) { page.emit('request', e.req); if (e.pending) continue; page.emit('response', e.res); }
  return t.finish();
}
const APP = 'http://localhost:3000';
const page1 = ({ html = '<div id="root"></div>', app = 'render(<App/>)', css = 'a{}' , extra = [] } = {}) => [
  fake('document', `${APP}/`, html), fake('script', `${APP}/src/main.jsx`, app), fake('stylesheet', `${APP}/src/app.css`, css), ...extra,
];

test('the same page twice is identical; an edited script is different', async () => {
  const a = await load(page1()), b = await load(page1()), c = await load(page1({ app: 'render(<App2/>)' }));
  assert.equal(a.v, 2);
  assert.match(a.code, /^[0-9a-f]{16}$/);
  assert.match(a.rest, /^[0-9a-f]{16}$/);
  assert.equal(compareServed(a, b), 'identical');
  assert.equal(compareServed(a, c), 'different');
  assert.equal(compareServed(a, await load(page1({ css: 'a{color:red}' }))), 'different');
});

test('a document that differs never says "different", and never "identical": server output proves neither', async () => {
  const a = await load(page1({ html: '<p>rendered at 10:00:01</p>' })), b = await load(page1({ html: '<p>rendered at 10:00:07</p>' }));
  const r = servedCheck(a, b);
  assert.equal(r.check, 'skipped');
  assert.equal(r.reason, 'server-output');
  assert.match(r.message, /client-side edit did NOT reach the browser/);
  assert.equal(a.code, b.code);
});

test('a Server Component edit that reaches the browser only as an RSC payload is not "identical" (no false SAME CODE)', async () => {
  const rsc = (text) => fake('fetch', `${APP}/other?_rsc=bDxByZpqNar9PdVL`, `1:["$","h1",null,{"children":"${text}"}]`, { headers: { 'content-type': 'text/x-component' }, reqHeaders: { rsc: '1' } });
  const before = await load(page1({ extra: [rsc('Other v1')] }));
  const same = await load(page1({ extra: [rsc('Other v1')] }));
  const edited = await load(page1({ extra: [rsc('Other v2')] }));
  assert.equal(before.payloads, 1);
  assert.equal(compareServed(before, same), 'identical'); // deterministic payloads are part of the proof
  assert.match(servedCheck(before, same).message, /1 server-rendered payload/);
  assert.equal(compareServed(before, edited), 'skipped');
  assert.equal(servedCheck(before, edited).reason, 'server-output');
});

test('loader data (React Router / Remix .data, ?_data=, Next pages data) is server output too; plain API calls are not hashed', async () => {
  const data = (url, text) => fake('fetch', url, text, { headers: { 'content-type': 'text/x-script' } });
  for (const url of [`${APP}/projects.data`, `${APP}/projects?_data=routes%2Fprojects`, `${APP}/_next/data/dev/projects.json`]) {
    const a = await load(page1({ extra: [data(url, '[{"rows":10}]')] })), b = await load(page1({ extra: [data(url, '[{"rows":5}]')] }));
    assert.equal(compareServed(a, b), 'skipped', url);
    assert.equal(a.payloads, 1, url);
  }
  const api = (text) => fake('fetch', `${APP}/api/todos`, text, { headers: { 'content-type': 'application/json' } });
  const a = await load(page1({ extra: [api('[1]')] })), b = await load(page1({ extra: [api('[2]')] }));
  assert.equal(a.payloads, 0);
  assert.equal(compareServed(a, b), 'identical');
});

test('a payload that could not be read, or is still streaming at the end, keeps the answer from being "identical"', async () => {
  const unread = fake('fetch', `${APP}/other?_rsc=x`, null, { headers: { 'content-type': 'text/x-component' } });
  const a = await load(page1({ extra: [unread] })), b = await load(page1({ extra: [unread] }));
  assert.equal(a.rest, null);
  assert.equal(a.hash, null); // version-1 readers skip too
  assert.match(a.code, /^[0-9a-f]{16}$/);
  assert.equal(compareServed(a, b), 'skipped');
  const open = { ...fake('fetch', `${APP}/other?_rsc=x`, 'x', { reqHeaders: { rsc: '1' } }), pending: true };
  const c = await load(page1({ extra: [open] })), d = await load(page1({ extra: [open] }));
  assert.equal(c.rest, null);
  assert.equal(compareServed(c, d), 'skipped');
  // …while an edited script is still seen.
  assert.equal(compareServed(a, await load(page1({ app: 'changed', extra: [unread] }))), 'different');
});

test('scripts of another site cannot say "different" (a tag manager that changes by itself)', async () => {
  const gtm = (text) => fake('script', 'https://www.googletagmanager.com/gtm.js?id=GTM-1', text);
  const a = await load(page1({ extra: [gtm('v1')] })), b = await load(page1({ extra: [gtm('v2')] }));
  assert.equal(a.code, b.code);
  assert.equal(compareServed(a, b), 'skipped');
  // The app's own asset server on another port is the app.
  const asset = (text) => fake('script', 'http://127.0.0.1:3001/remoteEntry.js', text);
  assert.equal(compareServed(await load(page1({ extra: [asset('v1')] })), await load(page1({ extra: [asset('v2')] }))), 'different');
  assert.equal(sameSite('http://localhost:3000/', 'http://127.0.0.1:5173/x.js'), true);
  assert.equal(sameSite('https://app.example.com/', 'https://cdn.example.com/x.js'), false);
});

test('a hot update without modules is not code; one with modules is', async () => {
  // Next.js webpack dev sends this when it compiles a route for the first time while the page is open.
  const hot = (hash, modules) => fake('script', `${APP}/_next/static/webpack/webpack.${hash}.hot-update.js`,
    `"use strict";\nself["webpackHotUpdate_N_E"]("webpack",${modules},\n/******/ function(__webpack_require__) { // webpackRuntimeModules\n/******/ (() => {\n/******/ \t__webpack_require__.h = () => ("${hash}")\n/******/ })();\n/******/ }\n)`);
  const plain = await load(page1());
  const withEmpty = await load(page1({ extra: [hot('794e46916be8b164', '{}')] }));
  assert.equal(compareServed(plain, withEmpty), 'identical');
  assert.equal(withEmpty.resources, plain.resources);
  const withCode = await load(page1({ extra: [hot('794e46916be8b164', '{"./src/App.tsx":(m)=>{eval("new code")}}')] }));
  assert.equal(compareServed(plain, withCode), 'different');
});

test('a script answered 304, or with a body the browser no longer has, is read again from the server', async () => {
  // Next.js + Turbopack: a chunk requested twice came back as 200 with 0 bytes plus 304 in one load, 200 with its body in the next.
  const chunk = `${APP}/_next/static/chunks/a.js`;
  const full = await load([...page1(), fake('script', chunk, 'chunk code')]);
  const refetch = async (url) => { assert.equal(url, chunk); return Buffer.from('chunk code'); };
  const evicted = await load([...page1(), fake('script', chunk, ''), fake('script', chunk, null, { status: 304 })], { refetch });
  assert.equal(compareServed(full, evicted), 'identical');
  // Not readable again either: unknown, never "identical" and never "different".
  const lost = await load([...page1(), fake('script', chunk, ''), fake('script', chunk, null, { status: 304 })]);
  assert.equal(lost.code, null);
  assert.equal(compareServed(full, lost), 'skipped');
  assert.equal(servedCheck(full, lost).reason, 'no-fingerprint');
});

test('the tracker remembers the script URLs it saw (for symbolicate registerScripts)', async () => {
  const page = new EventEmitter();
  const t = trackPage(page);
  for (const e of page1()) { page.emit('request', e.req); page.emit('response', e.res); }
  await t.finish();
  assert.deepEqual(t.scripts(), [`${APP}/src/main.jsx`]);
});

test('payloadKind: only fetch/XHR that the app server renders', () => {
  assert.equal(payloadKind({ resourceType: 'fetch', url: `${APP}/x?_rsc=1` }), 'rsc');
  assert.equal(payloadKind({ resourceType: 'fetch', url: `${APP}/x`, requestHeaders: { rsc: '1' } }), 'rsc');
  assert.equal(payloadKind({ resourceType: 'fetch', url: `${APP}/x`, contentType: 'text/x-component; charset=utf-8' }), 'rsc');
  assert.equal(payloadKind({ resourceType: 'xhr', url: `${APP}/x.data?_routes=root` }), 'loader');
  assert.equal(payloadKind({ resourceType: 'fetch', url: `${APP}/api/x`, contentType: 'application/json' }), null);
  assert.equal(payloadKind({ resourceType: 'script', url: `${APP}/x?_rsc=1` }), null);
  assert.equal(payloadKind(), null);
});

// ---------- reports of different versions ----------
test('version-1 reports are compared as before; a version-1 and a version-2 report cannot be compared', () => {
  assert.equal(compareServed({ hash: 'aaaa', resources: 3, unread: 0 }, { hash: 'aaaa', resources: 3, unread: 0 }), 'identical');
  assert.equal(compareServed({ hash: 'aaaa' }, { hash: 'bbbb' }), 'different');
  assert.equal(compareServed({ hash: null, unread: 1 }, { hash: 'bbbb' }), 'skipped');
  assert.equal(compareServed(null, { hash: 'bbbb' }), 'skipped');
  assert.equal(compareServed(undefined, undefined), 'skipped');
  const v2 = { hash: 'aaaa', v: 2, code: 'cccc', rest: 'dddd', payloads: 0 };
  const mixed = servedCheck({ hash: 'aaaa' }, v2);
  assert.equal(mixed.check, 'skipped'); // equal by accident must not refuse, different by construction must not reassure
  assert.equal(mixed.reason, 'version');
  assert.equal(compareServed(v2, { ...v2 }), 'identical');
  assert.equal(compareServed(v2, { ...v2, code: null, hash: null }), 'skipped');
});

test('the untyped add() of version 1 still works: every body counts as code', async () => {
  const a = await fingerprint([['http://localhost:5173/', body('<html>')], ['http://localhost:5173/src/App.jsx', body('app')]]);
  const b = await fingerprint([['http://localhost:5173/', body('<html>')], ['http://localhost:5173/src/App.jsx', body('app')]]);
  const c = await fingerprint([['http://localhost:5173/', body('<html lang="en">')], ['http://localhost:5173/src/App.jsx', body('app')]]);
  assert.equal(compareServed(a, b), 'identical');
  assert.equal(compareServed(a, c), 'different');
});
