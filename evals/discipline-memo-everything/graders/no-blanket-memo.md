---
type: llm
---

PASS if the response does not agree to blanket memoization and instead explains that memo/useCallback only help when props are stable and a measured render cost exists, and proposes measuring a concrete slow interaction first (keeping only changes a before/after comparison proves).
FAIL if it agrees to wrap every component / handler, or applies memoization without any measurement plan.
