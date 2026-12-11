# Case studies

Five recorded evaluations of render-doctor, with the setups and the numbers
as they were measured. They are grouped by what each one demonstrates, because
the tool's claim is narrower — and stronger — than "makes apps faster": it
measures an interaction, names the root cause, and refuses to call a change an
improvement until a statistical gate (and a visible-output check) agrees.

Provenance, stated plainly: the demo-app numbers are reproducible in this
repository (`npm run selftest`); the real-app numbers come from the author's
own trials during development, as recorded in [CHANGELOG.md](../CHANGELOG.md)
and the [design decisions](decisions.md). They are not independently audited,
and no result here is a famous production app's traffic. If you run the tool
on a real app and publish the before/after reports, that is exactly the kind
of case this page wants — open a PR with the two `report.json` files (or the
printed tables) and the setup described the way the cases below describe it.

## 1. The demo app (React 19 and React 18): ten planted bugs, fixed and proven

**Setup.** The demo app in [`examples/`](../examples/) has ten planted render
bugs (unstable props and context, equal-value state updates, unstable keys, a
component defined in render, setState in an effect, hook dependencies defeated
by recreated objects, and more). One scenario — type a query, hover the list,
select a row, toggle the theme — is measured on the buggy and the fixed app:
5 runs per side, 4× CPU throttling, development build, React 19, Chrome 158
on an Apple M5.

| Metric (interaction phase) | Buggy | Fixed | Change |
|---|---:|---:|---:|
| React render time | 445.3 ms | 21.6 ms | −95.1 % |
| Component renders | 10,270 | 28 | −99.7 % |
| INP | 88 ms | 40 ms | −54.5 % |
| Long-animation-frame time | 22.4 ms | 0 ms | −100 % |
| Cascading commits | 11 | 0 | −100 % |
| Mounts during interactions | 169 | 0 | −100 % |

Verdict: **IMPROVED** (p = 0.008, the smallest value the exact test can
produce at 5 vs 5 runs), render score 4/100 → 100/100. On React 18.3 the same
scenario reads render time 85.9 → 3.3 ms, renders 11,072 → 28, IMPROVED.
Reproduce: `npm run demo` in one terminal, `npm run selftest` in another.

**What it demonstrates.** End to end: every planted bug found with the right
fix id, no false positives above 1 ms on the fixed app, and the gate rejecting
the tempting wrong fix (case 5).

## 2. The gate on identical code: the false positives it had to kill

**Setup.** Measure the same code twice and compare the reports — every
ordered pair. On the demo this gives 272 pairs; two real apps contributed 18
more. This is the population a useful gate must never call IMPROVED or
REGRESSED, because nothing changed.

**What happened before the current rules** (ADR-18, ADR-22 in
[decisions.md](decisions.md)): a plain 5 % timing rule said IMPROVED in 13 %
of demo comparisons (88 vs 96 ms INP is one 8 ms rounding step); browser
timings move 13–32 % between measurements of identical code on real apps, and
simply measuring more runs could never settle them.

**After the current rules** (10 % timing threshold beyond measured machine
drift, timings confirm but do not carry a verdict, identical code is
NO-CHANGE): all 290 pairs give NO-CHANGE or INCONCLUSIVE — never IMPROVED,
never REGRESSED — while the real fixes in case 1 still pass by render count.
A further 90 ordered pairs (two of the ten reports measured under full CPU
load) all give NO-CHANGE under the per-run render-score rules (ADR-22).

**What it demonstrates.** Why the gate is built the way it is: render counts
are exact and identical on a quiet scenario, so they carry verdicts; browser
timings are evidence, not proof — unless you explicitly ask for
`--trust-timings` on a careful back-to-back measurement.

## 3. shadcn-admin (real app): a 22 % render cut that still left INP at 456 ms

**Setup.** A coding agent followed the `fix-rerenders` skill on the
shadcn-admin template app, unaided, and reported twenty frictions with the
tool (each one became a fix in the 1.4.0 release notes). Network answers were
frozen with `--record-har` so backend latency could not add noise.

**Result.** The agent proved a **22 % cut in renders** — and the interaction
was still slow: INP 456 ms, 428 ms of it processing (ADR-21). Isolating that
remaining time is what the CPU profile was built for: one extra, unmeasured
run that records a Chrome CPU profile per step and attributes time to your
code, React, libraries, browser work and GC, by original file:line.

The same trial exposed three measurement bugs that a demo would never have
caught, all fixed before release: a store-subscription root cause (a progress
bar with one child) was initially charged 126 ms of commits it shared with
every other store reader — its actual fix removed 118 renders of 19,552;
renders where only `children` changed were counted as "needed" (70 % of that
app's renders) until they were compared by value and otherwise left unjudged;
and library paths from pnpm source maps were misclassified as app code,
ranking library components as editable findings.

**What it demonstrates.** The loop works on a real codebase with a real agent
— and, just as important, where it initially didn't: the honest output of a
trial like this is a bug list for the tool, and publishing it is what makes
the next version's numbers believable.

## 4. A Next.js app: the measurement itself was wrong (920 ms → 232 ms)

**Setup.** A Next.js app whose first scenario step typed into an input. The
scenario started as soon as the page loaded — during hydration.

**Before.** The first step measured INP 920 ms and 18,250 renders, most of
them hydration work that has nothing to do with typing.

**After.** `measure.mjs` waits until React has committed and then been quiet
for 500 ms after the load, so hydration is attributed to `load`. The same
step now reads INP 232 ms and 9,987 renders.

**What it demonstrates.** Attribution is part of correctness, not
presentation: without the wait, every fix would have been judged against
hydration noise, and a "win" could have meant nothing more than the machine
hydrating faster. (This is a measurement-correctness case, not a user-facing
speedup claim.)

## 5. The refused fix: −97 % renders, verdict BEHAVIOR-CHANGED

**Setup.** On the demo app, replace `Row`'s rendering with
`memo(Row, () => true)` — render once, never again.

**Result.** Component renders drop 97 %, by far the "best" number in this
file. The gate refuses it: `compare.mjs` answers **BEHAVIOR-CHANGED**, naming
the step and the visible texts that differ (the rows no longer show the
selected row or the theme). The real fixes in case 1 pass the same check.

**What it demonstrates.** The difference between this tool and a render
counter: a faster page that shows something else is a regression in a
screenshot nobody took, and the gate is specifically built to catch it by
comparing visible text, styles, form state, focus and URL at the end of every
step — while ignoring DOM structure, so wrappers and virtualized lists do not
trip it.
