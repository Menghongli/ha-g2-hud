// npm run doctor -- <access-key>
// Checks, from this computer, everything the phone + glasses will need from your bridge.
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(
  (existsSync(path.join(root, '.env')) ? readFileSync(path.join(root, '.env'), 'utf8') : '')
    .split('\n').filter((l) => /^\s*[A-Z_]+=/.test(l)).map((l) => l.split(/=(.*)/).slice(0, 2).map((s) => s.trim())),
);
const BRIDGE = (process.env.VITE_BRIDGE_URL || env.VITE_BRIDGE_URL || '').replace(/\/+$/, '');
const KEY = process.argv[2] || process.env.BRIDGE_KEY || '';

let fails = 0;
const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const warn = (m) => console.log(`  \x1b[33m!\x1b[0m ${m}`);
const bad = (m) => { fails++; console.log(`  \x1b[31m✗\x1b[0m ${m}`); };
const get = (p, init = {}) => fetch(BRIDGE + p, { ...init, signal: AbortSignal.timeout(10000) });

console.log(`\nHA HUD doctor → ${BRIDGE || '(VITE_BRIDGE_URL not set)'}\n`);
if (!BRIDGE) { bad('Set VITE_BRIDGE_URL in plugin/.env'); process.exit(1); }
if (!KEY) warn('No key given: run `npm run doctor -- <access-key>` to test authenticated endpoints');

// 1. transport
if (BRIDGE.startsWith('https://')) ok('HTTPS origin (required by `evenhub pack`)');
else warn('Plain HTTP: fine for `npm run dev` on your LAN, but `npm run pack` needs HTTPS');

// 2. reachability + TLS
try {
  const h = await (await get('/health')).json();
  ok(`Bridge reachable${h.mock ? ' (MOCK mode)' : ''}`);
  h.ha ? ok(`Home Assistant connected, ${h.entities} entities`) : bad('Bridge is up but NOT connected to Home Assistant (check token/URL in bridge logs)');
} catch (e) {
  bad(`Cannot reach ${BRIDGE}/health: ${e.cause?.code || e.message}`);
  console.log('\n  Is the bridge running? Is the URL reachable from outside your LAN (try it on your phone with Wi-Fi off)?\n');
  process.exit(1);
}

// 3. auth
const unauth = await get('/api/snapshot');
unauth.status === 401 ? ok('Rejects requests without a key') : bad(`API is open without a key (status ${unauth.status}) — set an access key`);

if (KEY) {
  // 4. snapshot
  const r = await get('/api/snapshot', { headers: { Authorization: `Bearer ${KEY}` } });
  if (r.status !== 200) bad(`Snapshot with key → ${r.status} (wrong key?)`);
  else {
    const s = await r.json();
    ok(`Snapshot: ${s.rooms.length} rooms, ${s.controls.length} controls, ${s.people.length} people, ${s.alerts.length} alerts`);
    if (s.energy.power == null) warn('No power sensor found — set entities.power in bridge config for the energy page');
    if (!s.weather) warn('No weather entity found');
  }
  // 5. CORS preflight (the plugin WebView needs it)
  const pre = await get('/api/snapshot', { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
  pre.headers.get('access-control-allow-origin') ? ok('CORS preflight OK') : bad('CORS preflight missing Access-Control-Allow-Origin (reverse proxy stripping headers?)');

  // 6. widget endpoint, as the Even app will call it
  const w = await get(`/widget/data?key=${encodeURIComponent(KEY)}`);
  if (w.status !== 200) bad(`Widget endpoint → ${w.status}`);
  else {
    const body = await w.text();
    const d = JSON.parse(body);
    const big = Object.entries(d).filter(([k, v]) => !['gauge', 'spark'].includes(k) && Buffer.byteLength(String(v)) > 512);
    big.length ? bad(`Widget fields over 512 bytes: ${big.map(([k]) => k).join(', ')}`) : ok('Widget text fields within 512 bytes');
    body.length < 256 * 1024 ? ok(`Widget response ${(body.length / 1024).toFixed(1)} KB (< 256 KB)`) : bad('Widget response over 256 KB');
    const png = (b) => Buffer.from(b || '', 'base64').subarray(1, 4).toString() === 'PNG';
    png(d.gauge) && png(d.spark) ? ok('Widget images are valid PNG') : bad('Widget images missing/invalid');
  }
}

// 7. Even Hub CLI login (needed for `npm run release`)
try {
  const out = execFileSync('npx', ['evenhub', 'self-check'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  ok(`Even Hub CLI: ${out.trim().split('\n')[0]}`);
} catch {
  warn('Not logged in to Even Hub CLI — run `npx evenhub login` before `npm run release`');
}

console.log(fails ? `\n${fails} problem(s) found.\n` : '\nAll good. Next: npm run release\n');
process.exit(fails ? 1 : 0);
