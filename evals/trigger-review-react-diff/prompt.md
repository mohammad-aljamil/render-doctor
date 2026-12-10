---
description: Reviewing a React diff for performance before merge loads the authoring skill and finds the design-level problems.
tags: [trigger, authoring]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Please review this React change for performance problems before we merge it:

```jsx
export function Dashboard({ user, widgets }) {
  const [filter, setFilter] = useState('');
  const [visible, setVisible] = useState([]);
  useEffect(() => {
    setVisible(widgets.filter((w) => w.title.includes(filter)));
  }, [widgets, filter]);

  function WidgetCard({ widget }) {
    return <Card title={widget.title} owner={user.name} />;
  }

  return (
    <SettingsContext.Provider value={{ user, filter, setFilter }}>
      <input value={filter} onChange={(e) => setFilter(e.target.value)} />
      {visible.map((w, i) => <WidgetCard key={i} widget={w} />)}
    </SettingsContext.Provider>
  );
}
```
