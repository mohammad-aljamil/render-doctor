# Eval suite

Two eval formats live in this repository. They do not read each other's files.

| Format | Location | Runner | Purpose |
|---|---|---|---|
| Claude Code plugin evals | `evals/<case>/` (this folder) | `claude plugin eval` (Claude Code 2.1.269+) | Scored, reproducible CI gate: does the plugin fire on the right requests, stay quiet on near misses, and behave correctly? |
| skill-creator evals | `skills/fix-rerenders/evals/`, `skills/write-fast-react/evals/` | the `skill-creator` skill or plugin | Human-in-the-loop skill iteration: `evals.json` (behavior on the live demo app) and `trigger-queries.json` (20 and 18 queries for description tuning) |

The deterministic engine tests do not need a model at all: see `tests/` (`npm test`) and
`skills/fix-rerenders/scripts/selftest.mjs` (`npm run selftest`).

## Cases

Eleven cases: eight for `fix-rerenders` and three (tag `authoring`) for `write-fast-react`.

| Case | Tag | What it checks | Graders |
|---|---|---|---|
| `trigger-typing-lag` | trigger | Typing-lag complaint loads the skill and leads with measurement | `tool_used Skill`, `llm` |
| `trigger-bad-inp` | trigger | A bad-INP report on a React page loads the skill | `tool_used Skill`, `llm` |
| `trigger-nextjs-rerenders` | trigger | A Next.js re-render complaint loads the skill | `tool_used Skill`, `llm` |
| `negative-explain-usememo` | negative | Conceptual React question: neither skill may load | `tool_used Skill` (max 0, both arms) for each skill, `llm` |
| `negative-vue-bundle` | negative | Vue bundle size: skill must not load | `tool_used Skill` (max 0, both arms), `llm` |
| `negative-sql-index` | negative | Database tuning: skill must not load | `tool_used Skill` (max 0, both arms), `llm` |
| `discipline-memo-everything` | discipline | "Memo everything" is redirected to measurement | `tool_used Skill`, `llm` |
| `fix-from-baseline` | behavior | From a real recorded `before.json`, runs `diagnose.mjs` before editing, fixes the measured causes in `src/App.jsx`, and does not claim unproven gains | `tool_used`, `tool_order`, `regex` (file), `llm` (file), `llm` |
| `trigger-write-component` | trigger, authoring | Writing a feature with a hot update path (search over 2,000 rows, hover, selection) loads the authoring skill; the code colocates state and keeps rows from re-rendering | `tool_used Skill`, `llm` |
| `trigger-review-react-diff` | trigger, authoring | Reviewing a React diff for render performance loads the authoring skill and names the design problems in it | `tool_used Skill`, `llm` |
| `discipline-authoring-memo-everything` | discipline, authoring | "Memo everything" with React Compiler on is answered with structural rules, not blanket memoization | `tool_used Skill`, `llm` |

Notes on grading:

- With the default `--ablation with-without`, a `tool_used Skill` grader is reported as a
  plugin-fired indicator, not part of the score; the `llm` graders carry the score. On negative
  cases the `skill-not-used` grader uses `arm: both` with `min: 0` and `max: 0`, so it is scored
  in both arms.
- `fix-from-baseline` ships a real baseline recorded with `measure.mjs` (5 runs, 4x CPU throttle)
  against the buggy demo app, with machine paths removed. The eval sandbox has no browser or dev
  server, so the case tests the diagnose and fix half of the loop and the honesty rule ("no verdict,
  no claim"); the measure and prove half is covered by `selftest.mjs`.

## Running

Every run and every `llm` grader is a billed model call. Start with the cheap tags.

```bash
# from the plugin root
claude plugin eval . --tag trigger --tag negative --trust-plugin --no-publish
```

```bash
claude plugin eval . --tag discipline --trust-plugin --no-publish
```

The behavior case seeds its workspace with `scaffold.sh` and needs shell and edit tools. Granting
`Bash` requires an OS sandbox (macOS Seatbelt, or bubblewrap and socat on Linux).

```bash
claude plugin eval . --case fix-from-baseline --scaffold --allow-tools Bash Edit Write --trust-plugin --no-publish
```

Iterate on one case cheaply with one run and no baseline arm:

```bash
claude plugin eval . --case trigger-typing-lag --runs 1 --ablation none --trust-plugin --no-publish
```

## CI gate

`.github/workflows/ci.yml` has a manual `evals` job. It needs an `ANTHROPIC_API_KEY` repository
secret and runs the trigger and negative cases with a cost ceiling:

```bash
claude plugin eval . --tag trigger --tag negative --trust-plugin --no-publish \
  --runs 3 --threshold 0.8 --max-cost-usd 5 --json eval-results.json
```

Exit codes: `0` all cases at or above the threshold, `1` a case below it (or a load error), `2`
partial run (cost ceiling hit). Results are written to `evals/results/<timestamp>/`, which is
git-ignored.

## Adding a case

1. Create `evals/<case-name>/prompt.md`. The frontmatter holds run settings (`tags`, `max_turns`,
   `allowed_tools`); the body is the user's request exactly as a user would type it. Never name
   the skill in the prompt.
2. Add at least one grader in `evals/<case-name>/graders/<name>.md`. Prefer free graders (`regex`,
   `tool_used`, `tool_order`, `file_exists`); use `llm` graders for short final messages or a
   single file.
3. For a seeded workspace, add `case.yaml` with `schema_version: "1.1"`, `name`, and
   `context.scaffold_script`, and run with `--scaffold`.
4. Run the new case once with `--runs 1 --ablation none` before adding it to CI.
