// HA-G2 Bridge: a small HTTP service that sits next to Home Assistant.
//  - keeps your HA token server-side (never on the phone/glasses)
//  - serves a compact snapshot + rendered PNG charts to the glasses plugin
//  - serves the dashboard-widget data endpoint the Even app polls
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { HAClient } from './ha.js';
import { loadConfig } from './config.js';
import { MockHA } from './mock.js';
import { buildSnapshot, bucketize } from './model.js';
import { widgetData } from './widget.js';
import { thumbCache } from './camthumb.js';
import { areaChart, ringGauge, barStack } from './raster.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { cfg, MOCK, isAddon, ha: haCfg, keys: KEYS, port: PORT } = loadConfig(ROOT);

if (!MOCK && (!haCfg.url || !haCfg.token)) {
  console.error('Missing HA url/token. Copy config.example.json → config.json, or set HA_URL + HA_TOKEN, or run with MOCK=1.');
  process.exit(1);
}

const ha = MOCK ? new MockHA() : new HAClient(haCfg);
const camThumb = thumbCache(ha);

// ---- history cache (charts), refreshed every 5 min
let history = {};
let historyIds = [];
async function refreshHistory() {
  try { if (historyIds.length) history = await ha.history(historyIds, 24); }
  catch (e) { console.warn('[bridge] history:', e.message); }
}

// ---- snapshot cache, rebuilt lazily when HA changes
let snapCache = null;
ha.onChange(() => { snapCache = null; });
function snapshot() {
  if (!snapCache) {
    snapCache = buildSnapshot(ha.states, cfg, { history, online: ha.connected, registry: ha.registry });
    const ids = snapCache.historyIds.join(',');
    if (ids !== historyIds.join(',')) { historyIds = snapCache.historyIds; refreshHistory().then(() => { snapCache = null; }); }
  }
  return snapCache;
}

// ---- helpers
function authed(req, url) {
  if (!KEYS.length) return true;
  const h = req.headers.authorization?.replace(/^Bearer\s+/i, '') || url.searchParams.get('key') || '';
  return KEYS.some((k) => k.length === h.length && timingSafeEqual(Buffer.from(k), Buffer.from(h)));
}
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization,Content-Type',
  'Access-Control-Max-Age': '86400',
};
function send(res, status, body, type = 'application/json') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { ...CORS, 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}
async function readJson(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e5) throw new Error('body too large'); }
  return s ? JSON.parse(s) : {};
}
const clampInt = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

const ALLOWED_SERVICES = {
  light: ['toggle', 'turn_on', 'turn_off'], switch: ['toggle', 'turn_on', 'turn_off'], fan: ['toggle', 'turn_on', 'turn_off'],
  input_boolean: ['toggle', 'turn_on', 'turn_off'], scene: ['turn_on'], script: ['turn_on'], button: ['press'],
  lock: ['lock', 'unlock'], cover: ['toggle', 'open_cover', 'close_cover'], climate: ['set_temperature'],
};

// ---- routes
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (url.pathname === '/health') return send(res, 200, { ok: true, ha: ha.connected, mock: MOCK, entities: ha.states.size });
    if (!authed(req, url)) return send(res, 401, { error: 'unauthorized' });

    // Plugin: full snapshot (history downsampled to keep payload small)
    if (url.pathname === '/api/snapshot') {
      const s = snapshot();
      return send(res, 200, {
        ...s,
        energy: { ...s.energy, history: bucketize(s.energy.history, 24, 48), solarHistory: bucketize(s.energy.solarHistory, 24, 48) },
        timezone: cfg.timezone || null,
      });
    }

    // Plugin: rendered charts as greyscale PNG, sized exactly to the image container
    if (url.pathname.startsWith('/api/chart/')) {
      const kind = url.pathname.slice('/api/chart/'.length).replace(/\.png$/, '');
      const w = clampInt(url.searchParams.get('w'), 20, 288, 288), h = clampInt(url.searchParams.get('h'), 20, 144, 144);
      const s = snapshot();
      let g;
      if (kind === 'power') g = areaChart(w, h, [bucketize(s.energy.history, 24, 72), bucketize(s.energy.solarHistory, 24, 72)]);
      else if (kind === 'gauge') g = ringGauge(Math.min(w, h), (s.energy.power ?? 0) / s.energy.powerMax, s.energy.solar != null ? s.energy.solar / s.energy.powerMax : null);
      else if (kind === 'rooms') g = barStack(w, h, s.rooms.map((r) => ({ v: r.temp, target: r.target })), cfg.roomRange?.[0] ?? 14, cfg.roomRange?.[1] ?? 26);
      else return send(res, 404, { error: 'unknown chart' });
      return send(res, 200, g.toPNG(), 'image/png');
    }

    // Plugin: camera snapshot passthrough (plugin dithers/resizes on canvas)
    if (url.pathname === '/api/camera') {
      const want = url.searchParams.get('entity');
      const sec = snapshot().security;
      // only cameras the snapshot exposes, so the key can't fetch arbitrary entities' images
      const id = want ? (sec.cameras.some((c) => c.id === want) ? want : null) : sec.camera;
      if (!id || !id.startsWith('camera.')) return send(res, 404, { error: 'no camera' });
      const img = await ha.cameraSnapshot(id);
      return send(res, 200, img.body, img.type);
    }

    // Plugin: act on an entity (whitelisted domains/services only)
    if (url.pathname === '/api/service' && req.method === 'POST') {
      const { entity_id, service, data = {} } = await readJson(req);
      const domain = String(entity_id || '').split('.')[0];
      if (!ALLOWED_SERVICES[domain]?.includes(service)) return send(res, 400, { error: `service ${domain}.${service} not allowed` });
      if (cfg.allowUnlock === false && service === 'unlock') return send(res, 403, { error: 'unlock disabled in config' });
      await ha.callService(domain, service, { ...data, entity_id });
      return send(res, 200, { ok: true });
    }

    // Widget: polled by the Even app (native HTTP, no CORS). Key arrives as ?key= from widget config.
    // `widget.image` in the bridge config swaps the big gauge for a camera thumbnail.
    if (url.pathname === '/widget/data') {
      const snap = snapshot();
      let main = null;
      const cam = cfg.widget?.image;
      if (typeof cam === 'string' && cam.startsWith('camera.')) {
        try {
          const label = cfg.widget.imageLabel || snap.security.cameras?.find((c) => c.id === cam)?.label || ha.states?.get?.(cam)?.attributes?.friendly_name || cam.slice(7);
          main = { png: await camThumb(cam, 100, 100), label };
        } catch (e) { console.warn('[widget] camera thumbnail failed, showing gauge:', e.message); }
      }
      return send(res, 200, widgetData(snap, cfg, main));
    }

    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('[bridge]', req.method, url.pathname, e);
    send(res, 502, { error: e.message });
  }
});

await ha.start();
// Preload chart history so the very first widget poll already has a curve.
snapshot();
await refreshHistory();
snapCache = null;
setInterval(async () => { await refreshHistory(); snapCache = null; }, 300_000).unref();
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[bridge] listening on :${PORT}${MOCK ? ' (MOCK Home Assistant)' : isAddon ? ' (Home Assistant add-on)' : ` → ${haCfg.url}`}`);
});
