#!/usr/bin/env node
// Inspect a React project before measuring: React version, framework, dev command and
// URL, running local servers, monorepo workspaces, React Compiler, lint/type/test
// scripts, package manager and git state.
//   node detect-env.mjs [--cwd <project>] [--json] [--no-probe]
// Reads files only (plus `git status` and a fast localhost HTTP HEAD probe unless
// --no-probe); it never installs or starts anything.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';

const argv = process.argv.slice(2);
const cwd = resolve(argv.includes('--cwd') ? argv[argv.indexOf('--cwd') + 1] : process.cwd());
const noProbe = argv.includes('--no-probe');
const pkgPath = join(cwd, 'package.json');
if (!existsSync(pkgPath)) { console.error(`No package.json in ${cwd}. Run from the React app's package (in a monorepo: the app workspace).`); process.exit(2); }

let pkg;
try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')); } catch (e) { console.error(`package.json is not valid JSON: ${e.message}`); process.exit(2); }
const readAt = (dir, p) => { try { return readFileSync(join(dir, p), 'utf8'); } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const read = (p) => readAt(cwd, p);
const allDeps = (p) => ({ ...p.peerDependencies, ...p.devDependencies, ...p.dependencies });
const deps = allDeps(pkg);
const scripts = pkg.scripts || {};
const notes = [];

// ---------- ancestor monorepo / lockfile / hoisted deps ----------
const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'], ['bun.lock', 'bun'], ['package-lock.json', 'npm'],
];
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const FENCES = new Set([homedir(), tmpdir(), '/tmp', '/var/tmp'].map(real));
const ancestors = [];
for (let d = real(cwd); !FENCES.has(d); d = dirname(d)) {
  ancestors.push(d);
  const parent = dirname(d);
  if (parent === d || existsSync(join(d, '.git'))) break;
}
if (!ancestors.length) ancestors.push(cwd);
const installed = (name) => {
  for (const d of ancestors) {
    const p = readJson(join(d, 'node_modules', name, 'package.json'));
    if (p && p.version) return p.version;
  }
  return null;
};
let packageManager = 'unknown';
for (const d of ancestors) {
  const hit = LOCKFILES.find(([f]) => existsSync(join(d, f)));
  if (hit) { packageManager = hit[1]; break; }
}
const monorepoRoot = ancestors.find((d) => {
  if (existsSync(join(d, 'pnpm-workspace.yaml'))) return true;
  const p = readJson(join(d, 'package.json'));
  return Boolean(p && p.workspaces);
}) || null;
const rootPkg = monorepoRoot && monorepoRoot !== ancestors[0] ? readJson(join(monorepoRoot, 'package.json')) : null;
const rootDeps = rootPkg ? allDeps(rootPkg) : {};

// ---------- framework and dev server ----------
const FRAMEWORKS = [ // first match wins; port = default dev port
  ['next', 'next', 3000], ['@remix-run/dev', 'remix', 5173], ['@react-router/dev', 'react-router', 5173],
  ['gatsby', 'gatsby', 8000], ['expo', 'expo', 8081], ['astro', 'astro', 4321], ['@rsbuild/core', 'rsbuild', 3000],
  ['vite', 'vite', 5173], ['@craco/craco', 'craco', 3000], ['react-app-rewired', 'react-app-rewired', 3000],
  ['react-scripts', 'react-scripts', 3000], ['@rspack/cli', 'rspack', 8080], ['@rspack/core', 'rspack', 8080],
  ['parcel', 'parcel', 1234], ['webpack-dev-server', 'webpack', 8080], ['webpack', 'webpack', 8080],
];
const CONFIG_FRAMEWORKS = [
  [/^next\.config\.[cm]?[jt]s$/, 'next', 3000],
  [/^vite\.config\.[cm]?[jt]s$/, 'vite', 5173],
  [/^webpack\.config\.[cm]?[jt]s$/, 'webpack', 8080],
  [/^rsbuild\.config\.[cm]?[jt]s$/, 'rsbuild', 3000],
  [/^craco\.config\.[cm]?[jt]s$/, 'craco', 3000],
  [/^rspack\.config\.[cm]?[jt]s$/, 'rspack', 8080],
  [/^remix\.config\.[cm]?[jt]s$/, 'remix', 5173],
  [/^react-router\.config\.[cm]?[jt]s$/, 'react-router', 5173],
  [/^gatsby-config\.[cm]?[jt]s$/, 'gatsby', 8000],
  [/^astro\.config\.[cm]?[jt]s$/, 'astro', 4321],
];
// ---------- what the dev script really runs ----------
// The dev script is the truth about how the app is served; dependencies are not: a Create React
// App or webpack project that has `vite` installed for Vitest or Storybook was reported as a
// Vite app on port 5173. So the script is read first, through its wrappers, and dependencies
// only decide when it names no known tool.
//
// Executables that start a dev server, with the framework and its default port.
const TOOLS = {
  next: ['next', 3000], remix: ['remix', 3000], 'react-router': ['react-router', 5173], gatsby: ['gatsby', 8000],
  expo: ['expo', 8081], astro: ['astro', 4321], rsbuild: ['rsbuild', 3000], craco: ['craco', 3000],
  'react-app-rewired': ['react-app-rewired', 3000], 'react-scripts': ['react-scripts', 3000], rspack: ['rspack', 8080],
  parcel: ['parcel', 1234], webpack: ['webpack', 8080], 'webpack-dev-server': ['webpack', 8080], vite: ['vite', 5173],
};
// Executables that are not the app's dev server, whatever follows them ("storybook dev
// --builder vite", "vitest --ui"): the rest of the command says nothing about the app.
const NOT_THE_APP = new Set(['storybook', 'start-storybook', 'sb', 'vitest', 'jest', 'tsc', 'eslint', 'prettier', 'playwright', 'cypress',
  'tsup', 'rollup', 'esbuild', 'electron', 'docker', 'docker-compose', 'echo', 'rm', 'rimraf', 'cp', 'mkdir', 'wait-on', 'open', 'json-server', 'prisma']);
// Runners that start a script of another package: the answer is in that package.
const DELEGATES = new Set(['turbo', 'nx', 'lerna', 'rush', 'moon', 'wireit', 'make', 'just', 'task']);
const PACKAGE_MANAGERS = new Set(['npm', 'yarn', 'pnpm', 'bun']);
const SCRIPT_RUNNERS = new Set(['run-p', 'run-s', 'npm-run-all', 'npm-run-all2']);
const tokens = (cmd) => [...String(cmd).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => ({ text: m[1] ?? m[2] ?? m[3], quoted: m[3] === undefined }));
const basenameOf = (t) => t.split(/[\\/]/).pop().replace(/\.(?:[cm]?js|cmd|exe)$/, '');
const globToRe = (g) => new RegExp('^' + g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*') + '$');

// Every dev-server tool a script ends up running, in order: [{ tool, text }], where `text` is
// the command it is in plus the commands that led to it (for PORT= and --port).
// `delegated` is set on the result when a part of it runs in another package.
function toolsOf(scripts, command, seen = new Set(), outer = '') {
  const hits = [];
  const sub = (list) => { if (list.delegated) hits.delegated = true; hits.push(...list); };
  const runScript = (name, text) => {
    if (!scripts[name] || seen.has(name)) return;
    sub(toolsOf(scripts, scripts[name], new Set([...seen, name]), `${text} ${outer}`));
  };
  for (const segment of String(command || '').split(/\s*(?:&&|\|\||;|\||&)\s*/).filter(Boolean)) {
    const toks = tokens(segment);
    const text = `${segment} ${outer}`;
    for (let i = 0; i < toks.length && i < 12; i++) {
      const t = toks[i];
      if (t.quoted) { sub(toolsOf(scripts, t.text, seen, text)); continue; } // sh -c "…", concurrently "…"
      if (/^[A-Za-z_]\w*=/.test(t.text) || t.text.startsWith('-')) continue; // FOO=bar, options
      const exe = basenameOf(t.text);
      // A file that node, tsx or sh runs (a custom server, an ejected "scripts/start.js"): what
      // follows are its own arguments, not a tool.
      if (/\.(?:[cm]?[jt]sx?|sh)$/.test(t.text) && !TOOLS[exe]) break;
      const rest = toks.slice(i + 1);
      const words = rest.filter((x) => !x.quoted && !x.text.startsWith('-')).map((x) => x.text);
      if (TOOLS[exe]) { hits.push({ tool: exe, args: rest.map((x) => x.text), text }); break; }
      if (NOT_THE_APP.has(exe)) break;
      if (DELEGATES.has(exe)) { hits.delegated = true; break; }
      if (PACKAGE_MANAGERS.has(exe)) {
        // Another package's script: pnpm --filter, pnpm -r, yarn workspace(s), npm -w / --workspace(s).
        if (rest.some((x) => /^(?:--filter(?:=|$)|-F$|-r$|--recursive$|-w$|--workspaces?(?:=|$)|-C$|--cwd(?:=|$)|--prefix(?:=|$))/.test(x.text)) || /^workspaces?$/.test(words[0] || '')) { hits.delegated = true; break; }
        if (['exec', 'dlx', 'x'].includes(words[0])) continue; // "pnpm exec vite": the tool follows
        const name = ['run', 'run-script'].includes(words[0]) ? words[1] : words[0];
        if (name) runScript(name, text);
        break;
      }
      if (SCRIPT_RUNNERS.has(exe)) { // run-p dev:* / npm-run-all --parallel api web
        for (const w of words) for (const name of Object.keys(scripts)) if (globToRe(w).test(name)) runScript(name, text);
        break;
      }
      if (exe === 'concurrently') { // quoted commands, or npm:dev:* shorthands
        for (const x of rest) {
          const short = !x.quoted && x.text.match(/^(?:npm|yarn|pnpm|bun):(.+)$/);
          if (short) { for (const name of Object.keys(scripts)) if (globToRe(short[1]).test(name)) runScript(name, text); } else if (x.quoted) {
            const inner = x.text.match(/^(?:npm|yarn|pnpm|bun):(.+)$/);
            if (inner) { for (const name of Object.keys(scripts)) if (globToRe(inner[1]).test(name)) runScript(name, text); } else sub(toolsOf(scripts, x.text, seen, text));
          }
        }
        break;
      }
      // Anything else is a wrapper (cross-env, dotenv -e x --, env-cmd, npx, node, sst dev, doppler run --): the tool follows.
    }
  }
  return hits;
}
const PORT_IN_COMMAND = /(?:--port[ =]|(?:^|\s)-p[ =]?|\b(?:PORT|VITE_PORT|DEV_PORT)=)(\d{2,5})\b/;

const configOf = (framework, files, dir) => CONFIG_FRAMEWORKS.some(([re, fw]) => fw === framework && files.some((f) => re.test(f)))
  || (framework === 'webpack' && existsSync(join(dir, 'config', 'webpack.config.js'))); // an ejected Create React App

function detectBundler(dir, dirDeps, dirScripts, fallbackDeps = {}) {
  const files = existsSync(dir) ? readdirSync(dir) : [];
  // The first of dev/start/serve/develop that runs a dev server ("dev": "storybook dev" next to
  // "start": "react-scripts start" is not how the app starts), else the first that exists.
  const candidates = ['dev', 'start', 'serve', 'develop'].filter((s) => dirScripts[s]);
  const ran = Object.fromEntries(candidates.map((s) => [s, toolsOf(dirScripts, dirScripts[s], new Set([s]))]));
  const devName = candidates.find((s) => ran[s].length) || candidates[0] || null;
  const devCommand = devName ? dirScripts[devName] : null;
  const hit = devName ? ran[devName][0] || null : null;
  const delegated = Boolean(devName && !hit && ran[devName].delegated);

  let framework = null, defaultPort = null, source = null;
  if (hit) {
    [framework, defaultPort] = TOOLS[hit.tool];
    source = 'script';
    // The framework that owns the bundler: "vite" in a Remix or React Router project.
    if (hit.tool === 'vite' && dirDeps['@remix-run/dev']) framework = 'remix';
    else if (hit.tool === 'vite' && dirDeps['@react-router/dev']) framework = 'react-router';
    if (hit.tool === 'remix' && hit.args.includes('vite:dev')) defaultPort = 5173; // classic `remix dev` serves on 3000
  }
  if (!framework) {
    // No tool named by the script (a custom server, a delegating script, no script at all):
    // dependencies, where a config file beats a package that is merely installed.
    const inDeps = FRAMEWORKS.filter(([dep]) => dirDeps[dep]);
    const fw = inDeps.find(([, name]) => configOf(name, files, dir))
      || inDeps.find(([, name]) => !(name === 'vite' && inDeps.some(([, other]) => other !== 'vite'))) // vite without a config, next to another bundler: a test or Storybook dependency
      || inDeps[0];
    if (fw) { framework = fw[1]; defaultPort = fw[2]; source = 'dependencies'; }
  }
  if (!framework) {
    const cfgHit = CONFIG_FRAMEWORKS.find(([re]) => files.some((f) => re.test(f)));
    if (cfgHit) { framework = cfgHit[1]; defaultPort = cfgHit[2]; source = 'config'; }
  }
  if (!framework && dirDeps.react && devName) {
    const rootHit = FRAMEWORKS.find(([dep]) => fallbackDeps[dep]);
    if (rootHit) { framework = rootHit[1]; defaultPort = rootHit[2]; source = 'root dependencies'; }
  }
  framework ||= 'unknown';

  // The port: on the command that starts the server (or the ones that lead to it), then config, then .env.
  let port = (hit ? hit.text : devCommand || '').match(PORT_IN_COMMAND)?.[1];
  if (!port) {
    for (const f of files) {
      if (!/^(?:vite|webpack|rsbuild|rspack|craco)\.config\.[cm]?[jt]s$/.test(f)) continue;
      const src = readAt(dir, f) || '';
      const m = src.match(/\bport\s*:\s*(\d{2,5})\b/);
      if (m) { port = m[1]; break; }
    }
  }
  // Next.js does not read its port from .env files (they are loaded after the server starts).
  if (!port && framework !== 'next') {
    for (const envFile of ['.env.development.local', '.env.development', '.env.local', '.env']) {
      const src = readAt(dir, envFile);
      const m = src && src.match(/^\s*(?:PORT|VITE_PORT|DEV_PORT)\s*=\s*['"]?(\d{2,5})['"]?/m);
      if (m) { port = m[1]; break; }
    }
  }
  const devUrl = port || defaultPort ? `http://localhost:${port || defaultPort}` : null;
  return { framework, frameworkFrom: source, devName, devCommand, delegated, port: port ? Number(port) : defaultPort, devUrl, files };
}

// ---------- monorepo workspace discovery ----------
function parsePnpmWorkspaceGlobs(dir) {
  const src = readAt(dir, 'pnpm-workspace.yaml');
  if (!src) return [];
  const globs = [];
  let inPackages = false;
  for (const raw of src.split('\n')) {
    const line = raw.replace(/#.*$/, '');
    if (/^\s*packages\s*:\s*$/.test(line)) { inPackages = true; continue; }
    if (inPackages) {
      if (/^\S/.test(line)) break;
      const m = line.match(/^\s*-\s*['"]?([^'"]+?)['"]?\s*$/);
      if (m && !m[1].startsWith('!')) globs.push(m[1].replace(/\/+$/, ''));
    }
  }
  return globs;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo', 'coverage']);
function expandWorkspacePattern(rootDir, pattern) {
  const parts = pattern.replace(/\/+$/, '').split('/').filter(Boolean);
  let dirs = [rootDir];
  for (const seg of parts) {
    const next = [];
    for (const base of dirs) {
      if (seg === '**') {
        // Bounded recursive walk (up to depth 3) so huge trees stay fast.
        const walk = (d, depth) => {
          next.push(d);
          if (depth >= 3) return;
          let entries;
          try { entries = readdirSync(d); } catch { return; }
          for (const e of entries) {
            if (e.startsWith('.') || SKIP_DIRS.has(e)) continue;
            const full = join(d, e);
            try { if (statSync(full).isDirectory()) walk(full, depth + 1); } catch {}
          }
        };
        walk(base, 0);
      } else if (seg.includes('*')) {
        const re = new RegExp('^' + seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');
        let entries;
        try { entries = readdirSync(base); } catch { continue; }
        for (const e of entries) {
          if (e.startsWith('.') || SKIP_DIRS.has(e) || !re.test(e)) continue;
          const full = join(base, e);
          try { if (statSync(full).isDirectory()) next.push(full); } catch {}
        }
      } else {
        const full = join(base, seg);
        try { if (statSync(full).isDirectory()) next.push(full); } catch {}
      }
    }
    dirs = next;
  }
  return dirs;
}

function discoverReactWorkspaces(dir, rootPackage) {
  const pkgGlobs = Array.isArray(rootPackage.workspaces) ? rootPackage.workspaces
    : Array.isArray(rootPackage.workspaces?.packages) ? rootPackage.workspaces.packages : [];
  const patterns = [...new Set([...parsePnpmWorkspaceGlobs(dir), ...pkgGlobs.filter((g) => !String(g).startsWith('!'))])];
  if (!patterns.length) return [];
  const seen = new Set();
  const out = [];
  for (const pat of patterns) {
    for (const wdir of expandWorkspacePattern(dir, pat)) {
      if (seen.has(wdir) || wdir === dir) continue;
      seen.add(wdir);
      const wp = readJson(join(wdir, 'package.json'));
      if (!wp) continue;
      const wdeps = allDeps(wp);
      if (!wdeps.react && !wdeps['react-dom']) continue;
      const info = detectBundler(wdir, wdeps, wp.scripts || {}, deps);
      out.push({
        path: relative(dir, wdir).split(sep).join('/'),
        name: wp.name || null,
        react: wdeps.react || wdeps['react-dom'],
        framework: info.framework,
        devScript: info.devName ? { name: info.devName, command: info.devCommand } : null,
        devUrl: info.devUrl,
      });
    }
  }
  // Prefer workspaces that actually have a dev script (apps over shared UI libraries).
  return out.sort((a, b) => Number(Boolean(b.devScript)) - Number(Boolean(a.devScript)) || a.path.localeCompare(b.path));
}

// ---------- detect current package ----------
const isMonorepoRoot = monorepoRoot === ancestors[0];
const react = { declared: deps.react || null, installed: installed('react') };
const workspaces = isMonorepoRoot && !react.declared ? discoverReactWorkspaces(cwd, pkg) : [];

const bundler = detectBundler(cwd, deps, scripts, rootDeps);
const framework = workspaces.length ? 'unknown' : bundler.framework;
const devName = bundler.devName;
const devCommand = bundler.devCommand;
// Never report a root tooling bundler (e.g. root vite for vitest) as the React app's dev URL.
const devUrl = workspaces.length ? null : bundler.devUrl;

// ---------- probe running local HTTP dev servers ----------
async function probeLocalServers(preferredPort) {
  if (noProbe) return [];
  const ports = [...new Set([preferredPort, 3000, 3001, 5173, 5174, 8080, 8000, 4200, 4321, 1234]
    .filter((p) => Number.isInteger(p) && p > 0 && p < 65536))];
  const checks = await Promise.all(ports.map(async (p) => {
    for (const host of ['localhost', '127.0.0.1']) {
      try {
        await fetch(`http://${host}:${p}`, { method: 'HEAD', signal: AbortSignal.timeout(250), redirect: 'manual' });
        return `http://localhost:${p}`;
      } catch {}
    }
    return null;
  }));
  return checks.filter(Boolean);
}

const runningServers = await probeLocalServers(workspaces.length ? null : bundler.port);

// Match a responding port to the listening process's working directory (lsof / ps) so we never
// stamp "(responding)" on every workspace that happens to share a default port like 3000.
function identifyPortOwner(url, wsList) {
  if (!wsList.length) return null;
  const port = Number(new URL(url).port);
  if (!port) return null;
  const wsAbs = wsList.map((w) => ({ w, abs: real(join(cwd, w.path)) }))
    .sort((a, b) => b.abs.length - a.abs.length);
  try {
    const pids = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000 })
      .split('\n').filter((l) => l.startsWith('p')).map((l) => l.slice(1)).filter(Boolean);
    for (const pid of pids) {
      try {
        const cwdOut = execFileSync('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000 });
        const nLine = cwdOut.split('\n').find((l) => l.startsWith('n'));
        if (nLine) {
          const procCwd = real(nLine.slice(1));
          const hit = wsAbs.find(({ abs }) => procCwd === abs || procCwd.startsWith(abs + sep));
          if (hit) return hit.w.path;
        }
      } catch {}
      try {
        const cmd = execFileSync('ps', ['-p', pid, '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000 }).trim();
        const hit = wsAbs.find(({ w }) => cmd.includes(w.path) || (w.name && cmd.includes(w.name)));
        if (hit) return hit.w.path;
      } catch {}
    }
  } catch {}
  return null;
}

const runningServerOwners = {};
for (const url of runningServers) runningServerOwners[url] = identifyPortOwner(url, workspaces);
const urlCounts = {};
for (const w of workspaces) if (w.devUrl) urlCounts[w.devUrl] = (urlCounts[w.devUrl] || 0) + 1;
for (const w of workspaces) {
  if (!w.devUrl || !runningServers.includes(w.devUrl)) { w.responding = false; continue; }
  const owner = runningServerOwners[w.devUrl];
  w.responding = owner ? owner === w.path : urlCounts[w.devUrl] === 1;
}
// Put responding workspaces first, then apps with dev scripts.
if (workspaces.length) workspaces.sort((a, b) => Number(b.responding) - Number(a.responding) || Number(Boolean(b.devScript)) - Number(Boolean(a.devScript)) || a.path.localeCompare(b.path));
const devResponding = Boolean(devUrl && runningServers.includes(devUrl));

// ---------- React & notes ----------
const ver = react.installed || (react.declared || '').replace(/^[^\d]*/, '');
const [maj, min] = ver.split('.').map(Number);
if (!react.declared) {
  if (workspaces.length) {
    const appWs = workspaces.filter((w) => w.devScript);
    const pick = appWs[0] || workspaces[0];
    notes.push(`Monorepo root (${workspaces.length} React workspace(s) found). Re-run from the app workspace, e.g.: node detect-env.mjs --cwd ${pick.path}`);
  } else if (isMonorepoRoot) {
    notes.push('This is a monorepo root: run detect-env.mjs --cwd <app-workspace> from the app package that depends on react.');
  } else {
    notes.push('React is not a dependency of this package: this tool measures React apps only. If this is a monorepo, re-run with --cwd <app-workspace>.');
  }
} else if (maj && maj < 17) notes.push(`React ${ver}: unsupported (needs 17–19).`);
else if (maj && maj < 19) notes.push(`React ${ver}: React Compiler detection works only on React 19, and element creation sites are unavailable (no _debugStack) — use definedAt and grep by component name.`);
else if (maj === 19 && min === 0) notes.push('React 19.0.x: element creation sites are unavailable (_debugStack ships from 19.1) — use definedAt and grep by component name.');

if (react.declared) {
  if (!devName) notes.push('No dev/start script found: ask the user how the app is started.');
  else if (bundler.delegated) notes.push(`The ${devName} script starts another package's script (${devCommand}), so the framework and port here come from ${bundler.frameworkFrom || 'nothing'}, not from what really runs: check the app workspace (detect-env.mjs --cwd <app-workspace>) or the server's own output for the URL.`);
  if (framework === 'next') notes.push('Next.js: measure `next dev` (development build); App Router server components do not appear in client render data.');
  if (!devUrl && runningServers.length) {
    notes.push(`Bundler/port not recognized, but local HTTP server(s) are responding at ${runningServers.join(', ')} — verify which serves this app and pass it to measure.mjs --url.`);
  } else if (framework === 'unknown') {
    notes.push('Bundler not recognized: inspect the dev script or bundler config, or confirm the dev URL with the user.');
  } else if (devUrl && !noProbe && !devResponding && runningServers.length) {
    notes.push(`${devUrl} did not respond, but local server(s) are responding at ${runningServers.join(', ')} — confirm which URL serves this app before measuring.`);
  }
}

// ---------- React Compiler ----------
// Installing babel-plugin-react-compiler is not enough: a config must enable it.
const evidence = [];
const compilerInstalled = Boolean(deps['babel-plugin-react-compiler'] || rootDeps['babel-plugin-react-compiler']);
const configs = bundler.files.filter((f) => /^(next|vite|babel|rsbuild|react-router|remix)\.config\.[cm]?[jt]s$|^\.babelrc(\.json)?$/.test(f));
for (const f of configs) {
  const src = read(f) || '';
  if (/reactCompiler\s*:\s*(true|\{)|babel-plugin-react-compiler|react-compiler/.test(src)) evidence.push(`${f} enables it`);
}
const compiler = { enabled: evidence.length > 0, installed: compilerInstalled, evidence };
if (compilerInstalled && !compiler.enabled) notes.push('babel-plugin-react-compiler is installed but no config enables it that this script recognizes; check the bundler config before treating components as compiled (diagnose.mjs reads the runtime truth per component).');

// ---------- project checks the agent must run after edits ----------
const pick = (re) => Object.keys(scripts).find((s) => re.test(s)) || null;
const checks = { typecheck: pick(/^(typecheck|type-check|tsc|check-types|types)$/), lint: pick(/^lint$/), test: pick(/^(test|test:unit|vitest)$/) };

// ---------- git ----------
let git = { repo: false, dirtyFiles: 0 };
try {
  const out = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
  git = { repo: true, dirtyFiles: out.split('\n').filter(Boolean).length };
} catch (e) {
  // git exits 128 outside a repository; anything else (git missing, timeout) is "unknown".
  if (e.status !== 128) {
    git = { repo: null, dirtyFiles: 0, error: e.code === 'ENOENT' ? 'git is not installed' : e.code === 'ETIMEDOUT' ? 'git status timed out' : `git status failed (exit ${e.status})` };
    notes.push(`Could not read git state (${git.error}): check for uncommitted files yourself before editing.`);
  }
}
if (git.dirtyFiles) notes.push(`${git.dirtyFiles} uncommitted file(s): note them so your perf edits stay separable.`);

const env = {
  root: cwd, framework, packageManager,
  react, reactDom: { declared: deps['react-dom'] || null, installed: installed('react-dom') },
  devScript: devName ? { name: devName, command: devCommand } : null, devUrl,
  runningServers, runningServerOwners, workspaces,
  compiler, eslintReactHooks: installed('eslint-plugin-react-hooks') || deps['eslint-plugin-react-hooks'] || rootDeps['eslint-plugin-react-hooks'] || null,
  typescript: Boolean(deps.typescript || rootDeps.typescript), checks, git, notes,
};

if (argv.includes('--json')) { process.stdout.write(JSON.stringify(env, null, 1)); process.exit(0); }
const wsLines = workspaces.length
  ? ['React workspaces:', ...workspaces.slice(0, 10).map((w) => `  ${w.path}  (React ${w.react}${w.framework !== 'unknown' ? ', ' + w.framework : ''}${w.devScript ? ', dev=' + w.devScript.name : ''}${w.devUrl ? ' → ' + w.devUrl + (w.responding ? ' (responding)' : '') : ''})`)]
  : [];
const serverLine = runningServers.length
  ? `Running local servers: ${runningServers.map((u) => {
    const owner = runningServerOwners[u];
    if (owner) return `${u} (${owner})`;
    if (workspaces.length && (urlCounts[u] || 0) > 1) return `${u} (responding, owner unknown)`;
    return u;
  }).join(', ')}`
  : null;
const monoHeader = isMonorepoRoot && workspaces.length > 0 && !react.declared;
console.log([
  `Project: ${cwd}`,
  monoHeader
    ? `Monorepo root (${workspaces.length} React workspaces) · ${packageManager}${env.typescript ? ' · TypeScript' : ''}`
    : `React ${react.installed || react.declared || 'not found'} · framework ${framework} · ${packageManager}${env.typescript ? ' · TypeScript' : ''}`,
  ...(monoHeader ? [] : [`Dev: ${env.devScript ? `${packageManager === 'unknown' ? 'npm' : packageManager} run ${devName}  (${devCommand})` : '?'} → ${devUrl || '?'}${devResponding ? ' (responding)' : ''}`]),
  ...(serverLine ? [serverLine] : []),
  ...wsLines,
  ...(monoHeader ? [] : [`React Compiler: ${compiler.enabled ? 'ON (' + evidence.join('; ') + ')' : 'off'}`]),
  `Checks after edits: ${Object.entries(checks).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(', ') || 'none found — say so in the report'}`,
  `Static lint: ${env.eslintReactHooks ? 'eslint-plugin-react-hooks ' + env.eslintReactHooks : 'eslint-plugin-react-hooks not installed'}`,
  `Git: ${git.repo ? `${git.dirtyFiles} uncommitted file(s)` : git.repo === null ? `unknown (${git.error})` : 'not a git repository'}`,
  ...notes.map((n) => '! ' + n),
].join('\n'));
