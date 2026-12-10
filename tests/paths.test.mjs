// Library paths: everything that decides "third-party" reads them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortenLibPath, inLibrary, cleanSourcePath, sharedPackageOf } from '../skills/fix-rerenders/scripts/lib/paths.mjs';

test('every way a bundler names a file in node_modules becomes node_modules/<package>/…', () => {
  const cases = {
    '../../node_modules/.pnpm/@tanstack+react-router@1.168.22_react@19/node_modules/@tanstack/react-router/dist/esm/link.js': 'node_modules/@tanstack/react-router/dist/esm/link.js',
    // Sources of a pre-bundled dependency are relative to node_modules/.vite/deps: no node_modules in front.
    '../../.pnpm/@tanstack+react-router@1.168.22_react@19/node_modules/@tanstack/react-router/dist/esm/link.js': 'node_modules/@tanstack/react-router/dist/esm/link.js',
    '../../../.pnpm/lucide-react@0.5/node_modules/lucide-react/dist/esm/createLucideIcon.js': 'node_modules/lucide-react/dist/esm/createLucideIcon.js',
    '/tmp/app/node_modules/.pnpm/a@1/node_modules/a/x.js': 'node_modules/a/x.js',
    '../../../node_modules/a/x.js': 'node_modules/a/x.js',
    '/@fs/Users/me/app/node_modules/a/x.js': 'node_modules/a/x.js',
    'node_modules/a/x.js': 'node_modules/a/x.js',
  };
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(shortenLibPath(input), expected, input);
    assert.equal(inLibrary(shortenLibPath(input)), true, input);
  }
});

test('app paths are left alone and are not library code', () => {
  for (const p of ['src/App.tsx', '../shared/src/x.tsx', 'packages/ui/src/Button.tsx', '?']) {
    assert.equal(shortenLibPath(p), p);
    assert.equal(inLibrary(p), false);
  }
});

// ---------- source map sources -> paths relative to the working directory ----------
// A project at /repo/apps/web inside a monorepo, as the disk the tool runs on.
const DISK = new Set([
  '/repo/apps/web/src/App.tsx', '/repo/apps/web/components/Nav.tsx', '/repo/apps/web/dist/assets/index-abc.js.map',
  '/repo/packages/ui/src/Button.tsx', '/repo/node_modules/.pnpm/react@19.2.0/node_modules/react/index.js',
]);
const web = { cwd: '/repo/apps/web', exists: (p) => DISK.has(p) };
const clean = (src, base, opts = web) => cleanSourcePath(src, base, opts);

test('sources relative to the map are resolved against it; the app never comes out as "../../src/…"', () => {
  // A Vite / Rollup build served from dist/: /assets/index-abc.js, sources two folders up.
  assert.equal(clean('../../src/App.tsx', '/assets/index-abc.js'), 'src/App.tsx');
  assert.equal(clean('../../src/Missing.tsx', '/assets/index-abc.js'), 'src/Missing.tsx'); // not on disk: still inside the project
  assert.equal(clean('../../node_modules/react-dom/index.js', '/assets/index-abc.js'), 'node_modules/react-dom/index.js');
  // A sibling workspace package that exists keeps its way out; one that does not exist cannot leave the project.
  assert.equal(clean('../../../../packages/ui/src/Button.tsx', '/assets/index-abc.js'), '../../packages/ui/src/Button.tsx');
  assert.equal(clean('../../../../packages/gone/src/X.tsx', '/assets/index-abc.js'), 'packages/gone/src/X.tsx');
  // pnpm's store at the workspace root.
  assert.equal(clean('../../../../node_modules/.pnpm/react@19.2.0/node_modules/react/index.js', '/assets/index-abc.js'), 'node_modules/react/index.js');
  // Vite dev: the file name next to the served module; pre-bundled dependencies.
  assert.equal(clean('App.tsx', '/src/App.tsx'), 'src/App.tsx');
  assert.equal(clean('./Nav.tsx', '/components/Nav.tsx?t=1796903297889'), 'components/Nav.tsx');
  assert.equal(clean('../../react-dom/cjs/react-dom-client.development.js', '/node_modules/.vite/deps/react-dom_client.js'), 'node_modules/react-dom/cjs/react-dom-client.development.js');
  assert.equal(clean('../../.pnpm/react-dom@19.2.0/node_modules/react-dom/cjs/x.js', '/node_modules/.vite/deps/react-dom_client.js'), 'node_modules/react-dom/cjs/x.js');
  assert.equal(clean('Button.tsx', '/@fs/repo/packages/ui/src/Button.tsx'), '../../packages/ui/src/Button.tsx'); // Vite serves files outside its root from /@fs/
  // The map of a chunk on this disk names real folders.
  assert.equal(clean('../../src/App.tsx', '/repo/apps/web/dist/assets/index-abc.js.map'), 'src/App.tsx');
});

test('webpack, Turbopack and Parcel sources are relative to the project', () => {
  for (const src of ['webpack://_N_E/./src/App.tsx', 'webpack://_N_E/src/App.tsx', 'webpack:///./src/App.tsx?4f2a', 'webpack://my-app/./src/App.tsx',
    'webpack-internal:///(app-pages-browser)/./src/App.tsx', 'webpack-internal:///./src/App.tsx', 'turbopack:///[project]/src/App.tsx',
    'turbopack:///[project]/apps/web/src/App.tsx', // Turbopack's project is the workspace root
    '/__parcel_source_root/src/App.tsx', 'file:///repo/apps/web/src/App.tsx', '/repo/apps/web/src/App.tsx', '/src/App.tsx'])
    assert.equal(clean(src), 'src/App.tsx', src);
  assert.equal(clean('webpack://_N_E/./node_modules/next/dist/client/link.js'), 'node_modules/next/dist/client/link.js');
  assert.equal(clean('webpack://_N_E/../../packages/ui/src/Button.tsx'), '../../packages/ui/src/Button.tsx');
  assert.equal(clean('webpack://_N_E/../../packages/gone/src/X.tsx'), 'packages/gone/src/X.tsx');
  assert.equal(clean('webpack://_N_E/../../node_modules/.pnpm/react@19.2.0/node_modules/react/index.js'), 'node_modules/react/index.js');
  assert.equal(clean('file:///repo/packages/ui/src/Button.tsx'), '../../packages/ui/src/Button.tsx');
  // Not files of the project: left as they are.
  assert.equal(clean('turbopack:///[turbopack]/browser/runtime/base.ts'), 'turbopack:///[turbopack]/browser/runtime/base.ts');
  assert.equal(clean('/Users/ci/build/src/App.tsx'), '/Users/ci/build/src/App.tsx'); // an absolute path of another machine
  assert.equal(clean('C:\\proj\\src\\App.tsx'), 'C:/proj/src/App.tsx');
  assert.equal(clean('', '/assets/x.js'), '/assets/x.js');
});

test('measured from the monorepo root, the same sources name the app folder', () => {
  const root = { cwd: '/repo', exists: (p) => DISK.has(p) };
  assert.equal(clean('turbopack:///[project]/apps/web/src/App.tsx', '', root), 'apps/web/src/App.tsx');
  assert.equal(clean('file:///repo/packages/ui/src/Button.tsx', '', root), 'packages/ui/src/Button.tsx');
  assert.equal(clean('webpack://_N_E/../../packages/ui/src/Button.tsx', '', root), 'packages/ui/src/Button.tsx'); // relative to the app, which is not the working directory
});

test('no cleaned path is a shared package unless it names one', () => {
  for (const src of ['../../src/App.tsx', 'webpack://_N_E/./src/App.tsx', 'App.tsx'])
    assert.equal(sharedPackageOf(clean(src, '/assets/index-abc.js'), null, true), null, src);
  assert.equal(sharedPackageOf(clean('../../../../packages/ui/src/Button.tsx', '/assets/index-abc.js'), null, true), 'packages/ui');
});

test('sharedPackageOf: "../../src/App.tsx" is the app seen from a build folder, a sibling folder is a package', () => {
  assert.equal(sharedPackageOf('../../src/App.tsx'), null); // was "src"
  assert.equal(sharedPackageOf('../app/page.tsx'), null);
  assert.equal(sharedPackageOf('../ui/src/Button.tsx'), 'ui');
  assert.equal(sharedPackageOf('../../packages/craftkit/src/Button.tsx'), 'packages/craftkit');
  assert.equal(sharedPackageOf('../file.ts'), null); // names no folder
  assert.equal(sharedPackageOf('node_modules/react/index.js', 'apps/web'), null);
  // With the app folder known: the app's own files, however the dev server names them.
  assert.equal(sharedPackageOf('apps/web/src/App.tsx', 'apps/web'), null);
  assert.equal(sharedPackageOf('src/App.tsx', 'apps/web'), null);
  assert.equal(sharedPackageOf('packages/ui/src/Button.tsx', 'apps/web'), 'packages/ui');
  assert.equal(sharedPackageOf('ui/src/Button.tsx', 'apps/web'), 'ui');
  assert.equal(sharedPackageOf('main.tsx', 'apps/web'), null); // a file, not a package
  // Without it: only folders that are packages by convention.
  assert.equal(sharedPackageOf('packages/ui/src/Button.tsx', null, true), 'packages/ui');
  assert.equal(sharedPackageOf('packages/apps/web/src/App.tsx', null, true), null);
  assert.equal(sharedPackageOf('components/Nav.tsx', null, true), null);
});

test('sharedPackageOf: a file that exists in the app folder is the app (a Next.js app without src/)', () => {
  // tests/ is a folder of this repository: "helpers/report.mjs" exists below it.
  assert.equal(sharedPackageOf('helpers/report.mjs', 'tests'), null);
  assert.equal(sharedPackageOf('elsewhere/report.mjs', 'tests'), 'elsewhere');
});

// ---------- a dependency that lives in another folder's node_modules ----------
// examples/demo-app-react18 serves ../demo-app with React from its own node_modules: measured
// from the repository root, React's files are below "examples/demo-app-react18/node_modules".
test('node_modules below other folders is still node_modules/<package>: no "examplesnode_modules"', () => {
  const cases = {
    'examples/demo-app-react18/node_modules/react-dom/cjs/react-dom.development.js': 'node_modules/react-dom/cjs/react-dom.development.js', // was "examplesnode_modules/…"
    '../demo-app-react18/node_modules/react-dom/cjs/react-dom.development.js': 'node_modules/react-dom/cjs/react-dom.development.js', // was "..node_modules/…"
    'apps/web/node_modules/.pnpm/react@18.3.1/node_modules/react/index.js': 'node_modules/react/index.js',
    '/@fs/Users/me/repo/examples/demo-app-react18/node_modules/react/index.js': 'node_modules/react/index.js',
    'http://localhost:5174/@fs/Users/me/repo/examples/demo-app-react18/node_modules/.vite/deps/react-dom_client.js': 'node_modules/.vite/deps/react-dom_client.js',
    'http://localhost:5173/node_modules/.vite/deps/date-fns.js': 'node_modules/.vite/deps/date-fns.js', // was "http:node_modules/…"
    'C:/proj/node_modules/react/index.js': 'node_modules/react/index.js', // was "C:node_modules/…"
    'node_modules/a/node_modules/b/x.js': 'node_modules/b/x.js', // the package the code is in
  };
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(shortenLibPath(input), expected, input);
    assert.equal(inLibrary(shortenLibPath(input)), true, input);
  }
  // Inside a longer text (a script location of a long animation frame).
  assert.equal(shortenLibPath('format @ http://localhost:5173/node_modules/.vite/deps/date-fns.js [event-listener]'), 'format @ node_modules/.vite/deps/date-fns.js [event-listener]');
  assert.equal(shortenLibPath('render @ examples/app/node_modules/a/x.js [user-callback]'), 'render @ node_modules/a/x.js [user-callback]');
  // Not node_modules folders.
  for (const p of ['/_next/static/chunks/node_modules_next_dist.js', 'src/node_modules_like/x.js', 'examples/demo-app/src/App.jsx', 'http://localhost:5173/src/App.jsx'])
    assert.equal(shortenLibPath(p), p);
});

test('sources of a dependency served from another folder (/@fs/…/node_modules/.vite/deps) are library code', () => {
  // The React 18 demo, measured from the repository root (/repo): what Vite serves and what its maps name.
  const repo = { cwd: '/repo', exists: (p) => p.startsWith('/repo/examples/') };
  const deps = '/@fs/repo/examples/demo-app-react18/node_modules/.vite/deps/react-dom_client.js';
  assert.equal(cleanSourcePath('../../react-dom/cjs/react-dom.development.js', deps, repo), 'node_modules/react-dom/cjs/react-dom.development.js');
  assert.equal(cleanSourcePath('/@fs/repo/examples/demo-app-react18/node_modules/react/cjs/react.development.js', '', repo), 'node_modules/react/cjs/react.development.js');
  assert.equal(cleanSourcePath('file:///repo/examples/demo-app-react18/node_modules/react/index.js', '', repo), 'node_modules/react/index.js');
  // … and from the app folder next to it, where the same files are reached with "../".
  const app = { cwd: '/repo/examples/demo-app', exists: (p) => p.startsWith('/repo/examples/') };
  assert.equal(cleanSourcePath('../../react-dom/cjs/react-dom.development.js', deps, app), 'node_modules/react-dom/cjs/react-dom.development.js');
  assert.equal(cleanSourcePath('../demo-app-react18/node_modules/react/index.js', '/src/main.jsx', app), 'node_modules/react/index.js');
  // The app's own file stays the app's.
  assert.equal(cleanSourcePath('App.jsx', '/src/App.jsx', app), 'src/App.jsx');
  assert.equal(cleanSourcePath('/repo/examples/demo-app/src/App.jsx', '', repo), 'examples/demo-app/src/App.jsx');
});
