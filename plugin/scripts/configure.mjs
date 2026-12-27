// Generates app.json + public/widget/{manifest,fixture}.json from .env (VITE_BRIDGE_URL).
// The bridge origin is baked in at build time because the network whitelist and
// the widget endpoint are both static in the package.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { areaChart, ringGauge, hubIcon } from '../../bridge/src/raster.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(
  (existsSync(path.join(root, '.env')) ? readFileSync(path.join(root, '.env'), 'utf8') : '')
    .split('\n').filter((l) => /^\s*[A-Z_]+=/.test(l)).map((l) => l.split(/=(.*)/).slice(0, 2).map((s) => s.trim())),
);
const BRIDGE = (process.env.VITE_BRIDGE_URL || env.VITE_BRIDGE_URL || '').replace(/\/+$/, '');
if (!/^https?:\/\/[^/]+$/.test(BRIDGE)) {
  console.error('VITE_BRIDGE_URL must be an origin like https://ha-g2.example.com (set it in plugin/.env)');
  process.exit(1);
}
if (BRIDGE.startsWith('http:')) console.warn('[configure] plain HTTP bridge: OK for LAN dev, use HTTPS for release builds.');
const sdkVer = JSON.parse(readFileSync(path.join(root, 'node_modules/@evenrealities/even_hub_sdk/package.json'), 'utf8')).version;
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

const PACKAGE_ID = process.env.PACKAGE_ID || env.PACKAGE_ID || 'com.hag2.hud';
if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(PACKAGE_ID)) {
  console.error(`PACKAGE_ID "${PACKAGE_ID}" invalid: reverse-domain, lowercase letters/digits, no hyphens (e.g. com.yourname.hahud)`);
  process.exit(1);
}
const APP_NAME = process.env.APP_NAME || env.APP_NAME || 'HA HUD';
if (APP_NAME.length > 20 || /even/i.test(APP_NAME)) { console.error('APP_NAME: max 20 chars and must not contain "Even"'); process.exit(1); }

const app = {
  package_id: PACKAGE_ID,
  edition: '202601',
  name: APP_NAME,
  version: pkg.version,
  min_sdk_version: sdkVer,
  min_app_version: '2.5.0', // widgets need Even Realities App 2.5.0+
  entrypoint: 'index.html',
  tagline: 'Home Assistant on your G2',
  description: 'Live Home Assistant HUD for Even G2: climate, energy, security, one-tap controls and a dashboard widget.',
  permissions: [
    { name: 'network', desc: 'Reads your home status from your own HA-G2 bridge and sends control commands to it.', whitelist: [BRIDGE] },
  ],
  supported_languages: ['en', 'zh'],
};
writeFileSync(path.join(root, 'app.json'), JSON.stringify(app, null, 2) + '\n');

// Sample images must be real decodable base64 or the widget declaration is rejected.
const demoSeries = Array.from({ length: 24 }, (_, i) => 600 + 900 * Math.max(0, Math.sin((i - 5) / 3)) + (i > 17 ? 1500 : 0));
const sample = {
  title: '▌HOME  ●●○ 2/3',
  sub: '6.0° Partly cloudy',
  statsK: 'IN\nPWR\nSUN',
  statsV: '21.4°\n1.24 kW\n820 W',
  roomsK: 'Living\nBedroom',
  roomsV: '21.4° ▲→22\n19.2°',
  gaugeLbl: '1.24 kW',
  gauge: ringGauge(100, 0.3, 0.18).toPNG().toString('base64'),
  spark: areaChart(100, 76, [demoSeries], { pad: 3, grid: false }).toPNG().toString('base64'),
};
for (const [k, v] of Object.entries(sample))
  if (!['gauge', 'spark'].includes(k) && Buffer.byteLength(v) > 32) throw new Error(`defaultData.${k} exceeds 32 bytes`);

const fields = Object.keys(sample);
const endpoint = `${BRIDGE}/widget/data`;
const manifest = {
  layout: 'layout.json',
  icon: 'icon.png',
  config: {
    key: { type: 'string', source: { localStorage: 'bridgeKey' }, required: true },
  },
  interval: { seconds: 60 },
  data: {
    interval: 60,
    endpoint,
    request: { method: 'GET', url: endpoint, query: { key: { from: 'config.key' } } },
    responseMap: Object.fromEntries(fields.map((f) => [f, `$.${f}`])),
  },
  defaultData: { config: {}, response: sample },
  bindings: Object.fromEntries(fields.map((f) => [f, { from: `data.${f}` }])),
};
writeFileSync(path.join(root, 'public/widget/manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(path.join(root, 'public/widget/fixture.json'), JSON.stringify({ config: { key: 'demo' }, response: sample }, null, 2) + '\n');

// 24x24 icon: #F4F4F4 on transparent in 2x2 blocks (Even Hub icon rule). House + HUD bars.
const ICON = [
  '.....##.....',
  '....####....',
  '...##..##...',
  '..##....##..',
  '.##......##.',
  '##........##',
  '.#........#.',
  '.#..#.....#.',
  '.#..#.#...#.',
  '.#..#.#.#.#.',
  '.#..#.#.#.#.',
  '.##########.',
];
const iconPng = hubIcon(ICON);
writeFileSync(path.join(root, 'public/widget/icon.png'), iconPng);
writeFileSync(path.join(root, 'public/icon.png'), iconPng);

console.log(`[configure] ${PACKAGE_ID} bridge=${BRIDGE} sdk=${sdkVer} → app.json, widget/manifest.json, widget/fixture.json`);
