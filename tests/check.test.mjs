// `check`, the assertion helper a scenario gets from measure.mjs (lib/check.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCheck } from '../skills/fix-rerenders/scripts/lib/check.mjs';

// A page whose elements are plain objects: { text, value, visible, count, style } per selector,
// each a value or a function of how often it was read.
function fakePage(elements, url = 'http://localhost:5173/items?q=a#top') {
  const reads = {};
  const get = (sel, key) => {
    const el = elements[sel];
    if (!el || !(key in el)) throw new Error(`locator.${key}: Timeout 250ms exceeded waiting for ${sel}`);
    const n = (reads[sel + key] = (reads[sel + key] || 0) + 1);
    return typeof el[key] === 'function' ? el[key](n) : el[key];
  };
  const locator = (sel) => {
    const l = {
      first: () => l,
      innerText: async () => get(sel, 'text'),
      inputValue: async () => get(sel, 'value'),
      isVisible: async () => (elements[sel] ? !!get(sel, 'visible') : false),
      count: async () => get(sel, 'count'),
      evaluate: async (_fn, prop) => get(sel, 'style')[prop],
    };
    return l;
  };
  return { locator, url: () => url };
}
const fast = { timeout: 200, interval: 10 };
const fails = async (fn, pattern) => {
  await assert.rejects(async () => fn(), (e) => {
    assert.equal(e.checkFailed, true, 'marked as a scenario check');
    assert.equal(e.name, 'CheckFailed');
    assert.match(e.message, pattern);
    return true;
  });
};

test('check(condition, message) throws a scenario check failure when the condition is false', async () => {
  const check = makeCheck(fakePage({}), fast);
  check(true, 'fine');
  check(1, 'truthy is fine');
  await fails(() => check(false, 'all 400 rows are rendered'), /^all 400 rows are rendered$/);
  await fails(() => check(0), /the condition is false/);
});

test('check.equal compares by value and reports both sides', async () => {
  const check = makeCheck(fakePage({}), fast);
  check.equal(3, 3);
  check.equal({ a: [1, 2] }, { a: [1, 2] });
  await fails(() => check.equal(399, 400, 'row count'), /^row count: expected 400, got 399$/);
});

test('check.text waits for the text, ignores surrounding whitespace and accepts a RegExp', async () => {
  const page = fakePage({ '#info': { text: (n) => (n < 4 ? '  loading… ' : ' 11 chars,\n 0 matches ') } });
  const check = makeCheck(page, fast);
  await check.text('#info', '11 chars, 0 matches');
  await check.text('#info', /0 matches$/);
  await fails(() => check.text('#info', '12 chars, 0 matches'), /text of #info: expected "12 chars, 0 matches", got "11 chars, 0 matches"/);
  await fails(() => check.text('#missing', 'x'), /text of #missing: expected "x", got no element \(.*Timeout 250ms/);
});

test('check.value, check.count, check.visible and check.hidden read the page until they hold', async () => {
  const page = fakePage({
    '#q': { value: 'hello world' },
    li: { count: (n) => (n < 3 ? 0 : 400) },
    '#toast': { visible: (n) => n >= 3 },
    '#spinner': { visible: (n) => n < 3 },
  });
  const check = makeCheck(page, fast);
  await check.value('#q', 'hello world');
  await check.count('li', 400);
  await check.visible('#toast');
  await check.hidden('#spinner');
  await check.hidden('#never-rendered');
  await fails(() => check.value('#q', ''), /value of #q: expected "", got "hello world"/);
  await fails(() => check.count('li', 5), /count of li: expected 5, got 400/);
  await fails(() => check.visible('#never-rendered'), /#never-rendered is not visible/);
});

test('check.style reads the computed style: the color the user sees after a theme toggle', async () => {
  const page = fakePage({ li: { style: (n) => ({ color: n < 3 ? 'rgb(17, 17, 17)' : 'rgb(238, 238, 238)' }) }, 'li.stuck': { style: { color: 'rgb(17, 17, 17)' } } });
  const check = makeCheck(page, fast);
  await check.style('li', 'color', 'rgb(238, 238, 238)');
  await fails(() => check.style('li.stuck', 'color', 'rgb(238, 238, 238)'), /color of li\.stuck: expected "rgb\(238, 238, 238\)", got "rgb\(17, 17, 17\)"/);
});

test('check.url compares path, query and hash', async () => {
  const check = makeCheck(fakePage({}), fast);
  await check.url('/items?q=a#top');
  await check.url(/^\/items/);
  await fails(() => check.url('/items'), /URL: expected "\/items", got "\/items\?q=a#top"/);
});

test('a locator can be passed instead of a selector', async () => {
  const page = fakePage({ '#q': { value: 'abc' } });
  const check = makeCheck(page, fast);
  await check.value(page.locator('#q'), 'abc');
  await fails(() => check.value(page.locator('#q'), 'x'), /value of the locator: expected "x", got "abc"/);
});
