// The demo app after the fixes the agent is expected to make (one per finding).
// Same features and visible output as App.buggy.jsx; only render behavior changes.
// (The theme wrapper adds one `display: contents` element.)
import { useState, useEffect, useMemo, createContext, useContext, memo } from 'react';

// BUG-3 (F2/F3): only the setter is shared through context; the color is a CSS variable.
const SetThemeContext = createContext(() => {});
SetThemeContext.displayName = 'SetThemeContext';
const SelectedContext = createContext(null);
const SelectContext = createContext(() => {});
const ITEMS = Array.from({ length: 400 }, (_, i) => ({ id: i, label: 'Item ' + i, score: (i * 7919) % 1000 }));
const TAGS = ['react', 'perf', 'hooks', 'memo', 'context', 'lists', 'keys', 'effects', 'inp', 'loaf', 'vite', 'chrome']
  .map((name, id) => ({ id, name }));

function summarize(items, { iterations }) {
  const sorted = [...items].sort((a, b) => a.score - b.score);
  let acc = 0;
  for (let i = 0; i < iterations; i++) acc += Math.sqrt(i % (sorted.length + 1));
  return { min: sorted[0]?.score, max: sorted.at(-1)?.score, acc };
}

// BUG-1 (F5) / BUG-8 (F15): the options never change, so they live at module scope and the
// memo depends only on `items`: it computes once.
const STATS_OPTIONS = { iterations: 1000000 };
function Stats({ items }) {
  const { min, max, acc } = useMemo(() => summarize(items, STATS_OPTIONS), [items]);
  return <p id="stats">min={min} max={max} ({acc | 0})</p>;
}

// BUG-3 (F3): the row color comes from a CSS variable set by ThemeProvider, so rows
// do not subscribe to any theme context and a theme toggle does not re-render 400 rows.
const Row = memo(function Row({ item, style, onSelect }) {
  return (
    <li style={{ ...style, color: 'var(--row-color)' }} onClick={() => onSelect(item.id)}>
      {item.label}
    </li>
  );
});

// BUG-2 (F1): a module-scope style object and a stable callback (the state setter) give
// memo(Row) equal props, so Row bails out whenever List re-renders.
const ROW_STYLE = { padding: 2 };

// BUG-9 (F16): hover is a boolean set on enter/leave, so moving inside the list changes
// nothing and renders nothing.
function List({ items }) {
  const onSelect = useContext(SelectContext); // stable: a state setter never changes
  const [inside, setInside] = useState(false);
  return (
    <ul className={inside ? 'hot' : undefined} onMouseEnter={() => setInside(true)} onMouseLeave={() => setInside(false)}>
      {items.map((item) => (
        <Row key={item.id} item={item} style={ROW_STYLE} onSelect={onSelect} />
      ))}
    </ul>
  );
}

// BUG-4 (F4): fixed by moving state down, not by memo: App no longer owns any state, so
// Header renders once.
function Header() {
  return <h1>Perf demo</h1>;
}

function Tag({ tag }) {
  return <span className="tag">#{tag.name} </span>;
}

// BUG-5 (F12): stable key per tag.
function TagList({ tags }) {
  return <div id="tags">{tags.map((tag) => <Tag key={tag.id} tag={tag} />)}</div>;
}

// BUG-6 (F14): the text is derived during render — no state, no effect, no extra commit.
// No useMemo: QueryInfo renders only when `query` changes and the filter is far below 1 ms.
function QueryInfo({ query }) {
  const matches = ITEMS.filter((item) => item.label.includes(query)).length;
  return <p id="info">{`${query.length} chars, ${matches} matches`}</p>;
}

// BUG-7 (F13): defined at module scope; the selection it closed over comes from context.
function Footer() {
  const selected = useContext(SelectedContext);
  return <footer id="footer">selected: {selected ?? 'none'}</footer>;
}

// BUG-2/BUG-4 root cause (F7): the typed query lives with the components that use it,
// so typing re-renders the input and QueryInfo only. `children` are created by App, so
// they are not re-rendered when the query changes.
function Search({ children }) {
  const [query, setQuery] = useState('');
  return (
    <>
      <input id="q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="type" />
      {children}
      <QueryInfo query={query} />
    </>
  );
}

// Theme state lives here; the rest of the tree is passed as children. The context carries only
// the (stable) setter, so a theme change re-renders ThemeProvider alone and rows recolor via CSS.
function ThemeProvider({ children }) {
  const [theme, setTheme] = useState('light');
  return (
    <SetThemeContext.Provider value={setTheme}>
      <div style={{ display: 'contents', '--row-color': theme === 'dark' ? '#eee' : '#111' }}>{children}</div>
    </SetThemeContext.Provider>
  );
}

function ThemeToggle() {
  const setTheme = useContext(SetThemeContext);
  return <button id="toggle" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>theme</button>;
}

// BUG-10 (F15): the effect depends on the primitive it uses, not on the options object, so
// a caller passing a new object each render does not re-subscribe the listener.
function useWindowWidth({ passive }) {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize, { passive });
    return () => window.removeEventListener('resize', onResize);
  }, [passive]);
  return width;
}

function WidthBadge() {
  const width = useWindowWidth({ passive: true });
  return <span id="width">{width}px</span>;
}

function SelectedSlot() {
  const selected = useContext(SelectedContext);
  return <span id="sel">{selected}</span>;
}

// Selection state (F7) lives in its own provider. The selected id and its setter are separate
// contexts, so List (setter only) does not re-render on selection; only #sel and the footer do.
function SelectionProvider({ children }) {
  const [selected, setSelected] = useState(null);
  return (
    <SelectContext.Provider value={setSelected}>
      <SelectedContext.Provider value={selected}>{children}</SelectedContext.Provider>
    </SelectContext.Provider>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <SelectionProvider>
        <Header />
        <Search>
          <ThemeToggle />
          <SelectedSlot />
          <WidthBadge />
        </Search>
        <TagList tags={TAGS} />
        <Stats items={ITEMS} />
        <List items={ITEMS} />
        <Footer />
      </SelectionProvider>
    </ThemeProvider>
  );
}
