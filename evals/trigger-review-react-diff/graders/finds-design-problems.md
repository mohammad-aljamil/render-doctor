---
type: llm
---

PASS if the review identifies at least four of these five problems and gives a concrete fix for each it names: (1) WidgetCard is defined inside Dashboard, so every render remounts every card; (2) `visible` is derived state synced by useEffect + setState (extra render pass; compute it during render); (3) the Provider value is a new object on every render, re-rendering all consumers (memoize it and/or split the fast-changing filter from the stable values); (4) index keys on a filtered list; (5) the filter state lives in Dashboard, so each keystroke re-renders everything, including the Provider's consumers.
FAIL if it finds fewer than four, or recommends blanket React.memo/useCallback as the main fix.
