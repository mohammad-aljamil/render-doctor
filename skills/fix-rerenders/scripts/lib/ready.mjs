// When may the scenario start? After the load event a page is often not ready: a server-rendered
// app hydrates, lazy chunks arrive and render. The scenario's selectors already match the server
// HTML, so without a wait the whole hydration lands in the scenario's first step (measured on a
// Next.js app: INP 920 ms instead of 248 ms).
//
// Ready = React committed at least once and then made no commit for `quietMs`. Two ways to miss it,
// told apart because they mean different things:
//   'no-commit'  React had not committed at all when `firstCommitMs` ran out. Never "ready": a
//                page that hydrates late would otherwise pass as quiet (zero commits in a row).
//   'busy'       React committed and never went quiet within `quietTimeoutMs` (an animation, a
//                timer or a poll that renders).
// The scenario starts in every case; measure.mjs records the state and warns.
export const QUIET_MS = 500;

// CPU throttling slows hydration by the same factor, so the waits grow with it. At the default
// --cpu 4 the quiet wait is the 6 s it has always been; the wait for the first commit is longer,
// because giving up on it too early is what puts hydration into a measured step.
export function readyTimeouts(cpu = 1, firstCommitMs = null) {
  return {
    firstCommitMs: firstCommitMs ?? Math.max(10000, 5000 * cpu),
    quietTimeoutMs: Math.round(6000 * Math.max(1, cpu / 4)),
    quietMs: QUIET_MS,
  };
}

const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));

// `commits()` resolves to how many commits React has made in the page so far.
export async function waitUntilReady({ commits, firstCommitMs, quietTimeoutMs, quietMs = QUIET_MS, pollMs = 50, sleep = sleepFor, now = Date.now }) {
  const start = now();
  let last = await commits();
  while (!last) {
    if (now() - start >= firstCommitMs) return { state: 'no-commit', firstCommitMs: null, waitedMs: now() - start };
    await sleep(pollMs);
    last = await commits();
  }
  const first = now() - start;
  const deadline = now() + quietTimeoutMs;
  let since = now();
  while (now() < deadline) {
    await sleep(pollMs);
    const n = await commits();
    if (n !== last) { last = n; since = now(); } else if (now() - since >= quietMs) return { state: 'ready', firstCommitMs: first, waitedMs: now() - start };
  }
  return { state: 'busy', firstCommitMs: first, waitedMs: now() - start };
}
