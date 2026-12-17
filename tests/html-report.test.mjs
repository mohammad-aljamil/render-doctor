import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as renderer from '../skills/fix-rerenders/scripts/lib/html-report.mjs';

const { renderHtmlReport } = renderer;

const text = (html) => html.split('<body>')[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

test('standalone report shows the gate, score, metric evidence and journey deltas', () => {
  const html = renderHtmlReport({
    verdict: 'improved', perfVerdict: 'improved', evidence: 'render-count',
    behavior: { status: 'same', checkedSteps: 2, steps: 3, allowed: false },
    renderScore: { before: { score: 61, avoidable: 39 }, after: { score: 89, avoidable: 8 }, change: { diff: 28, status: 'better' } },
    metrics: [
      { metric: 'interactionRenders', before: 100, after: 75, deltaPct: -25, shift: -25, p: 0.0079, cliffsDelta: -1, status: 'better' },
      { metric: 'interactionSelfMs', before: 33.5, after: 20, status: 'better' },
      { metric: 'heapMB', before: 9, after: 10, status: 'same' },
      { metric: 'renders', before: 110, after: 123, status: 'worse', needed: true },
    ],
    steps: [{ step: 'type-title', renders: [81, 52], selfMs: [30, 19], inpMs: [128, 88] }],
    components: [{ name: 'TitleRow', renders: [19, 8], selfMs: [11, 7.5] }],
    warnings: ['Use more runs.'],
  });
  assert.match(html, /^<!doctype html>[\s\S]*<html lang="en">/i);
  assert.match(html, /Content-Security-Policy[^>]*default-src 'none'/);
  assert.doesNotMatch(html, /<(?:link|img|iframe)\b|@import|url\(/i);
  const scripts = [...html.matchAll(/<script>(.*?)<\/script>/gs)];
  assert.equal(scripts.length, 1);
  const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
  assert.ok(html.includes(`script-src 'sha256-${hash}'`));
  for (const tag of ['main', 'details', 'summary', 'table', 'caption', 'th scope="row"', 'th scope="col"'])
    assert.ok(html.includes(`<${tag}`), tag);
  const body = text(html);
  assert.match(body, /IMPROVED.*Evidence.*render count/i);
  assert.match(body, /Visible behavior.*same.*2 of 3/i);
  assert.match(body, /Render score.*61.*89.*\+28/);
  assert.match(body, /100.*75.*-25%/);
  assert.match(body, /shift.*-25.*0\.0079/i);
  assert.match(body, /33\.5 ms.*20 ms.*9 MB.*10 MB.*all needed/);
  assert.match(body, /type-title.*81 → 52.*128 → 88/);
  assert.match(body, /TitleRow.*19 → 8.*11 → 7\.5/);
  assert.match(body, /Use more runs\./);
});

test('keeps the performance verdict separate from changed or uncertain behavior', () => {
  const uncertain = [{ step: 'save', kind: 'focus', message: 'Not settled' }];
  const differences = [{ step: 'edit', kind: 'text', message: 'Preview disappeared' }];
  const report = { verdict: 'behavior-changed', perfVerdict: 'improved', behavior: { status: 'changed', differences, uncertain, allowed: false } };
  const body = text(renderHtmlReport(report));
  assert.match(body, /BEHAVIOR-CHANGED.*Performance.*IMPROVED/i);
  assert.match(body, /changed.*not allowed/i);
  assert.match(body, /edit.*text.*Preview disappeared/);
  assert.match(body, /uncertain.*save.*focus.*Not settled/i);
  assert.match(text(renderHtmlReport({ verdict: 'improved', behavior: { ...report.behavior, allowed: true } })), /changed.*allowed by --allow-behavior-change/i);
  assert.match(text(renderHtmlReport({ verdict: 'inconclusive', behavior: { status: 'uncertain', uncertain } })), /Visible behavior.*uncertain.*Not settled/i);
});

test('zero baselines and incomplete older verdicts never imply a percentage gain or a UI check', () => {
  const body = text(renderHtmlReport({ verdict: 'no-change', metrics: [
    { metric: 'inpMs', before: 0, after: 16, deltaPct: 100, status: 'worse?' },
    { metric: 'interactionLoafMs', before: 0, after: 0, deltaPct: 0 },
    { metric: 'interactionRenders', before: NaN, after: Infinity },
  ] }));
  assert.match(body, /NO-CHANGE.*Visible behavior.*skipped/i);
  assert.match(body, /INP.*0 ms.*16 ms.*from zero/i);
  assert.doesNotMatch(body, /100%|undefined|NaN|Infinity|null/);
  assert.match(text(renderHtmlReport({ behavior: { status: 'skipped', reason: 'Missing snapshots' } })), /skipped.*Missing snapshots/i);
});

test('distinguishes timing-only evidence from a score change within the noise', () => {
  const body = text(renderHtmlReport({
    verdict: 'regressed', evidence: 'browser-timings', trustTimings: true,
    renderScore: { before: { score: 75 }, after: { score: 76 }, change: { diff: 1, status: 'noise' } },
  }));
  assert.match(body, /browser timings only.*--trust-timings/i);
  assert.match(body, /75 → 76.*within run-to-run noise/i);
  assert.doesNotMatch(body, /better|\+1 points/);
});

test('route changes remain actionable without including query parameters or fragments', () => {
  const body = text(renderHtmlReport({ verdict: 'behavior-changed',
    behavior: { status: 'changed', differences: [
      { step: 'go', kind: 'url', message: 'URL: /cart?ref=private → /checkout#private' },
    ] } }));
  assert.match(body, /\/cart.*→.*\/checkout/);
  assert.doesNotMatch(body, /private/);
});

test('treats report strings as text and omits paths, session metadata and raw snapshots', () => {
  const label = `</summary><script>alert("x" & 'y')</script>`;
  const html = renderHtmlReport({
    verdict: 'invalid', before: '/Users/private/before.json', after: '/Users/private/after.json',
    codeState: { hash: 'hidden-hash' }, session: 'hidden-id',
    warnings: ['Setup mismatch — verdict refused: scenario file differs (/Users/private/a → C:\\private\\b)',
      'Page errors in a report — verdict refused. Fix or re-measure: hidden-error', 'See /home/private/run or C:\\private\\file', label],
    steps: [{ step: label }], components: [{ name: label }],
    behavior: { status: 'changed', samples: ['hidden-snapshot'], differences: [
      { step: 'open', kind: 'text', message: label },
      { step: 'edit', kind: 'url', message: 'URL: /home → /edit?session=hidden-token' },
    ] },
  });
  assert.doesNotMatch(html.split('<body>')[1], /<script|private|hidden-(?:hash|id|snapshot|token|error)/i);
  assert.ok(html.split('&lt;/summary&gt;&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;').length - 1 >= 4);
});

test('one report owns multiple verdicts and diagnoses without exposing the original input data', () => {
  const diagnosis = {
    source: '/private/hidden.json', react: { version: '18.3.1' },
    renderReport: { score: 38, avoidable: 62, causes: [{ cause: 'parent', renders: 62, pct: 62, meaning: 'Parent rendered' }] },
    findings: [{ fix: 'F7', component: 'Search', location: 'src/Example.jsx:10', impactMs: 50, action: 'Colocate state',
      evidence: 'Raw state: hidden-value', stateHooks: { name: 'hidden-state' } }],
  };
  const html = renderer.renderDashboard([
    { label: 'Original </script><script>hidden()</script>', verdict: { verdict: 'improved' }, before: diagnosis },
    { label: 'Regression', verdict: { verdict: 'regressed' }, after: diagnosis },
    { label: 'First audit', after: diagnosis },
  ]);
  assert.equal(html.match(/<!doctype html>/gi).length, 1);
  assert.equal(html.match(/<script\b/g).length, 1);
  assert.doesNotMatch(html, /hidden\.json|hidden-value|hidden-state|<script>hidden/);
  const body = text(html);
  for (const word of ['Original', 'IMPROVED', 'REGRESSED', 'First audit', '18.3.1', 'Search', 'F7', 'Colocate state', 'src/Example.jsx:10', 'Parent rendered'])
    assert.ok(body.includes(word), word);
});

test('a standalone diagnosis is a measurement, not a comparison or an implied win', () => {
  const body = text(renderer.renderDashboard([{ label: 'Search', after: {
    headline: { interactionRenders: 45, interactionSelfMs: 10.2 }, findings: [],
    renderReport: { score: 66, avoidable: 15, bySteps: [{ step: 'type', renders: 45, avoidable: 15 }] },
  } }]));
  assert.match(body, /45.*10\.2|10\.2.*45/);
  assert.match(body, /type/);
  assert.doesNotMatch(body, /\bIMPROVED\b|NaN|undefined|null/);
});

test('a step diagnosis shows its measured costs and does not disclose an absolute source location', () => {
  const body = text(renderer.renderDashboard([{ label: 'Filter', after: {
    step: 'typing', headline: { renders: 101, selfMs: 98.1, inpMs: 120, loafMs: 22 },
    findings: [{ component: 'Grid', location: '/Users/Example Private/src/Grid.jsx:1' }],
  } }]));
  assert.match(body, /98\.1 ms/);
  assert.match(body, /101/);
  assert.match(body, /22 ms/);
  assert.doesNotMatch(body, /Private|Example/);
});
