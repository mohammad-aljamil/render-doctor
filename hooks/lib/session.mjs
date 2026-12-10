// Shared by the hooks: find the active render-doctor session (.react-perf/ACTIVE).
// Claude may have `cd`-ed into a subfolder, so search from the hook's cwd up to the project root
// (CLAUDE_PROJECT_DIR, exported to hook processes), then the project root itself. Without a
// project root, only cwd is checked.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path';

export function readHookInput() {
  try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return null; }
}

export function findSession(cwd, projectDir = process.env.CLAUDE_PROJECT_DIR) {
  const project = projectDir ? resolve(projectDir) : null;
  const start = resolve(cwd);
  const candidates = [start];
  if (project && relativeInside(start, project)) {
    for (let d = dirname(start); d !== project; d = dirname(d)) candidates.push(d);
  }
  if (project && !candidates.includes(project)) candidates.push(project);
  for (const root of candidates) {
    const dir = join(root, '.react-perf');
    if (!existsSync(join(dir, 'ACTIVE'))) continue;
    // The session can end (folder removed) between the two checks: then it is not active.
    try { return { root, dir, project, symlinked: lstatSync(dir).isSymbolicLink() }; } catch { /* removed meanwhile */ }
  }
  return null;
}

// `file` relative to the first base that contains it, or null when it is outside all of them.
export function relativeInside(file, ...bases) {
  for (const base of bases.filter(Boolean)) {
    const rel = relative(base, file);
    if (rel && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)) return rel;
  }
  return null;
}
