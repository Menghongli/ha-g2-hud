// npm run shots — regenerate the README preview images from mock data.
// Starts a mock bridge + a production build of the plugin, drives headless Chrome over
// the DevTools protocol, and saves the glasses mirror for every theme/page to docs/.
// Needs Google Chrome (set CHROME=/path/to/chrome elsewhere than macOS).
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(root, '..');
const out = path.join(repo, 'docs');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BRIDGE_PORT = 8799, WEB_PORT = 5199, CDP_PORT = 9299;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
const bg = (cmd, args, opts) => { const p = spawn(cmd, args, { stdio: 'ignore', ...opts }); procs.push(p); return p; };
const cleanup = () => procs.forEach((p) => { try { p.kill(); } catch {} });
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(1));

async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return r; } catch {} await sleep(250); }
  throw new Error(`timed out waiting for ${url}`);
}

// 1. mock bridge with an empty config (no keys → no auth in mock mode)
const tmp = mkdtempSync(path.join(tmpdir(), 'hahud-shots-'));
writeFileSync(path.join(tmp, 'config.json'), '{}');
bg(process.execPath, ['src/server.js'], { cwd: path.join(repo, 'bridge'), env: { ...process.env, MOCK: '1', PORT: String(BRIDGE_PORT), CONFIG: path.join(tmp, 'config.json') } });
await waitFor(`http://127.0.0.1:${BRIDGE_PORT}/health`);

// 2. production build pointed at the mock bridge, served by vite preview
const dist = path.join(tmp, 'dist');
const b = spawnSync('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir'], { cwd: root, env: { ...process.env, VITE_BRIDGE_URL: `http://127.0.0.1:${BRIDGE_PORT}` }, stdio: 'ignore' });
if (b.status !== 0) throw new Error('vite build failed');
bg('npx', ['vite', 'preview', '--outDir', dist, '--port', String(WEB_PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: root });
await waitFor(`http://127.0.0.1:${WEB_PORT}/`);

// 3. headless Chrome over CDP
bg(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${path.join(tmp, 'chrome')}`, '--hide-scrollbars', '--no-first-run', 'about:blank']);
const targets = await (await waitFor(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); });
const cdp = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value;

await cdp('Page.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 640, height: 1000, deviceScaleFactor: 2, mobile: false });

async function shot(file, query) {
  await cdp('Page.navigate', { url: `http://127.0.0.1:${WEB_PORT}/?${query}` });
  await sleep(3500); // snapshot poll + images over the mock bridge
  const r = await evaluate(`(() => { const b = document.getElementById('g2-wrap').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`);
  const { data } = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 } });
  writeFileSync(path.join(out, file), Buffer.from(data, 'base64'));
  console.log('✓', path.relative(repo, path.join(out, file)));
}

mkdirSync(out, { recursive: true });
const PAGES = ['home', 'climate', 'energy', 'security', 'control'];
for (let i = 0; i < PAGES.length; i++) await shot(`page${i}.png`, `page=${i}`); // classic (README table)
for (const theme of ['classic', 'terminal', 'wasteland'])
  for (const [i, p] of [[0, 'home'], [1, 'climate'], [3, 'security']]) await shot(`theme-${theme}-${p}.png`, `theme=${theme}&page=${i}`);

ws.close();
process.exit(0);
