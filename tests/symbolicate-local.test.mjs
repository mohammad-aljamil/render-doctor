// Locations in files on this disk (a Server Component's element is created in a server chunk).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { symbolicateSite } from '../skills/fix-rerenders/scripts/lib/symbolicate.mjs';
import { tmp, SCRIPTS } from './helpers/report.mjs';

// The engine's own dependency, from the engine's folder (the repository root has none).
const { SourceMapGenerator } = createRequire(join(SCRIPTS, 'package.json'))('source-map-js');

// A server chunk with its map next to it, as Next.js (Turbopack) writes them.
function chunk(name, source) {
  const dir = join(tmp(), '.next/dev/server/chunks/ssr');
  mkdirSync(dir, { recursive: true });
  const map = new SourceMapGenerator({ file: name });
  map.addMapping({ generated: { line: 426, column: 262 }, original: { line: 15, column: 9 }, source });
  writeFileSync(join(dir, name), 'x\n'.repeat(430) + `//# sourceMappingURL=${encodeURIComponent(name)}.map\n`);
  writeFileSync(join(dir, name + '.map'), map.toString());
  return dir;
}

test('a location in a local server chunk is mapped through the map next to it (percent-encoded path)', async () => {
  const dir = chunk('[root-of-the-server]__0v01._.js', 'file:///abs/app/src/app/(main)/dashboard/users/page.tsx');
  const file = dir + '/%5Broot-of-the-server%5D__0v01._.js'; // as it appears in the stack frame
  const { site } = await symbolicateSite('http://localhost:9', { file, line: 426, col: 263 }, 'Users');
  assert.equal(site.mapped, true);
  assert.deepEqual([site.file, site.line], ['/abs/app/src/app/(main)/dashboard/users/page.tsx', 15]);
});

test('turbopack project sources become project-relative paths', async () => {
  const dir = chunk('src_1lwu._.js', 'turbopack:///[project]/src/components/app-sidebar.tsx');
  const { site } = await symbolicateSite('http://localhost:9', { file: dir + '/src_1lwu._.js', line: 426, col: 263 }, 'AppSidebar');
  assert.deepEqual([site.file, site.line, site.mapped], ['src/components/app-sidebar.tsx', 15, true]);
});

test('a local file without a map stays a bundle position', async () => {
  const dir = join(tmp(), 'chunks');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plain.js'), 'x\n');
  const { site } = await symbolicateSite('http://localhost:9', { file: join(dir, 'plain.js'), line: 1, col: 1 }, 'C');
  assert.equal(site.mapped, false);
});
