// Config loading for three ways of running the bridge:
//  1. Home Assistant add-on: /data/options.json + Supervisor token (no long-lived token needed),
//     optional advanced entity config in /config/ha-g2-bridge.json (the add-on's config folder)
//  2. Standalone / Docker: config.json (or CONFIG=path) and/or env vars
//  3. MOCK=1: fake Home Assistant for demos
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const readJson = (p) => (p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);

export function loadConfig(root) {
  const env = process.env;
  const addonOpts = readJson('/data/options.json');
  const isAddon = !!(env.SUPERVISOR_TOKEN && addonOpts);

  let cfg = readJson(env.CONFIG || path.join(root, 'config.json')) || {};
  if (isAddon) {
    const advanced = readJson('/config/ha-g2-bridge.json') || {};
    cfg = {
      ...advanced,
      keys: [addonOpts.access_key, ...(advanced.keys || [])].filter(Boolean),
      timezone: addonOpts.timezone || advanced.timezone,
      powerMax: addonOpts.power_max ?? advanced.powerMax,
      allowUnlock: addonOpts.allow_unlock ?? advanced.allowUnlock,
    };
  }

  const MOCK = env.MOCK === '1' || cfg.mock === true;
  const ha = isAddon
    ? { url: 'http://supervisor/core', wsUrl: 'ws://supervisor/core/websocket', token: env.SUPERVISOR_TOKEN }
    : { url: env.HA_URL || cfg.ha?.url, token: env.HA_TOKEN || cfg.ha?.token };

  const keys = [env.BRIDGE_KEY, ...(cfg.keys || [])].filter((k) => k && !/change-me/.test(k));
  // Never run an open bridge: generate and persist a key on first start.
  if (!keys.length && !MOCK) {
    const dir = isAddon ? '/data' : root;
    const f = path.join(dir, '.bridge-key');
    if (!existsSync(f)) { mkdirSync(dir, { recursive: true }); writeFileSync(f, randomBytes(24).toString('base64url') + '\n', { mode: 0o600 }); }
    const k = readFileSync(f, 'utf8').trim();
    keys.push(k);
    console.log(`[bridge] no access key configured — generated one (stored in ${f}):\n\n    ${k}\n\n  Enter it in the HA HUD app on your phone.`);
  }

  return { cfg, MOCK, isAddon, ha, keys, port: +(env.PORT || cfg.port || 8787) };
}
