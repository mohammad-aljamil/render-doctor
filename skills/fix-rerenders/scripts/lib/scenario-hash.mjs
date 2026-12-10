// The identity of a scenario: its file plus every local file it imports, recursively.
// Before and after must run the same journey, and a journey often lives in a helper next to the
// scenario (a login routine, shared selectors, a fixture): hashing the entry file alone lets an
// edited helper pass as "the same scenario".
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

// Relative specifiers of static imports and re-exports, dynamic imports and require() with a
// literal, and files addressed with new URL('./x', import.meta.url). Packages are not followed:
// they change with the lockfile, not with the session.
const SPECIFIERS = [
  /(?:^|[^.\w$])(?:import|export)\s*(?:[\w$*{}\s,]*?\sfrom\s*)?(['"])(\.{1,2}\/[^'"\n]*)\1/g,
  /(?:^|[^.\w$])(?:import|require)\s*\(\s*(['"`])(\.{1,2}\/[^'"`\n$]*)\1/g,
  /new\s+URL\(\s*(['"`])(\.{1,2}\/[^'"`\n$]*)\1\s*,\s*import\.meta\.url/g,
];
const CODE = /\.[cm]?[jt]sx?$/i;
const EXTENSIONS = ['', '.mjs', '.js', '.cjs', '.ts', '.mts', '.json', '/index.mjs', '/index.js'];
const MAX_FILES = 200;

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

export function localImports(source) {
  // Comments can hold import lines that are not imports.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const found = new Set();
  for (const re of SPECIFIERS) for (const m of code.matchAll(re)) found.add(m[2]);
  return [...found];
}

// Every local file the scenario reaches, the entry first. `missing`: specifiers that resolve to
// no file (the import itself then fails, or it is built at run time).
export function scenarioFiles(entry) {
  const start = resolve(entry);
  const files = [start], missing = [];
  const seen = new Set(files);
  for (let k = 0; k < files.length && files.length < MAX_FILES; k++) {
    if (!CODE.test(files[k])) continue; // a fixture is hashed, not parsed
    let source;
    try { source = readFileSync(files[k], 'utf8'); } catch { continue; }
    for (const spec of localImports(source)) {
      const base = resolve(dirname(files[k]), spec);
      const hit = EXTENSIONS.map((ext) => base + ext).find(isFile);
      if (!hit) { missing.push(spec); continue; }
      if (!seen.has(hit) && !hit.split(sep).includes('node_modules')) { seen.add(hit); files.push(hit); }
    }
  }
  return { files, missing };
}

// { hash, files } — `files` are the imported files, relative to the scenario's folder.
// A scenario without local imports hashes to what it always did (the SHA-256 of the file), so a
// baseline measured by an older version still matches.
export function hashScenario(entry) {
  const { files } = scenarioFiles(entry);
  const dir = dirname(files[0]);
  const rel = (f) => relative(dir, f).split(sep).join('/');
  const hash = createHash('sha256').update(readFileSync(files[0]));
  const imports = files.slice(1).sort((a, b) => (rel(a) < rel(b) ? -1 : 1));
  for (const f of imports) {
    hash.update('\0' + rel(f) + '\0');
    if (existsSync(f)) hash.update(readFileSync(f));
  }
  return { hash: hash.digest('hex').slice(0, 16), files: imports.map(rel) };
}
