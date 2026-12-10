#!/usr/bin/env node
// Renders the PNG assets from their SVG sources with the installed Chrome:
//   assets/logo.svg           -> .claude-plugin/icon.png    (1024×1024, transparent corners)
//   assets/social-preview.svg -> assets/social-preview.png  (1280×640, GitHub social preview)
// Usage: npm run build:assets  (needs the engine's playwright-core: npm run setup).
// Set CHROME_PATH to use a browser other than the installed Google Chrome.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'skills/fix-rerenders/scripts/package.json'));
const { chromium } = require('playwright-core');

const jobs = [
  { src: 'assets/logo.svg', out: '.claude-plugin/icon.png', width: 1024, height: 1024, transparent: true },
  { src: 'assets/social-preview.svg', out: 'assets/social-preview.png', width: 1280, height: 640, transparent: false },
];

const executablePath = process.env.CHROME_PATH;
const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
try {
  for (const job of jobs) {
    const page = await browser.newPage({ viewport: { width: job.width, height: job.height } });
    await page.goto(pathToFileURL(path.join(root, job.src)).href);
    await page.screenshot({ path: path.join(root, job.out), omitBackground: job.transparent });
    await page.close();
    console.log(`${job.src} -> ${job.out}`);
  }
} finally {
  await browser.close();
}
