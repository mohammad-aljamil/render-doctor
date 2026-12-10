#!/usr/bin/env node
// Run the PROJECT's own ESLint on the given files and keep only React Hooks and React
// Compiler diagnostics (eslint-plugin-react-hooks, incl. its compiler rules such as
// set-state-in-effect and static-components). Advisory: these are leads for a scenario,
// never proof of a performance problem.
//   node static-check.mjs <file...> [--cwd <project>] [--json]
// Exit 0 with a `skipped` reason when the project has no ESLint/react-hooks setup.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, relative, dirname, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const json = argv.includes('--json');
const files = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--cwd');
if (!files.length) { console.error('Usage: node static-check.mjs <file...> [--cwd <project>] [--json]'); process.exit(2); }

// The project root is the nearest folder (from --cwd, else the first file) that has a
// package.json and node_modules/.bin/eslint. The search stays inside the project, so an eslint
// planted in a shared parent folder (e.g. /tmp/node_modules) is never executed. It stops at:
// the repository root (.git); CLAUDE_PROJECT_DIR (set for hooks) when the start is inside it;
// any folder the current user does not own (/tmp, /Users/Shared, /opt, /home…); and it never
// checks the home folder or the temp folders.
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const FENCES = new Set([homedir(), tmpdir(), '/tmp', '/var/tmp'].map(real));
const uid = process.getuid?.();
const ownedByUser = (d) => { try { return uid === undefined || statSync(d).uid === uid; } catch { return false; } };
const insideOrEqual = (d, base) => d === base || d.startsWith(base.endsWith(sep) ? base : base + sep);
// The first folder from `start` up to the project's edge for which `test` holds, or null.
function findUp(start, test) {
  const from = real(start);
  const project = process.env.CLAUDE_PROJECT_DIR ? real(process.env.CLAUDE_PROJECT_DIR) : null;
  const ceiling = project && insideOrEqual(from, project) ? project : null;
  for (let d = from; !FENCES.has(d) && ownedByUser(d); d = dirname(d)) {
    if (test(d)) return d;
    if (d === ceiling || existsSync(join(d, '.git')) || dirname(d) === d) return null;
  }
  return null;
}
const findRoot = (start) => findUp(start, (d) => existsSync(join(d, 'package.json')) && existsSync(join(d, 'node_modules', '.bin', 'eslint')));
// eslint-plugin-react-hooks is often not in the package's own node_modules: it comes with
// eslint-config-next or eslint-config-react-app, and pnpm puts everything named *eslint* in the
// workspace root's node_modules (or only in its .pnpm store). Looking in the package alone
// reported "not installed" for a Next.js app in a pnpm monorepo whose ESLint does run the rules.
// Only looked for, never executed.
const hasHooksPlugin = (start) => Boolean(findUp(start, (d) => {
  const nm = join(d, 'node_modules');
  if (existsSync(join(nm, 'eslint-plugin-react-hooks'))) return true;
  try { return readdirSync(join(nm, '.pnpm')).some((e) => e.startsWith('eslint-plugin-react-hooks@')); } catch { return false; }
}));
const root = findRoot(opt('--cwd', dirname(resolve(files[0]))));
const done = (res) => {
  if (json) process.stdout.write(JSON.stringify(res));
  else if (res.skipped) console.log(`static-check skipped: ${res.skipped}`);
  else if (!res.problems.length) console.log('static-check: no React Hooks/Compiler problems.');
  else console.log(res.problems.map((p) => `${p.file}:${p.line}:${p.column} ${p.rule} — ${p.message}`).join('\n'));
  process.exit(0);
};
if (!root) done({ skipped: 'ESLint is not installed in this project', problems: [] });
if (!hasHooksPlugin(root)) done({ skipped: 'eslint-plugin-react-hooks is not installed in this project', problems: [] });

let major = 9;
try { major = +JSON.parse(readFileSync(join(root, 'node_modules', 'eslint', 'package.json'), 'utf8')).version.split('.')[0]; } catch { /* assume flat config */ }
const eslintArgs = ['--format', 'json', ...(major >= 9 ? ['--no-warn-ignored'] : []), ...files.map((f) => resolve(f))];

let out;
try {
  out = execFileSync(join(root, 'node_modules', '.bin', 'eslint'), eslintArgs, { cwd: root, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
} catch (e) {
  // ESLint exits 1 when it finds problems; stdout still holds the JSON report.
  if (e.stdout && e.stdout.trim().startsWith('[')) out = e.stdout;
  else done({ skipped: `ESLint failed: ${String(e.stderr || e.message).split('\n').find(Boolean) || 'unknown error'}`, problems: [] });
}
let results = [];
try { results = JSON.parse(out); } catch { done({ skipped: 'ESLint output was not JSON', problems: [] }); }
const problems = [];
for (const r of results) for (const m of r.messages || [])
  // Fatal messages (parse errors) mean the file was not linted at all: report them so an
  // unparsable file never looks clean.
  // `root` is a real path, so the file is resolved too: a project reached through a symlink
  // (macOS /tmp, a linked workspace) was reported as "../../../…/App.jsx".
  if (m.fatal || (m.ruleId && /^(react-hooks|react-compiler)\//.test(m.ruleId)))
    problems.push({ file: relative(root, real(r.filePath)), line: m.line, column: m.column, rule: m.ruleId || 'eslint/fatal', message: m.message.split('\n')[0] });
done({ root, problems });
