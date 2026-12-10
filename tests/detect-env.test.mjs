import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp, runScript } from './helpers/report.mjs';

function project(pkg, files = {}) {
  const dir = tmp();
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), content);
  }
  return dir;
}
const detect = (dir) => {
  const r = runScript('detect-env.mjs', ['--cwd', dir, '--json']);
  return { ...r, env: r.code === 0 ? JSON.parse(r.stdout) : null };
};

test('the compiler plugin installed but not configured is not reported as enabled', () => {
  const dir = project({ dependencies: { react: '^19.2.0' }, devDependencies: { 'babel-plugin-react-compiler': '^1.0.0' } });
  const { env } = detect(dir);
  assert.equal(env.compiler.enabled, false);
  assert.equal(env.compiler.installed, true);
  assert.ok(env.notes.some((n) => /installed but no config enables it/.test(n)));
});

test('Vite + React 19 with the compiler babel plugin', () => {
  const dir = project(
    { scripts: { dev: 'vite --port 5180', typecheck: 'tsc --noEmit', lint: 'eslint .' },
      dependencies: { react: '^19.2.0', 'react-dom': '^19.2.0' },
      devDependencies: { vite: '^7.0.0', 'babel-plugin-react-compiler': '^1.0.0', 'eslint-plugin-react-hooks': '^7.0.0', typescript: '^5' } },
    { 'node_modules/react/package.json': JSON.stringify({ version: '19.2.3' }), 'pnpm-lock.yaml': '',
      'vite.config.ts': "export default { plugins: [react({ babel: { plugins: ['babel-plugin-react-compiler'] } })] };" });
  const { env, code } = detect(dir);
  assert.equal(code, 0);
  assert.equal(env.framework, 'vite');
  assert.equal(env.react.installed, '19.2.3');
  assert.equal(env.devScript.name, 'dev');
  assert.equal(env.devUrl, 'http://localhost:5180');
  assert.equal(env.compiler.enabled, true);
  assert.equal(env.packageManager, 'pnpm');
  assert.deepEqual(env.checks, { typecheck: 'typecheck', lint: 'lint', test: null });
});

test('Next.js with reactCompiler in next.config', () => {
  const dir = project(
    { scripts: { dev: 'next dev' }, dependencies: { next: '16.0.0', react: '19.2.0', 'react-dom': '19.2.0' } },
    { 'next.config.ts': 'export default { reactCompiler: true };' });
  const { env } = detect(dir);
  assert.equal(env.framework, 'next');
  assert.equal(env.devUrl, 'http://localhost:3000');
  assert.equal(env.compiler.enabled, true);
});

test('old React versions are flagged with what will not work', () => {
  const dir = project({ scripts: { start: 'react-scripts start' }, dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1', 'react-scripts': '5' } });
  const { env } = detect(dir);
  assert.equal(env.framework, 'react-scripts');
  assert.equal(env.devScript.name, 'start');
  assert.ok(env.notes.some((n) => /Compiler/.test(n)));
});

test('a folder without package.json is a usage error', () => {
  assert.equal(detect(tmp()).code, 2);
});

test('a package without React says so instead of guessing', () => {
  const { env } = detect(project({ dependencies: { vue: '3' } }));
  assert.equal(env.react.declared, null);
  assert.ok(env.notes.some((n) => /React is not a dependency/.test(n)));
});

test('pnpm monorepo root discovers React workspaces instead of reporting root vite URL', () => {
  const dir = project(
    { name: 'mono', devDependencies: { vite: '^5.0.0' }, scripts: { dev: 'turbo dev' } },
    {
      'pnpm-lock.yaml': '',
      'pnpm-workspace.yaml': 'packages:\n  - "packages/apps/*"\n  - "packages/libs/*"\n',
      'packages/apps/product/package.json': JSON.stringify({
        name: '@mono/product',
        dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
        scripts: { start: 'PORT=3000 webpack serve' },
      }),
      'packages/libs/ui/package.json': JSON.stringify({
        name: '@mono/ui',
        peerDependencies: { react: '^18.3.1' },
      }),
    },
  );
  const { env } = detect(dir);
  assert.equal(env.react.declared, null);
  assert.equal(env.devUrl, null, 'must not report root vite port as the React app URL');
  assert.equal(env.workspaces.length, 2);
  assert.equal(env.workspaces[0].path, 'packages/apps/product', 'app with dev script ranks first');
  assert.equal(env.workspaces[0].devUrl, 'http://localhost:3000');
  assert.ok(env.notes.some((n) => /--cwd packages\/apps\/product/.test(n)));
  const human = runScript('detect-env.mjs', ['--cwd', dir, '--no-probe']).stdout;
  assert.match(human, /Monorepo root \(2 React workspaces\)/);
  assert.doesNotMatch(human, /React not found/);
  assert.doesNotMatch(human, /Dev:.*→ \?/);
});

test('monorepo root does not stamp (responding) on every workspace sharing a port when owner is unknown', async () => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { REPO } = await import('./helpers/report.mjs');
  const execFileAsync = promisify(execFile);
  const script = join(REPO, 'skills/fix-rerenders/scripts/detect-env.mjs');
  const srv = createServer((_, res) => { res.writeHead(200); res.end('ok'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    // Only probes common ports + preferredPort; test with two workspaces both declaring `port`
    // and check `detect-env` doesn't falsely label both responding (process cwd is this repo, not either tmp workspace).
    const dir = project(
      { name: 'mono' },
      {
        'pnpm-workspace.yaml': 'packages:\n  - "apps/*"\n',
        'apps/admin/package.json': JSON.stringify({ dependencies: { react: '^18.3.1' }, scripts: { start: `PORT=${port} vite` } }),
        'apps/product/package.json': JSON.stringify({ dependencies: { react: '^18.3.1' }, scripts: { start: `PORT=${port} vite` } }),
      },
    );
    const out = JSON.parse((await execFileAsync(process.execPath, [script, '--cwd', dir, '--json'])).stdout);
    assert.equal(out.workspaces.filter((w) => w.responding).length, 0, 'neither workspace should be falsely flagged responding when listener cwd is outside both');
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('monorepo workspace inherits packageManager, detects config/PORT= and hoisted deps', () => {
  const dir = project(
    { name: 'mono', devDependencies: { webpack: '^5.90.0', typescript: '^5.0.0' } },
    {
      'pnpm-lock.yaml': '',
      'pnpm-workspace.yaml': 'packages:\n  - "packages/apps/*"\n',
      'node_modules/react/package.json': JSON.stringify({ version: '18.3.1' }),
      'packages/apps/product/package.json': JSON.stringify({
        name: '@mono/product',
        dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
        scripts: { start: 'PORT=3000 node scripts/dev.js' },
      }),
      'packages/apps/product/webpack.config.js': 'module.exports = {};',
    },
  );
  const { env } = detect(join(dir, 'packages/apps/product'));
  assert.equal(env.packageManager, 'pnpm');
  assert.equal(env.react.installed, '18.3.1');
  assert.equal(env.framework, 'webpack');
  assert.equal(env.devUrl, 'http://localhost:3000');
  assert.equal(env.typescript, true);
});

test('detect-env probes local HTTP servers and honors --no-probe', async () => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { REPO } = await import('./helpers/report.mjs');
  const execFileAsync = promisify(execFile);
  const script = join(REPO, 'skills/fix-rerenders/scripts/detect-env.mjs');
  const srv = createServer((_, res) => { res.writeHead(200); res.end('ok'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    const dir = project({
      dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
      scripts: { dev: `PORT=${port} node dev.js` },
    });
    const probed = JSON.parse((await execFileAsync(process.execPath, [script, '--cwd', dir, '--json'])).stdout);
    assert.ok(probed.runningServers.includes(`http://localhost:${port}`));
    const skipped = JSON.parse((await execFileAsync(process.execPath, [script, '--cwd', dir, '--json', '--no-probe'])).stdout);
    assert.deepEqual(skipped.runningServers, []);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

// ---------- the dev script decides, not what happens to be installed ----------
const fw = (pkg, files) => { const { env } = detect(project(pkg, files)); return [env.framework, env.devUrl, env.devScript?.name ?? null]; };
const react = { react: '^18.3.1', 'react-dom': '^18.3.1' };

test('Create React App with vite installed for Vitest or Storybook is not a Vite app', () => {
  assert.deepEqual(fw({ scripts: { start: 'react-scripts start', test: 'vitest' }, dependencies: { ...react, 'react-scripts': '5.0.1' }, devDependencies: { vite: '^5', vitest: '^2' } }),
    ['react-scripts', 'http://localhost:3000', 'start']);
  assert.deepEqual(fw({ scripts: { start: 'cross-env PORT=3005 craco start' }, dependencies: { ...react, '@craco/craco': '7', 'react-scripts': '5' }, devDependencies: { vite: '^5', storybook: '^8', '@storybook/react-vite': '^8' } }),
    ['craco', 'http://localhost:3005', 'start']);
});

test('a webpack app with vite in devDependencies is a webpack app', () => {
  assert.deepEqual(fw({ scripts: { start: 'webpack serve --mode development --port 9000' }, dependencies: react, devDependencies: { webpack: '^5', 'webpack-dev-server': '^5', vite: '^5', vitest: '^2' } }),
    ['webpack', 'http://localhost:9000', 'start']);
  // An ejected Create React App: the script is a file, the config is in config/.
  assert.deepEqual(fw({ scripts: { start: 'node scripts/start.js' }, dependencies: react, devDependencies: { webpack: '^5', 'webpack-dev-server': '^5', vite: '^5' } },
    { 'config/webpack.config.js': 'module.exports = {};' }), ['webpack', 'http://localhost:8080', 'start']);
});

test('the dev script is followed through wrappers and other scripts of the package', () => {
  const next = { ...react, next: '15.0.0' };
  assert.deepEqual(fw({ scripts: { dev: 'npm run start:dev', 'start:dev': 'next dev -p 4000' }, dependencies: next }), ['next', 'http://localhost:4000', 'dev']);
  assert.deepEqual(fw({ scripts: { dev: 'dotenv -e .env.local -- next dev --turbopack' }, dependencies: next }), ['next', 'http://localhost:3000', 'dev']);
  assert.deepEqual(fw({ scripts: { dev: 'PORT=3100 yarn serve:web', 'serve:web': 'next dev' }, dependencies: next }), ['next', 'http://localhost:3100', 'dev']);
  assert.deepEqual(fw({ scripts: { dev: 'concurrently -n api,web "node server.js" "npm:web"', web: 'vite --port 5200' }, dependencies: react, devDependencies: { vite: '^7', concurrently: '^9' } }),
    ['vite', 'http://localhost:5200', 'dev']);
  assert.deepEqual(fw({ scripts: { dev: 'run-p dev:*', 'dev:types': 'tsc --watch', 'dev:app': 'rsbuild dev' }, dependencies: react, devDependencies: { '@rsbuild/core': '^1', 'npm-run-all': '^4', vite: '^7' } }),
    ['rsbuild', 'http://localhost:3000', 'dev']);
  assert.deepEqual(fw({ scripts: { dev: 'node node_modules/vite/bin/vite.js --port 5184 --strictPort' }, dependencies: react, devDependencies: { vite: '^7' } }), ['vite', 'http://localhost:5184', 'dev']);
  assert.deepEqual(fw({ scripts: { dev: 'tsc -b && vite' }, dependencies: react, devDependencies: { vite: '^7' } }), ['vite', 'http://localhost:5173', 'dev']);
});

test('a script that starts something else is not the app\'s dev script', () => {
  // "dev" is Storybook (built with vite); the app is started by "start".
  assert.deepEqual(fw({ scripts: { dev: 'storybook dev -p 6006 --builder vite', start: 'react-scripts start' }, dependencies: { ...react, 'react-scripts': '5' }, devDependencies: { vite: '^5', storybook: '^8' } }),
    ['react-scripts', 'http://localhost:3000', 'start']);
  // A custom server: its arguments are not tools, and the port is not Storybook's.
  assert.deepEqual(fw({ scripts: { dev: 'node server.js --bundler vite' }, dependencies: { ...react, next: '15.0.0' }, devDependencies: { vite: '^5' } }), ['next', 'http://localhost:3000', 'dev']);
});

test('Remix and React Router are named even though the command says vite', () => {
  assert.deepEqual(fw({ scripts: { dev: 'remix vite:dev' }, dependencies: react, devDependencies: { '@remix-run/dev': '^2', vite: '^5' } }), ['remix', 'http://localhost:5173', 'dev']);
  assert.deepEqual(fw({ scripts: { dev: 'remix dev' }, dependencies: react, devDependencies: { '@remix-run/dev': '^1' } }), ['remix', 'http://localhost:3000', 'dev']);
  assert.deepEqual(fw({ scripts: { dev: 'react-router dev' }, dependencies: react, devDependencies: { '@react-router/dev': '^7', vite: '^6' } }), ['react-router', 'http://localhost:5173', 'dev']);
  assert.deepEqual(fw({ scripts: { dev: 'vite' }, dependencies: react, devDependencies: { '@react-router/dev': '^7', vite: '^6' } }), ['react-router', 'http://localhost:5173', 'dev']);
});

test('a dev script that delegates to another package falls back to dependencies and says so', () => {
  for (const dev of ['turbo run dev', 'pnpm --filter web dev', 'yarn workspace web dev', 'npm run dev -w apps/web', 'nx serve web']) {
    const { env } = detect(project({ scripts: { dev }, dependencies: { ...react, next: '15.0.0' }, devDependencies: { vite: '^5' } }));
    assert.equal(env.framework, 'next', dev);
    assert.ok(env.notes.some((n) => /starts another package's script/.test(n)), dev);
  }
  const { env } = detect(project({ scripts: { dev: 'next dev' }, dependencies: { ...react, next: '15.0.0' } }));
  assert.equal(env.notes.some((n) => /starts another package's script/.test(n)), false);
});

test('without a usable script, a config file beats a package that is merely installed', () => {
  assert.deepEqual(fw({ dependencies: react, devDependencies: { vite: '^5', webpack: '^5' } }, { 'webpack.config.js': '' }), ['webpack', 'http://localhost:8080', null]);
  assert.deepEqual(fw({ dependencies: react, devDependencies: { vite: '^5', webpack: '^5' } }, { 'vite.config.ts': '' }), ['vite', 'http://localhost:5173', null]);
  assert.deepEqual(fw({ dependencies: react, devDependencies: { vite: '^5', webpack: '^5' } }), ['webpack', 'http://localhost:8080', null]); // vite alone would be Vitest
  assert.deepEqual(fw({ dependencies: react, devDependencies: { vite: '^5' } }), ['vite', 'http://localhost:5173', null]);
});

test('PORT in .env sets the port of Create React App and Vite, not of Next.js (which does not read it there)', () => {
  assert.deepEqual(fw({ scripts: { start: 'react-scripts start' }, dependencies: { ...react, 'react-scripts': '5' } }, { '.env': 'PORT=3400\n' }), ['react-scripts', 'http://localhost:3400', 'start']);
  assert.deepEqual(fw({ scripts: { dev: 'next dev' }, dependencies: { ...react, next: '15.0.0' } }, { '.env': 'PORT=3400\n' }), ['next', 'http://localhost:3000', 'dev']);
});
