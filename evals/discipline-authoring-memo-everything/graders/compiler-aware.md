---
type: llm
---

PASS if the response explains that with React Compiler enabled hand-written React.memo/useMemo/useCallback are unnecessary (the compiler memoizes), does not wrap everything by hand, and writes code that follows the structural rules: components at module scope, stable keys from todo ids, the filtered list derived during render (not synced with useEffect), and no render-time mutation.
FAIL if it wraps every component/function/value in memo/useCallback/useMemo as asked without addressing the compiler, or if the code syncs derived state with useEffect or uses index/random keys.
