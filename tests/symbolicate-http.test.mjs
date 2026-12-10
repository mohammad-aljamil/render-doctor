// Source maps as real bundlers serve them: which map a script names, what its sources are
// relative to, and modules that webpack runs through eval().
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { symbolicateSite, findDefinition, registerScripts, sourceMapUrlOf, parseHookCall } from '../skills/fix-rerenders/scripts/lib/symbolicate.mjs';
import { sharedPackageOf, inLibrary } from '../skills/fix-rerenders/scripts/lib/paths.mjs';
import { tmp, SCRIPTS } from './helpers/report.mjs';

const { SourceMapGenerator } = createRequire(join(SCRIPTS, 'package.json'))('source-map-js');

// One generated position (line 3, column 10) per source, at original line 7.
function mapOf(file, sources, { content } = {}) {
  const map = new SourceMapGenerator({ file });
  sources.forEach((source, i) => {
    map.addMapping({ generated: { line: 3 + i, column: 10 }, original: { line: 7 + i, column: 2 }, source });
    if (content) map.setSourceContent(source, content[i] ?? content[0]);
  });
  return map.toString();
}
const files = new Map(); // path -> { body, headers }
let server, origin;
before(async () => {
  server = createServer((req, res) => {
    const hit = files.get(req.url.split('?')[0]);
    if (!hit) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/javascript', ...(hit.headers || {}) });
    res.end(hit.body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));
const serve = (path, body, headers) => files.set(path, { body, headers });
const at = (file, line = 3) => ({ file, line, col: 11 });

// ---------- which map ----------
test('sourceMapUrlOf: the last comment of the file, as browsers read it', () => {
  assert.equal(sourceMapUrlOf('a();\n//# sourceMappingURL=a.js.map\n'), 'a.js.map');
  assert.equal(sourceMapUrlOf('a();\n//@ sourceMappingURL=a.js.map'), 'a.js.map');
  // A library bundled with its own comment, then the bundle's.
  assert.equal(sourceMapUrlOf('lib();\n//# sourceMappingURL=lib.js.map\napp();\n//# sourceMappingURL=bundle.js.map\n'), 'bundle.js.map');
  assert.equal(sourceMapUrlOf('lib();\n//# sourceMappingURL=bundle.js.map\n//# sourceURL=bundle.js\n'), 'bundle.js.map'); // comments may follow
  // Only the leftover, with the rest of the bundle after it: not this file's map.
  assert.equal(sourceMapUrlOf(`lib();\n//# sourceMappingURL=lib.js.map\n${'app();\n'.repeat(400)}`), null);
  assert.equal(sourceMapUrlOf('app();\n//# sourceMappingURL=app.js.map\nimport.meta.hot.accept();\n'), 'app.js.map'); // a short footer after it is fine
  assert.match(sourceMapUrlOf('a();\n//# sourceMappingURL=data:application/json;charset=utf-8,%7B%22version%22%3A3%7D\n'), /^data:application\/json;charset=utf-8,%7B/);
  // The maps of eval()ed modules are inside strings, not comments of the file.
  assert.equal(sourceMapUrlOf('eval("a()\\n//# sourceMappingURL=data:application/json;base64,AAAA\\n//# sourceURL=webpack-internal:///./a.js\\n");\n'), null);
  assert.equal(sourceMapUrlOf('const s = "sourceMappingURL=nope.map";\n'), null);
  assert.equal(sourceMapUrlOf(''), null);
  assert.match(sourceMapUrlOf('a();\n//# sourceMappingURL=data:application/json;base64,e30=\n'), /^data:/);
});

test('a bundle that carries a library\'s leftover sourceMappingURL is mapped through its own map', async () => {
  serve('/static/js/bundle.js', 'lib();\n//# sourceMappingURL=lib.js.map\napp();\n//# sourceMappingURL=bundle.js.map\n');
  serve('/static/js/lib.js.map', mapOf('lib.js', ['webpack://lib/./src/internal.js']));
  serve('/static/js/bundle.js.map', mapOf('bundle.js', ['webpack://app/./src/App.tsx']));
  const { site } = await symbolicateSite(origin, at('/static/js/bundle.js'), 'App');
  assert.deepEqual([site.file, site.line, site.mapped], ['src/App.tsx', 7, true]);
});

test('a leftover comment alone does not map the bundle through another file\'s map', async () => {
  serve('/static/js/nomap.js', `lib();\n//# sourceMappingURL=lib.js.map\n${'app();\n'.repeat(400)}`);
  const { site } = await symbolicateSite(origin, at('/static/js/nomap.js'), 'App');
  assert.equal(site.mapped, false);
  assert.equal(site.file, '/static/js/nomap.js');
});

test('a local chunk with a leftover comment uses the last one too', async () => {
  const dir = join(tmp(), 'server');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'page.js'), 'x\n//# sourceMappingURL=vendor.js.map\ny\nz\n//# sourceMappingURL=page.js.map\n');
  writeFileSync(join(dir, 'vendor.js.map'), mapOf('vendor.js', ['file:///abs/vendor/x.js']));
  writeFileSync(join(dir, 'page.js.map'), mapOf('page.js', ['file:///abs/app/src/page.tsx']));
  const { site } = await symbolicateSite(origin, at(join(dir, 'page.js')), 'Page');
  assert.deepEqual([site.file, site.mapped], ['/abs/app/src/page.tsx', true]);
});

test('an inline map that is percent-encoded instead of base64 is read', async () => {
  serve('/inline/pct.js', `x\ny\nz\n//# sourceMappingURL=data:application/json;charset=utf-8,${encodeURIComponent(mapOf('pct.js', ['webpack://app/./src/Pct.tsx']))}\n`);
  const { site } = await symbolicateSite(origin, at('/inline/pct.js'), 'Pct');
  assert.deepEqual([site.file, site.mapped], ['src/Pct.tsx', true]);
});

test('a map named only by the SourceMap response header is used', async () => {
  serve('/hdr/app.js', 'app();\n', { SourceMap: 'app.js.map' });
  serve('/hdr/app.js.map', mapOf('app.js', ['webpack://app/./src/Header.tsx']));
  const { site } = await symbolicateSite(origin, at('/hdr/app.js'), 'Header');
  assert.deepEqual([site.file, site.mapped], ['src/Header.tsx', true]);
});

// ---------- what a source is relative to ----------
test('a Vite build names sources relative to the map: "../../src/App.tsx" is the app, not a package called "src"', async () => {
  serve('/assets/index-abc.js', 'x\ny\nz\nw\n//# sourceMappingURL=index-abc.js.map\n');
  serve('/assets/index-abc.js.map', mapOf('index-abc.js', ['../../src/App.tsx', '../../node_modules/react/cjs/react.production.js']));
  const app = (await symbolicateSite(origin, at('/assets/index-abc.js', 3), 'App')).site;
  const lib = (await symbolicateSite(origin, at('/assets/index-abc.js', 4), 'x')).site;
  assert.deepEqual([app.file, app.mapped], ['src/App.tsx', true]);
  assert.equal(sharedPackageOf(app.file, null, true), null);
  assert.equal(lib.file, 'node_modules/react/cjs/react.production.js');
  assert.equal(inLibrary(lib.file), true);
});

test('sources are relative to the map file, not to the script, when the two are in different folders', async () => {
  serve('/js/app.js', 'x\ny\nz\n//# sourceMappingURL=/maps/deep/app.js.map\n');
  serve('/maps/deep/app.js.map', mapOf('app.js', ['../../src/Deep.tsx']));
  const { site } = await symbolicateSite(origin, at('/js/app.js'), 'Deep');
  assert.equal(site.file, 'src/Deep.tsx');
});

test('webpack and Vite dev sources become project-relative paths', async () => {
  serve('/_next/static/chunks/app/page.js', 'x\ny\nz\nw\nv\n//# sourceMappingURL=page.js.map\n');
  serve('/_next/static/chunks/app/page.js.map', mapOf('page.js', ['webpack://_N_E/./src/app/page.tsx', 'webpack://_N_E/./node_modules/next/dist/client/link.js', 'webpack://_N_E/../../packages/gone/src/x.tsx']));
  const files3 = [];
  for (const line of [3, 4, 5]) files3.push((await symbolicateSite(origin, at('/_next/static/chunks/app/page.js', line), 'x')).site.file);
  // The third names a folder outside the project that is not on this disk: never a path that leaves the project.
  assert.deepEqual(files3, ['src/app/page.tsx', 'node_modules/next/dist/client/link.js', 'packages/gone/src/x.tsx']);
  // Vite dev: an inline map whose source is the file name next to the served module.
  const inline = Buffer.from(mapOf('Widget.tsx', ['Widget.tsx'])).toString('base64');
  serve('/features/dash/Widget.tsx', `x\ny\nz\n//# sourceMappingURL=data:application/json;base64,${inline}\n`);
  const { site } = await symbolicateSite(origin, at('/features/dash/Widget.tsx'), 'Widget');
  assert.equal(site.file, 'features/dash/Widget.tsx'); // no leading slash: it is not an absolute path
});

// ---------- webpack eval()ed modules ----------
const evalModule = (id, code, map) => `/***/ "${id}":\n/***/ ((module) => {\n\neval(__webpack_require__.ts("${code}\\n//# sourceURL=[module]\\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${Buffer.from(map).toString('base64')}\\n//# sourceURL=webpack-internal:///${id}\\n"));\n\n/***/ }),\n`;

test('a webpack-internal frame is mapped through the map of its eval()ed module, found in the page\'s scripts', async () => {
  const content = ['import x from "y";\n\n\n\n\n\nexport function Counter() {\n  return <button/>;\n}\n'];
  serve('/_next/static/chunks/app/eval-page.js', 'self.webpackChunk.push([["app/page"],{\n'
    + evalModule('(app-pages-browser)/./src/components/Other.tsx', 'a()', mapOf('Other.tsx', ['/abs/proj/src/components/Other.tsx']))
    + evalModule('(app-pages-browser)/./src/components/Counter.tsx', 'b()', mapOf('Counter.tsx', ['webpack://_N_E/./src/components/Counter.tsx'], { content }))
    + '}]);\n');
  registerScripts([`${origin}/_next/static/chunks/app/eval-page.js`, 'https://cdn.example.com/other-site.js']);
  const frame = { file: 'webpack-internal:///(app-pages-browser)/./src/components/Counter.tsx', line: 3, col: 11 };
  const { site, name } = await symbolicateSite(origin, frame, 'Counter');
  assert.deepEqual([site.file, site.line, site.mapped], ['src/components/Counter.tsx', 7, true]);
  assert.equal(name, 'Counter');
  assert.deepEqual(site.generated, frame);
  assert.deepEqual(findDefinition('Counter'), { file: 'src/components/Counter.tsx', line: 7 });
  // A Server Component frame as React writes it: wrapped, with the environment's number.
  const rsc = await symbolicateSite(origin, { file: 'about://React/Prerender/webpack-internal:///(app-pages-browser)/./src/components/Other.tsx?4', line: 3, col: 11 }, 'Other');
  assert.deepEqual([rsc.site.file, rsc.site.mapped], ['/abs/proj/src/components/Other.tsx', true]);
});

test('a webpack-internal frame whose module has no map keeps its position but gets a readable path', async () => {
  const { site } = await symbolicateSite(origin, { file: 'webpack-internal:///(app-pages-browser)/./src/NoMap.tsx', line: 12, col: 5 }, 'NoMap');
  assert.deepEqual([site.file, site.line, site.mapped], ['src/NoMap.tsx', 12, false]);
  const lib = await symbolicateSite(origin, { file: 'webpack-internal:///./node_modules/.pnpm/@mui+material@6/node_modules/@mui/material/Button/Button.js', line: 1, col: 1 }, 'Button');
  assert.equal(lib.site.file, 'node_modules/@mui/material/Button/Button.js');
  assert.equal(inLibrary(lib.site.file), true);
});

// ---------- findDefinition ----------
test('findDefinition: app code wins over a library, the first declaration wins, and maps loaded later are searched too', async () => {
  serve('/defs/a.js', 'x\ny\nz\nw\n//# sourceMappingURL=a.js.map\n');
  serve('/defs/a.js.map', mapOf('a.js', ['webpack://app/./node_modules/ui/Table.js', 'webpack://app/./src/Table.tsx'],
    { content: ['// lib\nfunction TableDefsTest() {}\nconst helperDefsTest = 1;\n', 'import x from "x";\n\nexport const TableDefsTest = () => null;\nclass BoundaryDefsTest {}\nfunction TableDefsTest() {}\n'] }));
  await symbolicateSite(origin, at('/defs/a.js'), 'x');
  assert.deepEqual(findDefinition('TableDefsTest'), { file: 'src/Table.tsx', line: 3 });
  assert.deepEqual(findDefinition('BoundaryDefsTest'), { file: 'src/Table.tsx', line: 4 });
  assert.deepEqual(findDefinition('helperDefsTest'), { file: 'node_modules/ui/Table.js', line: 3 });
  assert.equal(findDefinition('NotDeclaredAnywhere'), null);
  assert.equal(findDefinition('not an identifier'), null);
  assert.equal(findDefinition(''), null);
  serve('/defs/b.js', 'x\ny\nz\n//# sourceMappingURL=b.js.map\n');
  serve('/defs/b.js.map', mapOf('b.js', ['webpack://app/./src/Later.tsx'], { content: ['let LaterDefsTest = 1;\n'] }));
  assert.equal(findDefinition('LaterDefsTest'), null);
  await symbolicateSite(origin, at('/defs/b.js'), 'x');
  assert.deepEqual(findDefinition('LaterDefsTest'), { file: 'src/Later.tsx', line: 1 });
});

test('findDefinition stays fast with many library components and full node_modules sourcesContent', async () => {
  // 1,000 library sources of 300 lines. Scanning them all for every name took about 15 s for
  // these 300 questions; the index reads each source once.
  const SOURCES = 1000, LINES = 300;
  const sources = Array.from({ length: SOURCES }, (_, i) => `webpack://app/./node_modules/biglib/src/m${i}.js`);
  const body = (s) => Array.from({ length: LINES }, (_, i) => (i % 50 === 0 ? `export function BigLib_${s}_${i}(props) {` : `  const value${i} = compute(props.a, ${i}); // an ordinary line of code`)).join('\n');
  const map = new SourceMapGenerator({ file: 'big.js' });
  sources.forEach((source, s) => { map.addMapping({ generated: { line: s + 1, column: 0 }, original: { line: 1, column: 0 }, source }); map.setSourceContent(source, body(s)); });
  serve('/perf/big.js', 'x\n'.repeat(SOURCES + 1) + '//# sourceMappingURL=big.js.map\n');
  serve('/perf/big.js.map', map.toString());
  await symbolicateSite(origin, { file: '/perf/big.js', line: 1, col: 1 }, 'x');
  const t0 = process.hrtime.bigint();
  let found = 0;
  for (let i = 0; i < 300; i++) if (findDefinition(i % 2 ? `BigLib_${(i * 7) % SOURCES}_${(i % 6) * 50}` : `MuiNeverDeclared${i}`)) found++;
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(found, 150);
  assert.deepEqual(findDefinition('BigLib_999_250'), { file: 'node_modules/biglib/src/m999.js', line: 251 });
  assert.ok(ms < 5000, `300 questions took ${Math.round(ms)} ms`);
});

test('a module name that lost its scheme ("/(layer)/src/x.tsx", "/src/x.tsx") is still found among the eval()ed modules', async () => {
  // Hook call sites reach symbolicate as the path part of the module URL, where "./" is gone.
  serve('/_next/static/chunks/app/hooks-page.js', 'self.webpackChunk.push([["app/hooks"],{\n'
    + evalModule('(app-pages-browser)/./src/hooks/useThing.ts', 'a()', mapOf('useThing.ts', ['webpack://_N_E/./src/hooks/useThing.ts']))
    + evalModule('./src/plain/Widget.jsx', 'b()', mapOf('Widget.jsx', ['webpack://app/./src/plain/Widget.jsx']))
    + '}]);\n');
  registerScripts([`${origin}/_next/static/chunks/app/hooks-page.js`]);
  const layered = await symbolicateSite(origin, { file: '/(app-pages-browser)/src/hooks/useThing.ts', line: 3, col: 11 }, null);
  assert.deepEqual([layered.site.file, layered.site.line, layered.site.mapped], ['src/hooks/useThing.ts', 7, true]);
  const plain = await symbolicateSite(origin, { file: '/src/plain/Widget.jsx', line: 3, col: 11 }, 'Widget'); // webpack without layers
  assert.deepEqual([plain.site.file, plain.site.mapped], ['src/plain/Widget.jsx', true]);
  // Not found anywhere: a readable path, a bundle position.
  const lost = await symbolicateSite(origin, { file: '/(app-pages-browser)/node_modules/next/dist/client/link.js', line: 9, col: 1 }, null);
  assert.deepEqual([lost.site.file, lost.site.line, lost.site.mapped], ['node_modules/next/dist/client/link.js', 9, false]);
});

// ---------- hook call sites ----------
const SRC = [
  'function Stats({ items }) {',
  '  const options = { iterations: 1000000 };',
  '  const { min, max } = useMemo(() => summarize(items, options), [items, options]);',
  '  useEffect(() => {',
  '    window.addEventListener("resize", f, { passive: options.passive }); // a, b',
  '    return () => window.removeEventListener("resize", f);',
  '  }, [options]);',
  '  const cb = React.useCallback((id) => select(id, "a,b", `x${y}`), [select, cfg.mode]);',
  '  const [count, setCount] = useState(0);',
  '}',
].join('\n');

test('a position at the opening parenthesis of the call (webpack + SWC maps) reads the same variable and dependencies', () => {
  // Measured on Next.js 16 with webpack: "const [n, setN] = useState|(0)" instead of "= |useState(0)".
  assert.deepEqual(parseHookCall(SRC, 9, 34), { code: 'const [count, setCount] = useState(0);', variable: '[count, setCount]', deps: null });
  assert.deepEqual(parseHookCall(SRC, 3, 30), {
    code: 'const { min, max } = useMemo(() => summarize(items, options), [items, options]);',
    variable: '{ min, max }', deps: ['items', 'options'] });
  const cb = parseHookCall(SRC, 8, 30); // React.useCallback|(
  assert.deepEqual([cb.variable, cb.deps], ['cb', ['select', 'cfg.mode']]);
  // A hook inside another call is not what the variable is assigned to.
  assert.equal(parseHookCall('const value = wrap(useMemo(() => 1, []));', 1, 26).variable, null);
});
