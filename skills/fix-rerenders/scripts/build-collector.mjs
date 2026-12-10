// Rebuild the injected collector: node build-collector.mjs
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const here = dirname(fileURLToPath(import.meta.url));
await build({
  entryPoints: [join(here, 'collector/src.js')],
  outfile: join(here, 'collector/collector.iife.js'),
  bundle: true, format: 'iife', platform: 'browser', target: 'es2020',
  minify: true, legalComments: 'none',
  banner: { js: '/* render-doctor collector (bippy) — __rpa_collector */' },
});
console.log('built collector/collector.iife.js');
