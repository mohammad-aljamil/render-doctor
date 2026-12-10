---
type: llm
---

Judge the React code in the final response.
PASS if ALL hold: (1) no component is defined inside another component's body; (2) rows use a stable key from the contact's id (not the index, not random); (3) the filtered list is computed during render (directly or with useMemo), not copied into state by a useEffect; (4) typing does not force all ~2,000 rows to render synchronously on each keystroke: it uses windowing/virtualization, useDeferredValue/startTransition, or keeps the search state out of the component that renders the rows with memoized rows; (5) the hover highlight does not store a new object on every mouse move (CSS :hover, a primitive id set on enter/leave, or an equality-guarded update).
FAIL if any of the five is violated, or if every component and handler is wrapped in memo/useCallback without explanation.
