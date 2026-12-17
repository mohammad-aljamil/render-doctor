import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SCRIPTS, tmp } from './helpers/report.mjs';
import { renderDashboard } from '../skills/fix-rerenders/scripts/lib/html-report.mjs';

test('one offline file: switch journeys, inspect step costs and filter components at desktop and phone widths', async (t) => {
  const { chromium } = createRequire(join(SCRIPTS, 'package.json'))('playwright-core');
  let browser;
  try { browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()); }
  catch { t.skip('Chrome unavailable'); return; }
  t.after(() => browser.close());
  const dir = tmp(), file = join(dir, 'report.html');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const verdict = { verdict: 'regressed', behavior: { status: 'same' },
    steps: [{ step: 'type-query', renders: [1, 9], selfMs: [1, 55], inpMs: [24, 72] }],
    components: [{ name: 'SearchBox', renders: [1, 4], selfMs: [3, 25] }, { name: 'Row', renders: [3, 15], selfMs: [1, 20] }],
  };
  const after = { findings: [{ component: 'SearchBox', fix: 'F7', action: 'Move state down', impactMs: 20 }],
    stateActivity: [{ step: 'type-query', api: { requests: 1, peakRequests: 1, gets: 1 }, readerCount: 1,
      readers: [{ component: 'SearchBox', hook: 'useSearch', kind: 'store', changes: 2, equal: 0 }] }] };
  writeFileSync(file, renderDashboard([
    { label: 'Search', verdict, after },
    { label: 'Checkout', verdict: { verdict: 'behavior-changed', behavior: { status: 'changed',
      differences: [{ step: 'pay', kind: 'text', message: 'Order missing </summary><script>alert(1)</script>' }] } } },
  ]));
  const page = await browser.newPage();
  page.setDefaultTimeout(2500);
  const issues = [];
  page.on('pageerror', (e) => issues.push(e.message));
  page.on('console', (msg) => { if (msg.type() === 'error') issues.push(msg.text()); });
  page.on('request', (req) => { if (req.url() !== pathToFileURL(file).href) issues.push(req.url()); });
  page.on('dialog', async (d) => { issues.push(d.message()); await d.dismiss(); });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  for (const width of [1366, 768, 375]) {
    await page.setViewportSize({ width, height: 810 });
    await page.goto(pathToFileURL(file).href);
    await fits();
    await button('INP').click();
    assert.match(await page.locator('[data-chart]:visible').innerText(), /72/);
    await button('Diagnosis').click();
    await page.getByText('Move state down', { exact: true }).waitFor();
    await fits();
    await button('State & API').click();
    await page.getByText(/useSearch \(store\)/).waitFor();
    assert.match(await page.locator('tbody tr:visible').innerText(), /— → 1/);
    await fits();
    await button('Components').click();
    await page.getByRole('combobox').selectOption('renders');
    assert.match(await page.locator('tbody tr:visible').first().innerText(), /Row/);
    await page.getByRole('combobox').selectOption('time');
    assert.match(await page.locator('tbody tr:visible').first().innerText(), /SearchBox/);
    await page.getByRole('searchbox').pressSequentially('row');
    assert.equal(await page.locator('tbody tr:visible').count(), 1);
    assert.match(await page.locator('tbody tr:visible').innerText(), /Row/);
    await fits();
    await page.getByRole('button', { name: /Checkout/ }).click();
    await page.getByText(/Order missing/).first().waitFor();
    assert.equal(await page.getByText('type-query', { exact: true }).first().isVisible(), false);
    await page.emulateMedia({ media: 'print' });
    assert.equal(await page.locator('article:visible').count(), 1);
    await page.emulateMedia({ media: 'screen' });
    await fits();
  }
  assert.deepEqual(issues, []);
});
