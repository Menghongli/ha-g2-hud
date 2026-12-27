// npm run shots — regenerate the README preview images from mock data.
// Starts a mock bridge + a production build of the plugin, drives headless Chrome over
// the DevTools protocol, and saves the glasses mirror for every theme/page to docs/.
// Needs Google Chrome (set CHROME=/path/to/chrome elsewhere than macOS).
// CAMERA_JPEG=/path/frame.jpg puts a real camera frame on the SECURITY shots and the widget preview.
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
// with CAMERA_JPEG the widget's main image becomes that camera (mock id camera.front_door)
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(process.env.CAMERA_JPEG ? { widget: { image: 'camera.front_door', imageLabel: 'Door' } } : {}));
bg(process.execPath, ['src/server.js'], { cwd: path.join(repo, 'bridge'), env: { ...process.env, MOCK: '1', PORT: String(BRIDGE_PORT), CONFIG: path.join(tmp, 'config.json'), ...(process.env.CAMERA_JPEG ? { MOCK_CAMERA_JPEG: path.resolve(process.env.CAMERA_JPEG) } : {}) } });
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
for (let i = 0; i < PAGES.length; i++) await shot(`page${i}.png`, `theme=wasteland&page=${i}`); // README page table
for (const theme of ['classic', 'terminal', 'wasteland'])
  for (const [i, p] of [[0, 'home'], [1, 'climate'], [3, 'security']]) await shot(`theme-${theme}-${p}.png`, `theme=${theme}&page=${i}`);

// Dashboard widget: render layout.json (card + expanded) with live /widget/data, like the Even app does.
await cdp('Page.navigate', { url: `http://127.0.0.1:${WEB_PORT}/widget/layout.json` });
await sleep(800);
const box = await evaluate(`(async () => {
  const layout = await (await fetch('/widget/layout.json')).json();
  const data = await (await fetch('http://127.0.0.1:${BRIDGE_PORT}/widget/data')).json();
  document.documentElement.innerHTML = '<body></body>';
  const css = document.createElement('style');
  css.textContent = \`body{margin:0;background:#0b0f0d;display:flex;gap:16px;padding:16px;font:20px/28px 'SF Pro Text',system-ui,sans-serif}
    .v{position:relative;background:#000;border:1px solid #1d2a23;border-radius:8px;overflow:hidden;height:288px}
    .t{position:absolute;color:#4dff7a;white-space:pre;overflow:hidden;text-shadow:0 0 6px rgba(77,255,122,.55)}
    .i{position:absolute;filter:sepia(1) hue-rotate(70deg) saturate(6) brightness(.95)}\`;
  document.head.appendChild(css);
  for (const [view, w] of [['card', 352], ['expanded', 576]]) {
    const v = document.createElement('div'); v.className = 'v'; v.style.width = w + 'px';
    const L = layout[view];
    for (const t of L.textObject) {
      const e = document.createElement('div'); e.className = 't';
      Object.assign(e.style, { left: t.xPosition + 'px', top: t.yPosition + 'px', width: t.width + 'px', height: t.height + 'px' });
      e.textContent = data[t.containerName] ?? ''; v.appendChild(e);
    }
    for (const im of L.imageObject) {
      const e = document.createElement('img'); e.className = 'i';
      Object.assign(e.style, { left: im.xPosition + 'px', top: im.yPosition + 'px', width: im.width + 'px', height: im.height + 'px' });
      e.src = 'data:image/png;base64,' + data[im.containerName]; v.appendChild(e);
    }
    document.body.appendChild(v);
  }
  await new Promise((r) => setTimeout(r, 300));
  const b = document.body.getBoundingClientRect();
  return { w: 352 + 576 + 16 * 3 + 4, h: 288 + 32 + 2 };
})()`);
await cdp('Emulation.setDeviceMetricsOverride', { width: box.w, height: box.h, deviceScaleFactor: 2, mobile: false });
await sleep(300);
const { data: wpng } = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: box.w, height: box.h, scale: 1 } });
writeFileSync(path.join(out, 'widget.png'), Buffer.from(wpng, 'base64'));
console.log('✓ docs/widget.png');

ws.close();
process.exit(0);
