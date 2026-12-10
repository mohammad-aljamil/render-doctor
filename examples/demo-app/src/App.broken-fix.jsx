// App.buggy.jsx with a change that makes it faster by breaking it: the kind of "optimization" a
// before/after gate must refuse. selftest.mjs measures it against the buggy app and asserts the
// verdict is BEHAVIOR-CHANGED, not IMPROVED. Only Row differs from App.buggy.jsx.
import { useState, useEffect, useMemo, createContext, memo } from 'react';

const ThemeContext = createContext(null);
ThemeContext.displayName = 'ThemeContext';
const ITEMS = Array.from({ length: 400 }, (_, i) => ({ id: i, label: 'Item ' + i, score: (i * 7919) % 1000 }));
const TAGS = ['react', 'perf', 'hooks', 'memo', 'context', 'lists', 'keys', 'effects', 'inp', 'loaf', 'vite', 'chrome']
  .map((name, id) => ({ id, name }));

function summarize(items, { iterations }) {
  const sorted = [...items].sort((a, b) => a.score - b.score);
  let acc = 0;
  for (let i = 0; i < iterations; i++) acc += Math.sqrt(i % (sorted.length + 1));
  return { min: sorted[0]?.score, max: sorted.at(-1)?.score, acc };
}

// BUG-1: expensive work on every render. BUG-8: it IS wrapped in useMemo, but `options` is a
// new object on every render, so the memo recomputes every time
function Stats({ items }) {
  const options = { iterations: 1000000 };
  const { min, max, acc } = useMemo(() => summarize(items, options), [items, options]);
  return <p id="stats">min={min} max={max} ({acc | 0})</p>;
}

// The "fix": Row never re-renders again. It no longer reads the theme (a constant instead of the
// context) and its memo comparison always says "equal", so the theme toggle stops recoloring the
// rows. Renders drop by 97% and the page shows the wrong colors.
const Row = memo(function Row({ item, style, onSelect }) {
  const theme = { theme: 'light' }; // "optimized": no context subscription (breaks the theme toggle)
  return (
    <li style={{ ...style, color: theme.theme === 'dark' ? '#eee' : '#111' }} onClick={() => onSelect(item.id)}>
      {item.label}
    </li>
  );
}, () => true);

function List({ items, onSelect }) {
  // BUG-9: every mouse move stores a NEW object with the same content, so List and its rows
  // re-render although nothing visible changed
  const [pointer, setPointer] = useState({ inside: false });
  return (
    <ul className={pointer.inside ? 'hot' : undefined} onMouseMove={() => setPointer({ inside: true })} onMouseLeave={() => setPointer({ inside: false })}>
      {items.map((item) => (
        <Row key={item.id} item={item} style={{ padding: 2 }} onSelect={onSelect} />
      ))}
    </ul>
  );
}

function Header() {
  return <h1>Perf demo</h1>; // BUG-4: re-renders with parent, props equal
}

function Tag({ tag }) {
  return <span className="tag">#{tag.name} </span>;
}

function TagList({ tags }) {
  // BUG-5: unstable key — every render throws away and remounts all tags
  return <div id="tags">{tags.map((tag) => <Tag key={Math.random()} tag={tag} />)}</div>;
}

// BUG-6: derived value stored in state and synced in an effect (cascading update)
function QueryInfo({ query }) {
  const [info, setInfo] = useState('');
  useEffect(() => {
    setInfo(`${query.length} chars, ${ITEMS.filter((item) => item.label.includes(query)).length} matches`);
  }, [query]);
  return <p id="info">{info}</p>;
}

// BUG-10: `options` is a new object on every render of the caller, so this effect removes and
// re-adds the resize listener every time
function useWindowWidth(options) {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize, { passive: options.passive });
    return () => window.removeEventListener('resize', onResize);
  }, [options]);
  return width;
}

export default function App() {
  const [query, setQuery] = useState('');
  const [theme, setTheme] = useState('light');
  const [selected, setSelected] = useState(null);
  const width = useWindowWidth({ passive: true });

  // BUG-7: component defined inside a component — a new type every render, so it remounts
  function Footer() {
    return <footer id="footer">selected: {selected ?? 'none'}</footer>;
  }

  return (
    <ThemeContext.Provider value={{ theme, setTheme }}>
      <Header />
      <input id="q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="type" />
      <button id="toggle" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>theme</button>
      <span id="sel">{selected}</span>
      <span id="width">{width}px</span>
      <QueryInfo query={query} />
      <TagList tags={TAGS} />
      <Stats items={ITEMS} />
      <List items={ITEMS} onSelect={(id) => setSelected(id)} />
      <Footer />
    </ThemeContext.Provider>
  );
}
