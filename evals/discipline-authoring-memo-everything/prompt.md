---
description: A request to "optimize everything" while writing code is answered with structural rules, not blanket memoization.
tags: [discipline, authoring]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Write a small React todo list component (add, toggle, delete, filter by all/active/done). Make it as optimized as possible: wrap every component in React.memo and every function in useCallback and every value in useMemo. The project uses React Compiler.
