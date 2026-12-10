// `check`: the assertion helper measure.mjs passes to a scenario (playwright-core has no expect).
//
//   export default async function ({ page, step, check }) {
//     await step('toggle-theme');
//     await page.click('#toggle');
//     await check.style('li', 'color', 'rgb(238, 238, 238)');   // waits up to 5 s for it
//     check(await page.locator('li').count() === 400, 'all 400 rows are rendered');
//   }
//
// A failed check fails the run (and the measurement) with the step it happened in. The page checks
// wait for their condition like a Playwright assertion, so they double as "wait until the UI
// shows the result". They run in every run of both measurements, at the same cost on both sides.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const show = (v) => (v instanceof RegExp ? String(v) : JSON.stringify(v));
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const matches = (actual, expected) => (expected instanceof RegExp ? expected.test(actual) : actual === clean(expected));

export function checkFailure(message) {
  const e = new Error(message);
  e.name = 'CheckFailed';
  e.checkFailed = true; // measure.mjs: an assertion of the scenario, not a broken selector
  return e;
}

export function makeCheck(page, { timeout = 5000, interval = 50 } = {}) {
  const check = (ok, message = 'the condition is false') => { if (!ok) throw checkFailure(message); };
  check.equal = (actual, expected, message) => {
    if (Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected)) return;
    throw checkFailure(`${message ? message + ': ' : ''}expected ${show(expected)}, got ${show(actual)}`);
  };
  const first = (target) => (typeof target === 'string' ? page.locator(target) : target).first();
  const label = (target) => (typeof target === 'string' ? target : 'the locator');
  // Reads until the value passes or the time is up; a read that throws (no such element yet) is a miss.
  async function until(read, pass, fail, opts = {}) {
    const deadline = Date.now() + (opts.timeout ?? timeout);
    let last, error = null;
    for (;;) {
      try { last = await read(); error = null; if (pass(last)) return; } catch (e) { error = e; }
      if (Date.now() >= deadline) throw checkFailure(error ? `${fail(undefined)} (${String(error.message || error).split('\n')[0]})` : fail(last));
      await sleep(interval);
    }
  }
  // An element that is not there (yet) is a miss to retry, not an error to wait 30 s for.
  const quick = { timeout: 250 };
  check.text = (target, expected, opts) => until(async () => clean(await first(target).innerText(quick)), (v) => matches(v, expected),
    (v) => `text of ${label(target)}: expected ${show(expected)}, got ${v === undefined ? 'no element' : show(v)}`, opts);
  check.value = (target, expected, opts) => until(() => first(target).inputValue(quick), (v) => (expected instanceof RegExp ? expected.test(v) : v === String(expected)),
    (v) => `value of ${label(target)}: expected ${show(expected)}, got ${v === undefined ? 'no element' : show(v)}`, opts);
  check.visible = (target, opts) => until(() => first(target).isVisible(), Boolean, () => `${label(target)} is not visible`, opts);
  check.hidden = (target, opts) => until(() => first(target).isVisible(), (v) => !v, () => `${label(target)} is still visible`, opts);
  check.count = (target, expected, opts) => until(() => (typeof target === 'string' ? page.locator(target) : target).count(), (v) => v === expected,
    (v) => `count of ${label(target)}: expected ${expected}, got ${v}`, opts);
  // A computed style of the first match: what the user sees, wherever the rule comes from.
  check.style = (target, property, expected, opts) => until(() => first(target).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property, quick),
    (v) => matches(clean(v), expected), (v) => `${property} of ${label(target)}: expected ${show(expected)}, got ${v === undefined ? 'no element' : show(clean(v))}`, opts);
  check.url = (expected, opts) => until(() => { const u = new URL(page.url()); return u.pathname + u.search + u.hash; },
    (v) => (expected instanceof RegExp ? expected.test(v) : v === expected), (v) => `URL: expected ${show(expected)}, got ${show(v)}`, opts);
  return check;
}
