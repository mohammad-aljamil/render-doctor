// Path helpers shared by symbolicate, measure and diagnose (zero third-party dependencies).
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

// True when a source path lives inside node_modules (including pnpm's virtual store).
export const inLibrary = (file) => /(^|\/|\.\.)node_modules\//.test(String(file || '')); // "..node_modules/": reports written before shortenLibPath handled pnpm sources

// Collapse verbose pnpm virtual store (`../../../../node_modules/.pnpm/pkg@ver.../node_modules/pkg/...`),
// Vite `/@fs/.../node_modules/...`, and relative/absolute `node_modules` prefixes down to
// `node_modules/<pkg>/...` (both standalone paths and embedded inside script locations).
export function shortenLibPath(p) {
  if (!p || typeof p !== 'string') return p;
  // A source map of a pre-bundled dependency names its sources from inside node_modules:
  // "../../.pnpm/pkg@ver/node_modules/pkg/…" (pnpm) or "../../pkg/…" has no node_modules segment
  // in front, and was turned into "..node_modules/…", which nothing recognized as library code.
  p = p.replace(/^(?:\.\.\/)+\.pnpm\/[^/\s\]]+\/node_modules\//, 'node_modules/');
  // A relative path with folders in front: "examples/demo-app-react18/node_modules/react/…" (a
  // dependency of another workspace folder, seen from the repository root) or
  // "../demo-app-react18/node_modules/…". The rules below only know prefixes that start with
  // "/", "../" or a URL, and cut such a path in the middle ("examplesnode_modules/react/…"),
  // which then counted as the app's own code. Only at the start of a path: a URL has a ":".
  p = p.replace(/(^|[\s(\[])(?:\.\.\/)*(?:[^\s\]/:]+\/)+node_modules\/(?:\.pnpm\/[^/\s\]]+\/node_modules\/)?/g, '$1node_modules/');
  // What may stand in front: "../", a URL or a Windows drive up to the folder (also when
  // node_modules is at the server's root: "http://localhost:5173/node_modules/…" became
  // "http:node_modules/…"), or an absolute path with at least one folder.
  const PREFIX = '(?:(?:\\.\\.\\/)+|(?:https?:\\/\\/[^/\\s\\]]+|(?<![\\w:])[a-zA-Z]:)\\/(?:[^\\s\\]]*?\\/)?|\\/(?:@fs\\/)?[^\\s\\]]*?\\/)';
  let s = p.replace(new RegExp(`${PREFIX}?node_modules\\/\\.pnpm\\/[^/\\s\\]]+\\/node_modules\\/`, 'g'), 'node_modules/');
  s = s.replace(new RegExp(`${PREFIX}node_modules\\/`, 'g'), 'node_modules/');
  return s;
}

// ---------- source map sources -> project-relative paths ----------
// How bundlers name an original file, and what each name is relative to:
//   webpack://<name>/./src/App.tsx, webpack-internal:///(layer)/./src/App.tsx   the webpack context (the app folder)
//   turbopack:///[project]/src/App.tsx, /__parcel_source_root/src/App.tsx       the project root
//   file:///abs/src/App.tsx, /abs/src/App.tsx, /@fs/abs/src/App.tsx             this disk
//   App.jsx, ./App.jsx, ../../src/App.tsx (no scheme)                           the folder of the map
// The last form is where app files used to come out as "../../src/App.tsx" (a Vite build serves
// /assets/index.js from dist/assets, two folders below the project) and were then reported as a
// shared workspace package named "src". Every form becomes a path relative to the working
// directory. A path is allowed to leave the project ("../ui/src/Button.tsx", a sibling
// workspace package) only when that file exists on this disk; otherwise the "../" are dropped.
//
// `base` is the URL path (or the absolute file path, for a chunk on this disk) of the source map
// or of the generated file. `exists` and `cwd` are parameters for the tests.
export function cleanSourcePath(src, base = '', { cwd = process.cwd(), exists = existsSync } = {}) {
  if (!src) return base;
  const roots = cwdRoots(cwd);
  let s = String(src).replace(/\\/g, '/');
  // What the path is relative to: 'map' (the folder of the source map), 'context' (the project
  // or app folder) or 'disk'.
  let kind = 'map';
  if (/^turbopack:\/\/\/?\[project\]\//.test(s)) { s = s.replace(/^turbopack:\/\/\/?\[project\]\//, ''); kind = 'context'; }
  else if (/^webpack(?:-internal)?:\/\//.test(s)) { s = s.replace(/^webpack(?:-internal)?:\/\/[^/]*\//, '').replace(/^\([\w-]+\)\//, ''); kind = 'context'; }
  else if (/^file:\/\//.test(s)) { s = s.replace(/^file:\/\/(?:localhost)?/, ''); kind = 'disk'; }
  else if (/^https?:\/\//.test(s)) { try { s = new URL(s).pathname; } catch { /* keep */ } }
  else if (/^[a-z][\w+.-]*:\/\//i.test(s)) return s; // another scheme (turbopack:///[turbopack]/…): not a file of the project
  s = s.replace(/\?.*$/, '');
  try { s = decodeURIComponent(s); } catch { /* keep as is */ }
  if (s.startsWith('/__parcel_source_root/')) { s = s.slice('/__parcel_source_root/'.length); kind = 'context'; }
  if (s.startsWith('/@fs/')) { s = s.slice('/@fs'.length); kind = 'disk'; } // Vite: a file outside the server root
  s = s.replace(/^\/([a-zA-Z]:\/)/, '$1'); // "/C:/proj/…"
  if (/^[a-zA-Z]:\//.test(s)) kind = 'disk';

  // A path on this disk: inside the working directory it becomes relative; next to it (a sibling
  // workspace package that exists) it is written with "../"; anything else stays absolute.
  const fromDisk = (abs) => {
    for (const root of roots) if (abs.startsWith(root + '/') || abs.startsWith(root + sep)) return shortenLibPath(relative(root, abs).split(sep).join('/'));
    if (isAbsolute(abs) && exists(abs)) {
      const rel = relative(roots[roots.length - 1], abs).split(sep).join('/');
      if (/^(?:\.\.\/){1,4}(?!\.\.\/)/.test(rel) && !inLibrary(rel)) return rel;
    }
    return shortenLibPath(abs);
  };
  // `rest` with one of the given numbers of "../" in front, when that file is really there.
  const settle = (ups, rest) => {
    for (const n of ups) if (n > 0 && exists(resolve(cwd, '../'.repeat(n) + rest))) return shortenLibPath('../'.repeat(n) + rest);
    return shortenLibPath(rest);
  };
  const split = (p) => {
    const out = []; let ups = 0;
    for (const seg of p.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') { if (out.length) out.pop(); else ups++; } else out.push(seg);
    }
    return { ups, rest: out.join('/') };
  };
  // The map of a chunk on this disk (a Next.js server chunk) names real folders.
  const localBase = Boolean(base && isAbsolute(base) && !String(base).startsWith('/@fs/') && exists(base));

  if (kind === 'disk') return fromDisk(s);
  if (s.startsWith('/')) {
    // An absolute path on this disk (webpack and Babel write those), or a path from the dev
    // server's root ("/src/App.tsx")? The second only when that file is in the project, or the
    // path starts like an app's source and is not a real absolute path.
    if (localBase || roots.some((root) => s.startsWith(root + '/'))) return fromDisk(s);
    if (exists(join(cwd, s)) || (/^\/(?:src|app|pages|components)\//.test(s) && !exists(s))) return shortenLibPath(s.replace(/^\/+/, ''));
    return fromDisk(s);
  }
  if (kind === 'context') {
    const { ups, rest } = split(s);
    if (ups) return settle([ups], rest);
    // Turbopack's project root is the workspace root: "apps/web/src/x.tsx" seen from apps/web.
    if (!exists(join(cwd, rest))) {
      const tail = cwd.split(/[\\/]/).filter(Boolean);
      for (let n = Math.min(tail.length, 4); n > 0; n--) {
        const prefix = tail.slice(-n).join('/') + '/';
        if (rest.startsWith(prefix) && exists(join(cwd, rest.slice(prefix.length)))) return shortenLibPath(rest.slice(prefix.length));
      }
    }
    return shortenLibPath(rest);
  }
  // Relative to the map. A chunk on this disk: a real folder. Otherwise URL space, where the
  // "../" that climb above the server root say how deep the build folder is in the project.
  const baseDir = String(base || '/').replace(/[?#].*$/, '').replace(/[^/]*$/, '');
  if (localBase) return fromDisk(resolve(baseDir, s));
  const { ups, rest } = split((baseDir.startsWith('/') ? baseDir : '/') + s);
  if (rest.startsWith('@fs/')) { const p = rest.slice('@fs/'.length); return fromDisk(/^[a-zA-Z]:\//.test(p) ? p : '/' + p); }
  if (!ups || exists(join(cwd, rest))) return shortenLibPath(rest);
  return settle(Array.from({ length: ups }, (_, i) => i + 1), rest);
}
// The working directory as the bundler may have written it (macOS: /tmp is /private/tmp).
function cwdRoots(cwd) {
  const out = [cwd];
  try { const real = realpathSync(cwd); if (real !== cwd) out.push(real); } catch { /* not on disk (tests) */ }
  return out;
}

// Folders that hold an app's own source, at the top of the app.
const APP_SOURCE = /^(?:src|app|pages)\//;

// Identify a shared monorepo workspace package path (not node_modules, not the target app).
// Returns a short package label like "packages/craftkit" or null when the file belongs to the app.
export function sharedPackageOf(file, appDir = null, hasAppFiles = false) {
  if (!file || typeof file !== 'string' || file === '?' || inLibrary(file)) return null;
  const f = file.replace(/\\/g, '/').replace(/^\.\//, '');
  // Relative path escaping the app workspace (e.g. ../../packages/craftkit/src/... or ../ui/...)
  if (f.startsWith('../')) {
    const clean = f.replace(/^(?:\.\.\/)+/, '');
    // "../../src/App.tsx" names no package: it is the app's own source seen from a build folder
    // (reports written before sources were resolved against their map).
    if (APP_SOURCE.test(clean)) return null;
    const m = clean.match(/^((?:packages|libs|shared)\/[^/]+|[^/]+)\//);
    return m ? m[1] : null;
  }
  const normApp = appDir ? appDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : null;
  if (normApp) {
    if (f === normApp || f.startsWith(normApp + '/') || APP_SOURCE.test(f)) return null;
    // A dev server names files from the app's own root: "components/Button.tsx" of a Next.js app
    // without src/ is the app, not a workspace package called "components".
    if (!isAbsolute(f) && existsSync(resolve(normApp, f))) return null;
    const m = f.match(/^((?:packages|libs|shared)\/[^/]+|[^/]+)\//);
    return m ? m[1] : null;
  }
  // Heuristic when appDir is unknown: a file under packages/<pkg>/ or libs/<pkg>/ (excluding
  // packages/apps/<app>/) alongside app files in src/ or apps/.
  if (hasAppFiles) {
    const m = f.match(/^((?:packages|libs)\/(?!apps\/)[^/]+)\//);
    if (m) return m[1];
  }
  return null;
}

// The app's folder, relative to where measure.mjs runs, when that is not the app itself (a
// monorepo root). Component locations are relative to the working directory, so an app under
// packages/apps/product shows up as "packages/apps/product/src/…". The root component (the one
// no component creates: <App /> in main.tsx) is in the app; without one, the folder most
// located components come from. Null when locations already start at src/.
export function inferAppDir(components) {
  const prefixOf = (c) => {
    const f = String(c.site?.file || '').replace(/\\/g, '/');
    if (!f || f.startsWith('/') || f.startsWith('../') || inLibrary(f) || c.site?.lib) return null;
    const m = f.match(/^(.+?)\/src\//);
    return m ? m[1] : null;
  };
  const votes = new Map();
  for (const c of components || []) {
    const p = prefixOf(c);
    if (!p) continue;
    const root = Array.isArray(c.ownerKeys) && c.ownerKeys.length === 0 && !c.owner;
    votes.set(p, (votes.get(p) || 0) + (root ? 1000 : 1));
  }
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}
