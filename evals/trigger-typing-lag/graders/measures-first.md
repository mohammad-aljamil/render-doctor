---
type: llm
---

PASS if the response commits to measuring the running app first — a reproducible interaction scenario and before/after numbers (renders, render time or INP) — and only then changing code, keeping changes that a re-measurement proves.
FAIL if it proposes or applies memo/useMemo/useCallback (or other optimizations) without first measuring, or if it claims an improvement without before/after measurements.
