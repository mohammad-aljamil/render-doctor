// config.scenarioHash covers the scenario and the local files it imports (lib/scenario-hash.mjs):
// a changed helper is a changed journey.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers/report.mjs';
import { hashScenario, scenarioFiles, localImports } from '../skills/fix-rerenders/scripts/lib/scenario-hash.mjs';

function project(files) {
  const dir = tmp();
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}
const SCENARIO = "export default async function ({ page, step }) { await step('type'); }\n";

test('a scenario without local imports hashes as it always did: an older baseline still matches', () => {
  const dir = project({ 'scenario.mjs': SCENARIO });
  const old = createHash('sha256').update(readFileSync(join(dir, 'scenario.mjs'))).digest('hex').slice(0, 16);
  assert.deepEqual(hashScenario(join(dir, 'scenario.mjs')), { hash: old, files: [] });
});

test('editing a helper the scenario imports changes the hash; the scenario file itself is untouched', () => {
  const dir = project({
    'scenario.mjs': `import { login } from './helpers/login.mjs';\n${SCENARIO}`,
    'helpers/login.mjs': "export const login = (page) => page.click('#login');\n",
  });
  const before = hashScenario(join(dir, 'scenario.mjs'));
  assert.deepEqual(before.files, ['helpers/login.mjs']);
  writeFileSync(join(dir, 'helpers/login.mjs'), "export const login = (page) => page.click('#sign-in');\n");
  const after = hashScenario(join(dir, 'scenario.mjs'));
  assert.notEqual(after.hash, before.hash);
  assert.equal(hashScenario(join(dir, 'scenario.mjs')).hash, after.hash, 'the same files give the same hash');
});

test('imports are followed recursively, across folders, without extensions and through cycles', () => {
  const dir = project({
    'scenarios/editor.mjs': `import '../shared/setup.mjs';\nexport { a } from './parts/a';\n${SCENARIO}`,
    'scenarios/parts/a.js': "import { b } from './b.mjs';\nexport const a = b;\n",
    'scenarios/parts/b.mjs': "import { a } from './a.js'; // a cycle\nexport const b = 1;\n",
    'shared/setup.mjs': 'export const ready = true;\n',
  });
  const entry = join(dir, 'scenarios/editor.mjs');
  const before = hashScenario(entry);
  assert.deepEqual(before.files, ['../shared/setup.mjs', 'parts/a.js', 'parts/b.mjs']);
  writeFileSync(join(dir, 'scenarios/parts/b.mjs'), 'export const b = 2;\n');
  assert.notEqual(hashScenario(entry).hash, before.hash, 'a helper two imports away counts');
});

test('dynamic imports, require() and fixtures addressed through import.meta.url count; packages and comments do not', () => {
  const source = [
    "import { chromium } from 'playwright-core';",
    "import fs from 'node:fs';",
    "// import old from './removed.mjs';",
    "/* import './also-removed.mjs'; */",
    "const { routes } = await import('./routes.mjs');",
    "const legacy = require('./legacy.cjs');",
    "const items = JSON.parse(fs.readFileSync(new URL('./fixtures/items.json', import.meta.url)));",
    'const computed = await import(`./${name}.mjs`);',
    SCENARIO,
  ].join('\n');
  assert.deepEqual(localImports(source).sort(), ['./fixtures/items.json', './legacy.cjs', './routes.mjs']);
  const dir = project({ 'scenario.mjs': source, 'routes.mjs': 'export const routes = [];\n', 'legacy.cjs': 'module.exports = 1;\n', 'fixtures/items.json': '[1]' });
  const before = hashScenario(join(dir, 'scenario.mjs'));
  assert.deepEqual(before.files, ['fixtures/items.json', 'legacy.cjs', 'routes.mjs']);
  writeFileSync(join(dir, 'fixtures/items.json'), '[1,2]');
  assert.notEqual(hashScenario(join(dir, 'scenario.mjs')).hash, before.hash, 'a fixture is part of the journey');
});

test('an import that resolves to no file is reported as missing and does not break the hash', () => {
  const dir = project({ 'scenario.mjs': `import './gone.mjs';\n${SCENARIO}` });
  const r = scenarioFiles(join(dir, 'scenario.mjs'));
  assert.deepEqual(r.missing, ['./gone.mjs']);
  assert.equal(r.files.length, 1);
  assert.match(hashScenario(join(dir, 'scenario.mjs')).hash, /^[0-9a-f]{16}$/);
});
