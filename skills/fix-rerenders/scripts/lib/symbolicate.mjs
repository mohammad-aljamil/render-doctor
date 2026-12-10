// Map generated (dev-server) file:line back to original source using the
// source maps the dev server already serves (Vite inline maps, webpack/Next
// external .map files, webpack eval()ed modules). Also fixes bundler-renamed
// names (Row2 -> Row).
import { SourceMapConsumer } from 'source-map-js';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { cleanSourcePath, inLibrary, shortenLibPath } from './paths.mjs';

export { shortenLibPath };

// Absolute paths inside the working directory (the project) become project-relative.
const projectPath = (f) => {
  const cwd = process.cwd();
  let roots = [cwd];
  try { const real = realpathSync(cwd); if (real !== cwd) roots.push(real); } catch { /* keep */ }
  const root = isAbsolute(f) ? roots.find((r) => f.startsWith(r + sep)) : null;
  return shortenLibPath(root ? relative(root, f).split(sep).join('/') : f);
};

const consumers = new Map(); // generated path -> consumer
const mapBase = new WeakMap(); // consumer -> URL path (or file) its relative sources start from

// The source map a script names, or null. A bundle can hold more than one such comment: a
// library that was bundled with its own ("//# sourceMappingURL=lib.js.map" in the middle of a
// webpack chunk), or the maps of eval()ed modules inside string literals. Browsers use the last
// one; taking the first mapped every position through an unrelated file's map and still
// reported it as mapped. The last one counts when it ends the file, give or take a footer (a
// dev server may append a few lines after it): with more code than that behind it, it is a
// leftover in the middle of a bundle that has no map of its own, and no map is better than a
// wrong one.
const FOOTER_MAX = 2000; // characters of code after the comment
export function sourceMapUrlOf(code) {
  const text = String(code || '');
  const re = /sourceMappingURL=([^\s'"]+)[ \t\r]*(?=\n|$)/y;
  let end = text.length;
  for (let tries = 0; tries < 50; tries++) {
    const i = text.lastIndexOf('sourceMappingURL=', end);
    if (i < 0) return null;
    end = i - 1;
    if (!/\/\/[#@][ \t]$/.test(text.slice(Math.max(0, i - 4), i))) continue;
    re.lastIndex = i;
    const m = re.exec(text);
    if (!m) continue;
    const after = text.slice(i + m[0].length, i + m[0].length + 50 * FOOTER_MAX);
    const code = after.split('\n').filter((line) => line.trim() && !/^\s*\/\//.test(line)).join('\n');
    return code.length <= FOOTER_MAX ? m[1] : null;
  }
  return null;
}
// The JSON of a "data:" source map: base64, or percent-encoded text.
function inlineMap(url) {
  const comma = url.indexOf(',');
  const data = url.slice(comma + 1);
  if (/;base64$/i.test(url.slice(0, comma))) return Buffer.from(data, 'base64').toString('utf8');
  try { return decodeURIComponent(data); } catch { return data; }
}
function consumerOf(raw, base) {
  const consumer = new SourceMapConsumer(JSON.parse(raw));
  mapBase.set(consumer, base);
  return consumer;
}

// A location on this disk instead of the dev server: a Server Component's element is created in
// a server chunk (Next.js: .next/dev/server/chunks/ssr/…, the path percent-encoded in the frame),
// with its source map in the file next to it.
function localConsumer(path) {
  let file;
  try { file = decodeURIComponent(path); } catch { return null; }
  if (!isAbsolute(file) || !existsSync(file)) return null;
  try {
    const url = sourceMapUrlOf(readFileSync(file, 'utf8'));
    if (url && url.startsWith('data:')) return consumerOf(inlineMap(url), file);
    const map = url ? resolve(dirname(file), decodeURIComponent(url)) : file + '.map';
    const found = existsSync(map) ? map : existsSync(file + '.map') ? file + '.map' : null;
    return found ? consumerOf(readFileSync(found, 'utf8'), found) : null;
  } catch { return null; }
}

// ---------- webpack eval()ed modules ----------
// With devtool "eval-source-map" (Next.js with webpack, many custom configs) a module is a
// string passed to eval(), and a stack frame names the module, not a file the server serves:
//   at Counter (webpack-internal:///(app-pages-browser)/./src/components/Counter.tsx:26:88)
// The position is a line of the transformed module. Its source map is inside the chunk that
// carries the module, right before the module's sourceURL:
//   …\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,<map>\n//# sourceURL=webpack-internal:///<id>\n
// The frame does not say which chunk that is, so the chunks are searched: the scripts the page
// loaded (registerScripts) and, for modules of the server layers (Server Components), the
// build folder on this disk (.next/dev/server, .next/server).
const EVAL_MODULE = /sourceMappingURL=data:application\/json;(?:charset=[\w-]+;)?base64,([A-Za-z0-9+/=]+)\\n\/\/# sourceURL=webpack-internal:\/\/\/([^\\"]+)/g;
const evalMaps = new Map(); // module id -> base64 source map
const pageScripts = new Set(); // URLs still to search
const projectDirs = new Set(); // folders that may hold a .next build, besides the working directory
const searched = new Set();
const MAX_LOCAL_FILES = 600, MAX_LOCAL_BYTES = 768 * 1024 * 1024;
let localBudget = { files: 0, bytes: 0 }, localFiles = null;

// Script URLs the measured page loaded (any run). Needed to map webpack-internal:// frames.
export function registerScripts(urls) {
  for (const u of urls || []) if (u && !searched.has(String(u))) pageScripts.add(String(u));
}
// The app folder, when it is not the working directory (a monorepo root).
export function registerProjectDir(dir) {
  if (dir) { projectDirs.add(resolve(String(dir))); localFiles = null; }
}

function indexEvalModules(text) {
  if (!text.includes('webpack-internal:///')) return;
  EVAL_MODULE.lastIndex = 0;
  for (let m; (m = EVAL_MODULE.exec(text));) if (!evalMaps.has(m[2])) evalMaps.set(m[2], m[1]);
}
// Build output that webpack wrote to this disk, client chunks first.
function listLocalChunks() {
  const out = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'cache') continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) { if (depth < 8) walk(full, depth + 1); } else if (e.name.endsWith('.js')) out.push(full);
    }
  };
  for (const root of new Set([process.cwd(), ...projectDirs])) {
    for (const dist of ['.next/dev', '.next']) for (const sub of ['static/chunks', 'server']) walk(join(root, dist, sub), 0);
  }
  return out;
}
// `speculative`: the caller only guesses that this is an eval()ed module. Then the search stops
// once three chunks were read without a single such module (not a webpack eval build), so an
// app served by another bundler does not get all of its scripts downloaded for nothing.
let evalChunksRead = 0;
async function findEvalMap(origin, id, speculative = false) {
  if (evalMaps.has(id)) return evalMaps.get(id);
  const pointless = () => speculative && !evalMaps.size && evalChunksRead >= 3;
  for (const url of [...pageScripts]) {
    if (pointless()) return null;
    pageScripts.delete(url); searched.add(url);
    try {
      if (new URL(url).origin !== origin) continue; // the app's own chunks only
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (res.ok) { evalChunksRead++; indexEvalModules(await res.text()); }
    } catch { /* a chunk that cannot be read is skipped */ }
    if (evalMaps.has(id)) return evalMaps.get(id);
  }
  localFiles ||= listLocalChunks();
  for (const file of localFiles) {
    if (searched.has(file)) continue;
    if (pointless()) return null;
    if (localBudget.files >= MAX_LOCAL_FILES || localBudget.bytes >= MAX_LOCAL_BYTES) break; // a huge build: stop reading, keep what is known
    searched.add(file);
    try {
      const size = statSync(file).size;
      if (size > 64 * 1024 * 1024) continue;
      localBudget.files++; localBudget.bytes += size; evalChunksRead++;
      indexEvalModules(readFileSync(file, 'utf8'));
    } catch { /* unreadable: skipped */ }
    if (evalMaps.has(id)) return evalMaps.get(id);
  }
  return null;
}
// The module ids a frame's file may stand for, or null when it is a file the server serves.
// Whoever parsed the stack kept the module URL ("webpack-internal:///(app-pages-browser)/./src/App.tsx")
// or only its path, where "./" is gone ("/(app-pages-browser)/src/App.tsx": hook call sites).
function evalIds(file) {
  if (file.startsWith('webpack-internal:///')) {
    const id = file.slice('webpack-internal:///'.length);
    return /\?\d+$/.test(id) ? [id, id.replace(/\?\d+$/, '')] : [id]; // React numbers server frames: "page.tsx?4"
  }
  const layered = file.match(/^\/(\([\w-]+\))\/(.+)$/);
  return layered ? [`${layered[1]}/./${layered[2]}`, `${layered[1]}/${layered[2]}`] : null;
}
async function evalConsumer(origin, ids, speculative = false) {
  for (const id of ids) {
    const raw = await findEvalMap(origin, id, speculative);
    if (!raw) continue;
    try { return consumerOf(Buffer.from(raw, 'base64').toString('utf8'), ''); } catch { return null; }
  }
  return null;
}

// A frame's file as React and the bundlers write it -> what can be loaded.
//   about://React/Prerender/file:///abs/.next/dev/server/chunks/ssr/x.js?4   (a Server Component, Turbopack)
//   rsc://React/Server/webpack-internal:///(rsc)/./src/app/page.tsx?4        (a Server Component, webpack)
function frameFile(file) {
  let f = String(file);
  const wrapped = f.match(/^(?:about|rsc):\/\/React\/[^/]+\/(.+)$/);
  if (wrapped) f = wrapped[1].replace(/\?\d+$/, '');
  if (/^file:\/\//.test(f)) f = f.replace(/^file:\/\/(?:localhost)?/, '').replace(/\?\d+$/, '');
  return f;
}

async function servedConsumer(origin, path) {
  try {
    const url = new URL(path, origin).href;
    // A stalled dev server must not hang the measurement.
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const code = await res.text();
    // The comment, or the header a server sends instead of it.
    const named = sourceMapUrlOf(code) || res.headers.get('sourcemap') || res.headers.get('x-sourcemap');
    if (named && named.startsWith('data:')) return consumerOf(inlineMap(named), new URL(url).pathname);
    if (!named) return null;
    const mapUrl = new URL(named, url);
    const mapRes = await fetch(mapUrl.href, { signal: AbortSignal.timeout(10000) });
    return mapRes.ok ? consumerOf(await mapRes.text(), mapUrl.pathname) : null;
  } catch {
    return null;
  }
}
async function loadConsumer(origin, path) {
  if (consumers.has(path)) return consumers.get(path);
  const ids = evalIds(path);
  let consumer = ids ? await evalConsumer(origin, ids) : localConsumer(path) || await servedConsumer(origin, path);
  // A webpack build without layers names its modules "./src/App.tsx": as a path that is
  // "/src/App.tsx", which the server does not serve.
  if (!consumer && !ids && path.startsWith('/') && !existsSync(safeDecode(path))) {
    const bare = path.replace(/[?#].*$/, '');
    consumer = await evalConsumer(origin, [`.${bare}`, bare.slice(1)], true);
  }
  consumers.set(path, consumer);
  return consumer;
}
const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// An original file as its source map names it -> a path relative to the working directory
// (lib/paths.mjs cleanSourcePath has the forms). `c` is the consumer the name comes from.
function cleanSource(src, genPath, c) {
  if (!src) return genPath;
  let base = (c && mapBase.get(c)) || genPath || '';
  try { base = decodeURIComponent(base); } catch { /* keep as is */ }
  return cleanSourcePath(src, base);
}

export async function symbolicateSite(origin, site, name) {
  if (!site || !site.file) return { site, name };
  if (site.original) {
    // React 17/18 `_debugSource` is already an original position (usually an absolute path on
    // disk): mapping it again would land on an unrelated line. Loading the served file's map
    // still lets findDefinition search its sources. For the name check, read the file itself,
    // or else the map source with the same file name.
    const c = await loadConsumer(origin, site.file);
    let content = null;
    if (isAbsolute(site.file)) { try { content = readFileSync(site.file, 'utf8'); } catch { /* not on this disk */ } }
    if (!content && c) {
      const base = site.file.split('/').pop();
      const src = c.sources.find((x) => x.split('/').pop().replace(/\?.*$/, '') === base);
      content = src ? c.sourceContentFor(src, true) : null;
    }
    return { site: { file: projectPath(site.file), line: site.line, col: site.col, mapped: true, original: true }, name: originalName(name, content) };
  }
  const file = frameFile(site.file);
  const c = await loadConsumer(origin, file);
  const generated = { file: site.file, line: site.line, col: site.col };
  // Not mapped: the position stays one in the served code. A module name is still made readable
  // ("webpack-internal:///(app-pages-browser)/./src/App.tsx" -> "src/App.tsx").
  const unmappedFile = () => (/^webpack(?:-internal)?:\/\//.test(file) ? cleanSourcePath(file)
    : /^\/\([\w-]+\)\//.test(file) ? cleanSourcePath(`webpack-internal://${file}`)
      : shortenLibPath(file.replace(/^\/@fs/, '')));
  if (!c) return { site: { ...site, file: unmappedFile(), generated, mapped: false }, name };
  const pos = c.originalPositionFor({ line: site.line, column: Math.max(0, (site.col || 1) - 1) });
  if (!pos || !pos.source) return { site: { ...site, file: unmappedFile(), generated, mapped: false }, name };
  const mapped = cleanSource(pos.source, file, c);
  // `lib`: the element is created inside a library, not in app code (collector/values.js).
  return { site: { file: mapped, line: pos.line, col: (pos.column ?? 0) + 1, generated, mapped: true, ...(site.lib ? { lib: true } : {}) }, name: originalName(name, c.sourceContentFor(pos.source, true)) };
}

// Bundlers rename an inner function that shadows its binding (`const Row = memo(function Row…)`
// becomes Row2). Use the base name when only it appears in the original source.
function originalName(name, content) {
  const m = name && content && name.match(/^([\w$]+?)(\d+)$/);
  if (!m) return name;
  return !new RegExp(`\\b${escapeRe(name)}\\b`).test(content) && new RegExp(`\\b${escapeRe(m[1])}\\b`).test(content) ? m[1] : name;
}
// Component names come from the page (displayName can be any string).
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Also try to find where the component itself is DEFINED in the original
// sources we already loaded (best effort; the agent can grep otherwise).
//
// measure.mjs asks once per component and once per owner. Scanning every line of every source
// of every loaded map for each of them was quadratic: a library component is never found in app
// code, so each such question read all of node_modules' sourcesContent to the end (measured:
// 400 questions over 1,500 sources of 400 lines took 34.9 s; with the index 0.5 s). Every source
// is now read once, into an index of all the names it declares.
const DECLARATION = /\bfunction\s+([\w$]+)|\b(?:const|let|var)\s+([\w$]+)\s*=|\bclass\s+([\w$]+)/g;
const definitions = new Map(); // name -> { app: { file, line } | null, lib: { file, line } | null }
const indexedConsumers = new Set();
const indexedSources = new Set();
function indexDefinitions(gen, c) {
  for (const src of c.sources) {
    const content = c.sourceContentFor(src, true);
    if (!content) continue;
    const file = cleanSource(src, gen, c);
    // The same file is a source of many maps (every chunk that has a part of it).
    const once = `${file}\n${content.length}`;
    if (indexedSources.has(once)) continue;
    indexedSources.add(once);
    const where = inLibrary(file) ? 'lib' : 'app';
    let line = 1, cursor = 0;
    DECLARATION.lastIndex = 0;
    for (let m; (m = DECLARATION.exec(content));) {
      const name = m[1] || m[2] || m[3];
      let d = definitions.get(name);
      if (d && d[where]) continue; // the first declaration wins, as it did when sources were scanned in order
      for (let nl = content.indexOf('\n', cursor); nl !== -1 && nl < m.index; nl = content.indexOf('\n', cursor)) { line++; cursor = nl + 1; }
      if (!d) definitions.set(name, (d = { app: null, lib: null }));
      d[where] = { file, line };
    }
  }
}
export function findDefinition(name) {
  if (!name || !/^[\w$]+$/.test(name)) return null; // only plain identifiers can be declared
  for (const [gen, c] of consumers.entries()) {
    if (!c || indexedConsumers.has(c)) continue; // maps loaded since the last question
    indexedConsumers.add(c);
    indexDefinitions(gen, c);
  }
  const d = definitions.get(name);
  // A declaration in app code is the one to edit; a library's is only better than nothing.
  return d ? d.app || d.lib : null;
}

// ---------- hook call sites ----------
// Maps a hook's call site to the original source and describes it: the code line, the variable
// it is assigned to, and the source text of each entry of its trailing dependency array.
export async function describeHookCall(origin, site) {
  const { site: mapped } = await symbolicateSite(origin, site, null);
  const c = await loadConsumer(origin, frameFile(site.file));
  if (!c || !mapped || !mapped.mapped) return { site: mapped };
  const pos = c.originalPositionFor({ line: site.line, column: Math.max(0, (site.col || 1) - 1) });
  const content = pos && pos.source ? c.sourceContentFor(pos.source, true) : null;
  if (!content) return { site: mapped };
  return { site: mapped, ...parseHookCall(content, pos.line, pos.column ?? 0) };
}

// Pure helper. `line` is 1-based, `column` 0-based, pointing at (or just before) the hook call.
export function parseHookCall(content, line, column) {
  const lines = content.split('\n');
  const text = lines[line - 1] ?? '';
  const code = text.trim().slice(0, 160);
  // The position is the start of the call ("|useState(0)", Vite and Turbopack) or its opening
  // parenthesis ("useState|(0)", webpack with SWC: measured on Next.js 16), so the callee's own
  // name may already be on the left.
  const m = text.slice(0, column).match(/(?:const|let|var)\s+(\[[^\]]*\]|\{[^}]*\}|[\w$]+)\s*=\s*(?:[\w$]+\.)*[\w$]*$/);
  const variable = m ? m[1].replace(/\s+/g, ' ') : null;
  const offset = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column;
  const open = content.indexOf('(', offset);
  if (open < 0 || open - offset > 80) return { code, variable, deps: null };
  // The empty part a trailing comma leaves (Prettier's default when a call breaks across lines)
  // is not an argument, even when a comment follows the comma.
  const args = splitGroup(content, open);
  const blank = (x) => !x.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim();
  if (args && args.length && blank(args[args.length - 1])) args.pop();
  // Leading comments are skipped; splitGroup stops at the array's own closing bracket, so a
  // trailing comment or `as const` after it does not matter.
  const last = args && args.length >= 2 ? args[args.length - 1].replace(/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*/, '') : '';
  if (!last.startsWith('[')) return { code, variable, deps: null };
  const deps = splitGroup(last, 0);
  return { code, variable, deps: deps ? deps.map((d) => d.trim()).filter(Boolean) : null };
}

// Splits the bracketed group that opens at src[start] into its top-level comma-separated parts.
// Skips nested brackets, strings, template literals and comments. Null if it never closes.
const CLOSE = { '(': ')', '[': ']', '{': '}' };
function splitGroup(src, start) {
  const stack = [CLOSE[src[start]]];
  const parts = [];
  let from = start + 1;
  for (let i = start + 1; i < src.length && i - start < 5000; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
    } else if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (ch === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2); if (i < 0) return null; i++;
    } else if (CLOSE[ch]) stack.push(CLOSE[ch]);
    else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (!stack.length) { parts.push(src.slice(from, i)); return parts.length === 1 && !parts[0].trim() ? [] : parts; }
    } else if (ch === ',' && stack.length === 1) { parts.push(src.slice(from, i)); from = i + 1; }
  }
  return null;
}
