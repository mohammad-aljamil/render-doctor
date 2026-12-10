import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp, SCRIPTS } from './helpers/report.mjs';

const check = (...args) => {
  const env = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  if (typeof args[0] === 'object') Object.assign(env, args.shift());
  const r = spawnSync(process.execPath, [join(SCRIPTS, 'static-check.mjs'), ...args, '--json'], { encoding: 'utf8', env });
  return { code: r.status, out: JSON.parse(r.stdout) };
};

// A fake eslint that leaves a marker file when executed.
function plantEslint(dir) {
  mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
  mkdirSync(join(dir, 'node_modules', 'eslint-plugin-react-hooks'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}');
  const bin = join(dir, 'node_modules', '.bin', 'eslint');
  writeFileSync(bin, `#!/bin/sh\ntouch "${join(dir, 'EXECUTED')}"\necho '[]'\n`);
  chmodSync(bin, 0o755);
}

test('static-check never runs an eslint found above the repository root', () => {
  const parent = tmp();
  plantEslint(parent);
  const project = join(parent, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  writeFileSync(join(project, 'package.json'), '{}');
  writeFileSync(join(project, 'App.jsx'), 'export default 1;\n');
  const r = check(join(project, 'App.jsx'));
  assert.equal(r.code, 0);
  assert.match(r.out.skipped, /not installed/);
  assert.equal(existsSync(join(parent, 'EXECUTED')), false);
});

test('static-check uses the project eslint and reports no problems for a clean file', () => {
  const project = tmp();
  plantEslint(project);
  writeFileSync(join(project, 'App.jsx'), 'export default 1;\n');
  const r = check(join(project, 'App.jsx'));
  assert.equal(r.code, 0);
  assert.equal(r.out.skipped, undefined);
  assert.deepEqual(r.out.problems, []);
  assert.equal(existsSync(join(project, 'EXECUTED')), true);
});

test('static-check skips cleanly when the project has no eslint', () => {
  const project = tmp();
  writeFileSync(join(project, 'package.json'), '{}');
  writeFileSync(join(project, 'App.jsx'), 'export default 1;\n');
  const r = check(join(project, 'App.jsx'));
  assert.equal(r.code, 0);
  assert.match(r.out.skipped, /ESLint is not installed/);
});

test('static-check never searches above CLAUDE_PROJECT_DIR (project without .git in a shared folder)', () => {
  const shared = tmp();
  plantEslint(shared);
  const project = join(shared, 'project');
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(join(project, 'package.json'), '{}');
  writeFileSync(join(project, 'src', 'App.jsx'), 'export default 1;\n');
  const r = check({ CLAUDE_PROJECT_DIR: project }, join(project, 'src', 'App.jsx'));
  assert.equal(r.code, 0);
  assert.match(r.out.skipped, /not installed/);
  assert.equal(existsSync(join(shared, 'EXECUTED')), false);
});

// ---------- where the react-hooks plugin really is ----------
// An app package with its own eslint binary but no plugin folder of its own.
function appWithEslint(root, rel) {
  const app = join(root, rel);
  mkdirSync(join(app, 'node_modules', '.bin'), { recursive: true });
  writeFileSync(join(app, 'package.json'), '{}');
  const bin = join(app, 'node_modules', '.bin', 'eslint');
  writeFileSync(bin, `#!/bin/sh\necho '[{"filePath":"${join(app, 'App.jsx')}","messages":[{"ruleId":"react-hooks/exhaustive-deps","line":3,"column":5,"message":"missing dependency"},{"ruleId":"no-unused-vars","line":1,"column":1,"message":"x"}]}]'\n`);
  chmodSync(bin, 0o755);
  writeFileSync(join(app, 'App.jsx'), 'export default 1;\n');
  return app;
}

test('static-check finds the plugin where pnpm hoists it: the workspace root, or its .pnpm store', () => {
  for (const where of ['node_modules/eslint-plugin-react-hooks', 'node_modules/.pnpm/eslint-plugin-react-hooks@7.0.1_eslint@9.39.0']) {
    const repo = tmp();
    mkdirSync(join(repo, '.git'));
    mkdirSync(join(repo, where), { recursive: true });
    const app = appWithEslint(repo, 'apps/web');
    const r = check(join(app, 'App.jsx'));
    assert.equal(r.out.skipped, undefined, where);
    assert.deepEqual(r.out.problems.map((p) => [p.file, p.rule, p.line]), [['App.jsx', 'react-hooks/exhaustive-deps', 3]], where); // other rules are not leads
  }
});

test('static-check still skips when the plugin is nowhere in the project, and does not look above the repository', () => {
  const outside = tmp();
  mkdirSync(join(outside, 'node_modules', 'eslint-plugin-react-hooks'), { recursive: true }); // above the repository: not the project's
  const repo = join(outside, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const app = appWithEslint(repo, 'apps/web');
  assert.match(check(join(app, 'App.jsx')).out.skipped, /eslint-plugin-react-hooks is not installed/);
});
