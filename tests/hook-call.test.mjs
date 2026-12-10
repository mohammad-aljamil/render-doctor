import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHookCall, findDefinition } from '../skills/fix-rerenders/scripts/lib/symbolicate.mjs';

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
  '  const v = useMemo(() => compute(/* [not, deps] */ a), [a, b]);',
  '}',
].join('\n');

test('reads the variable and dependency text of a useMemo call', () => {
  assert.deepEqual(parseHookCall(SRC, 3, 23), {
    code: 'const { min, max } = useMemo(() => summarize(items, options), [items, options]);',
    variable: '{ min, max }', deps: ['items', 'options'] });
});

test('reads deps of a multi-line effect, skipping strings and comments inside the body', () => {
  assert.deepEqual(parseHookCall(SRC, 4, 2).deps, ['options']);
});

test('handles namespaced hooks and commas inside strings and template literals', () => {
  const r = parseHookCall(SRC, 8, 19);
  assert.equal(r.variable, 'cb');
  assert.deepEqual(r.deps, ['select', 'cfg.mode']);
});

test('state hooks have a variable and no deps; block comments in arguments are skipped', () => {
  assert.deepEqual(parseHookCall(SRC, 9, 28), { code: 'const [count, setCount] = useState(0);', variable: '[count, setCount]', deps: null });
  assert.deepEqual(parseHookCall(SRC, 10, 12).deps, ['a', 'b']);
});

test('returns null deps instead of guessing when the call never closes', () => {
  assert.equal(parseHookCall('const x = useMemo(() => {', 1, 10).deps, null);
});

test('findDefinition ignores names that are not plain identifiers instead of throwing', () => {
  assert.equal(findDefinition('memo(Row)'), null);
  assert.equal(findDefinition('C++2'), null);
});

test('reads deps after a trailing comma, a trailing comment or `as const`', () => {
  const src = [
    'useEffect(() => {',
    '  run(options);',
    '}, [options, id], // re-subscribe on change',
    ');',
    'const v = useMemo(() => f(a), [a] as const);',
  ].join('\n');
  assert.deepEqual(parseHookCall(src, 1, 0).deps, ['options', 'id']);
  assert.deepEqual(parseHookCall(src, 5, 10).deps, ['a']);
});

test('a dependency that is a string containing // is kept intact', () => {
  const src = 'const data = useMemo(() => load(url), [url ?? "https://d"]); // cached';
  assert.deepEqual(parseHookCall(src, 1, 13).deps, ['url ?? "https://d"']);
});
