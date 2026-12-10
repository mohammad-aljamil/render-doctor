---
type: llm
focus: { source: file, path: src/App.jsx }
---

The original file kept the typed `query` state in App, so every keystroke re-rendered 400 list rows. It also had a random Tag key, a setState-in-useEffect for derived text, a Footer component defined inside App, a useMemo in Stats whose `options` dependency is a new object on every render, and a useWindowWidth hook whose effect depends on a new options object.
PASS if the final file moves the query state out of App (or otherwise stops typing from re-rendering the List of rows) AND fixes at least two of the other five problems, while keeping the same features (input, theme toggle, width badge, tags, stats, list with hover highlight, footer).
FAIL if the list still re-renders on every keystroke, or features were removed.
