#!/usr/bin/env node
// Manage a render-doctor session cleanly (.react-perf/ACTIVE + .react-perf/.gitignore).
//   node session.mjs start [--cwd <dir>]   create .react-perf/, .gitignore, and ACTIVE
//   node session.mjs end   [--cwd <dir>]   remove .react-perf/ACTIVE
//   node session.mjs status [--cwd <dir>]  print current session state
import { existsSync, lstatSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ensureOutDir } from './lib/gitignore.mjs';

const argv = process.argv.slice(2);
const cmd = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--cwd');
const cwd = resolve(argv.includes('--cwd') ? argv[argv.indexOf('--cwd') + 1] : process.cwd());
if (!['start', 'end', 'status'].includes(cmd)) {
  console.error('Usage: node session.mjs <start|end|status> [--cwd <project>]');
  process.exit(2);
}

const dir = join(cwd, '.react-perf');
const active = join(dir, 'ACTIVE');
const isSymlink = existsSync(dir) && lstatSync(dir).isSymbolicLink();
if (isSymlink) {
  console.error(`${dir} is a symlink; refusing to modify it. Replace it with a real folder.`);
  process.exit(2);
}

if (cmd === 'start') {
  ensureOutDir(active);
  writeFileSync(active, `${new Date().toISOString()}\n`);
  console.log(`render-doctor session started (${dir}; .gitignore created so artifacts stay untracked).`);
} else if (cmd === 'end') {
  const existed = existsSync(active);
  if (existed) rmSync(active, { force: true });
  console.log(existed ? `render-doctor session ended (removed ${active}).` : `No active render-doctor session in ${cwd}.`);
} else {
  const on = existsSync(active);
  const files = ['before.json', 'after.json', 'findings.json', 'verdict.json', 'last-edit.json'].filter((f) => existsSync(join(dir, f)));
  const ageMin = on ? Math.round((Date.now() - statSync(active).mtimeMs) / 60000) : null;
  console.log(on
    ? `ACTIVE (${ageMin}m ago) · files: ${files.join(', ') || 'none'}`
    : `inactive · files: ${files.join(', ') || 'none'}`);
}
