// Child processes for the PR check: a dev server that must be gone when the check ends, however
// it ends, and commands with a time limit.
//
// A start command is rarely the server itself: `npm run dev` is npm → sh → node. Killing the
// child leaves the server running, holding the port for the next measurement (which would then
// measure the wrong code). Every command therefore gets its own process group, and the group is
// what is signalled. On Windows `taskkill /T` walks the tree instead.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';

const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Everything started and not yet confirmed gone. Swept when this process exits for any reason.
const live = new Set();
process.on('exit', () => { for (const child of live) signalTree(child, 'SIGKILL'); });

export function signalTree(child, signal = 'SIGTERM') {
  if (!child?.pid) return;
  try {
    if (WIN) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-child.pid, signal);
  } catch (e) {
    // ESRCH: the group is already gone. Anything else: fall back to the child alone.
    if (e.code !== 'ESRCH') { try { child.kill(signal); } catch { /* already dead */ } }
  }
}

// Whether any process of the child's group is left (the child itself may have exited long ago).
function treeAlive(child) {
  if (!child?.pid) return false;
  if (WIN) return child.exitCode === null && child.signalCode === null;
  try { process.kill(-child.pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// SIGTERM, then SIGKILL after `graceMs`. Resolves when the whole group is gone.
export async function stopTree(child, { graceMs = 5000 } = {}) {
  if (!child?.pid) return;
  for (const [signal, wait] of [['SIGTERM', graceMs], ['SIGKILL', 2000]]) {
    if (!treeAlive(child)) break;
    signalTree(child, signal);
    for (const until = Date.now() + wait; treeAlive(child) && Date.now() < until;) await sleep(50);
  }
  live.delete(child);
}

// Stop everything still running (signal handlers, and the end of a check that threw).
export async function stopAll() { await Promise.all([...live].map((child) => stopTree(child, { graceMs: 2000 }))); }
export const liveCount = () => live.size;

// The last `max` characters of what a command printed: enough to show why it failed.
function tailBuffer(max = 6000) {
  let text = '';
  return { push(chunk) { text = (text + chunk).slice(-max); }, get: () => text };
}

/**
 * Start a command in its own process group. `command` with `shell: true` is a shell line
 * (the user's install and start commands); otherwise `command` + `args` are executed directly.
 * Output goes to `logFile` (when given), to `onOutput` and into a tail kept in memory.
 */
export function start(command, args = [], { cwd, env, shell = false, logFile = null, onOutput = null, capture = false } = {}) {
  const child = spawn(command, args, { cwd, env, shell, detached: !WIN, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  live.add(child);
  const tail = tailBuffer();
  const log = logFile ? createWriteStream(logFile, { flags: 'a' }) : null;
  let stdout = '';
  const take = (stream, isOut) => stream.on('data', (buf) => {
    const s = buf.toString();
    tail.push(s);
    if (capture && isOut) stdout += s;
    log?.write(s);
    onOutput?.(s, isOut);
  });
  take(child.stdout, true); take(child.stderr, false);
  const done = new Promise((res) => {
    let error = null;
    child.once('error', (e) => { error = e; if (!child.pid) { live.delete(child); log?.end(); res({ code: null, signal: null, error }); } });
    child.once('close', (code, signal) => { log?.end(); res({ code, signal, error }); });
  });
  return { child, done, tail: tail.get, stdout: () => stdout };
}

/**
 * Run a command to its end, with a time limit. Never throws: the caller decides what a non-zero
 * exit means. Whatever the command left running in its group is removed afterwards.
 */
export async function run(command, args = [], { timeoutMs = 0, ...opts } = {}) {
  const p = start(command, args, opts);
  let timedOut = false, timer = null;
  if (timeoutMs > 0) timer = setTimeout(() => { timedOut = true; signalTree(p.child, 'SIGTERM'); setTimeout(() => signalTree(p.child, 'SIGKILL'), 3000).unref(); }, timeoutMs);
  const { code, signal, error } = await p.done;
  clearTimeout(timer);
  await stopTree(p.child, { graceMs: 1000 });
  return { code, signal, error, timedOut, tail: p.tail(), stdout: p.stdout() };
}

// Whether something answers HTTP at `url`. A 5xx is "not yet": dev servers answer 500/503 while
// they compile. Redirects and 4xx count: the server is up, and the scenario decides what to open.
export async function answers(url, { timeoutMs = 3000, fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'text/html,*/*' } });
    try { await res.body?.cancel(); } catch { /* nothing to release */ }
    return res.status < 500;
  } catch { return false; }
}

export class ServerError extends Error {
  constructor(message, { tail = '', hint = null } = {}) { super(message); this.name = 'ServerError'; this.tail = tail; this.hint = hint; }
}

/**
 * Start a dev server and wait until `url` answers. Rejects (with the server's last output) when
 * the address is already taken, the command exits first, or `timeoutMs` passes; the process
 * group is gone before it rejects. `stop()` also waits until the address stops answering, so the
 * next server on the same port is never mistaken for this one.
 */
export async function startServer({ command, url, cwd, env, timeoutMs = 120000, logFile = null, pollMs = 500, freeTimeoutMs = 10000 }) {
  // Something already answering here would be measured instead of this side's code.
  for (const until = Date.now() + freeTimeoutMs; await answers(url, { timeoutMs: 1500 });) {
    if (Date.now() >= until) throw new ServerError(`${url} already answers before the start command ran: another server holds this address, and it would be measured instead of this checkout.`,
      { hint: 'Stop the other server, or give the check a port of its own (in both the start command and the URL).' });
    await sleep(250);
  }
  const p = start(command, [], { cwd, env, shell: true, logFile });
  let exited = null;
  p.done.then((r) => { exited = r; });
  const began = Date.now();
  while (!(await answers(url))) {
    if (exited) {
      await stopTree(p.child, { graceMs: 500 });
      throw new ServerError(exited.error ? `The start command could not be run: ${exited.error.message}`
        : `The start command exited (${exited.signal || `code ${exited.code}`}) before ${url} answered.`, { tail: p.tail() });
    }
    if (Date.now() - began > timeoutMs) {
      await stopTree(p.child);
      throw new ServerError(`${url} did not answer within ${Math.round(timeoutMs / 1000)} s of the start command.`,
        { tail: p.tail(), hint: 'Check that the start command serves this URL (host and port), or raise the start timeout.' });
    }
    await sleep(pollMs);
  }
  return {
    child: p.child, pid: p.child.pid, tail: p.tail, readyMs: Date.now() - began,
    exited: () => exited,
    async stop() {
      await stopTree(p.child);
      for (const until = Date.now() + freeTimeoutMs; Date.now() < until && await answers(url, { timeoutMs: 1000 });) await sleep(200);
    },
  };
}
