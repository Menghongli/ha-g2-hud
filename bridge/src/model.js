// Turns raw HA states + user config into one compact "snapshot" consumed by
// both the glasses plugin and the dashboard widget. Every section has an
// auto-discovery fallback so the bridge is useful with zero entity config.

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
const domainOf = (id) => id.split('.')[0];
const UNAVAILABLE = new Set(['unavailable', 'unknown', '']);
// Settings-type switches integrations expose that nobody wants on a HUD.
const JUNK_SWITCH = /do.?not.?disturb|power.?saving|pre.?release|firmware|update|child.?lock|led.?indicator|auto.?off|inverted/i;
const GENERIC = /^((channel|switch|light|main channel)\s*\d*\s*)+$/i;
/** "Heat lamp (mss305) - Main channel" → "Heat lamp", "南屋吸顶灯 Light" → "南屋吸顶灯". */
export function tidyName(n) {
  return n.replace(/\s*\([a-z0-9-]+\)/gi, '').replace(/\s*-\s*main channel$/i, '').replace(/^(.{2,}?)\s+(light|switch)$/i, '$1').trim() || n;
}
/** light.kitchen_switch_1 → "Kitchen Switch 1" */
export const humanize = (id) => id.split('.')[1].replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());

export function buildSnapshot(states, cfg = {}, extras = {}) {
  const E = cfg.entities || {};
  const all = [...states.values()];
  const get = (id) => (id ? states.get(id) : undefined);
  const name = (s, label) => label || s?.attributes?.friendly_name || s?.entity_id || '?';
  const reg = extras.registry || new Map();
  const areaOf = (id) => reg.get(id)?.area || null;
  // Auto-discovery skips entities HA itself marks as config/diagnostic, hidden or disabled.
  const visible = (s) => { const r = reg.get(s.entity_id); return !r || (!r.category && !r.hidden); };
  const byDomain = (d) => all.filter((s) => domainOf(s.entity_id) === d && !UNAVAILABLE.has(s.state) && visible(s));
  const byClass = (d, cls) => byDomain(d).filter((s) => cls.includes(s.attributes?.device_class));
  // Alerts also scan diagnostic entities (battery sensors usually are), skipping only hidden/disabled ones.
  const alertClass = (d, cls) => all.filter((s) => domainOf(s.entity_id) === d && cls.includes(s.attributes?.device_class)
    && !UNAVAILABLE.has(s.state) && !reg.get(s.entity_id)?.hidden);

  // ---- weather
  const w = get(E.weather) || byDomain('weather')[0];
  const weather = w ? {
    cond: w.state,
    temp: num(w.attributes.temperature),
    unit: w.attributes.temperature_unit || '°',
    humidity: num(w.attributes.humidity),
    hi: num(w.attributes.forecast?.[0]?.temperature),
    lo: num(w.attributes.forecast?.[0]?.templow),
  } : null;

  // ---- rooms (climate entities or explicit sensor pairs)
  let rooms;
  if (Array.isArray(E.rooms) && E.rooms.length) {
    rooms = E.rooms.map((r) => {
      const c = get(r.climate);
      return {
        id: r.climate || r.temp,
        label: r.label || name(c || get(r.temp)),
        temp: num(get(r.temp)?.state) ?? num(c?.attributes?.current_temperature),
        humidity: num(get(r.humidity)?.state) ?? num(c?.attributes?.current_humidity),
        target: num(c?.attributes?.temperature),
        action: c?.attributes?.hvac_action || c?.state || null,
        mode: c?.state ?? null,
      };
    });
  } else {
    rooms = byDomain('climate').map((c) => ({
      id: c.entity_id, label: areaOf(c.entity_id) || name(c), temp: num(c.attributes.current_temperature),
      humidity: num(c.attributes.current_humidity), target: num(c.attributes.temperature),
      action: c.attributes.hvac_action || c.state, mode: c.state,
    }));
  }
  rooms = rooms.slice(0, 8);

  // ---- indoor headline
  const it = get(E.indoor?.temp), ih = get(E.indoor?.humidity);
  const indoor = {
    temp: num(it?.state) ?? rooms[0]?.temp ?? null,
    humidity: num(ih?.state) ?? rooms.find((r) => r.humidity != null)?.humidity ?? null,
    unit: it?.attributes?.unit_of_measurement || weather?.unit || '°',
  };

  // ---- energy
  const powerId = E.power || byClass('sensor', ['power']).find((s) => /house|home|grid|consum|total|load/i.test(s.entity_id))?.entity_id;
  const solarId = E.solar || byClass('sensor', ['power']).find((s) => /solar|pv/i.test(s.entity_id))?.entity_id;
  const todayId = E.energyToday || byClass('sensor', ['energy']).find((s) => /today|daily/i.test(s.entity_id))?.entity_id;
  const toW = (s) => { const v = num(s?.state); if (v == null) return null; return /kW/i.test(s.attributes?.unit_of_measurement) ? v * 1000 : v; };
  const energy = {
    power: toW(get(powerId)), solar: toW(get(solarId)), today: num(get(todayId)?.state),
    history: extras.history?.[powerId] || [], solarHistory: extras.history?.[solarId] || [],
    powerMax: cfg.powerMax || 5000,
  };

  // ---- security
  const alarm = get(E.alarm) || byDomain('alarm_control_panel')[0];
  const locks = (E.locks ? E.locks.map(get).filter(Boolean) : byDomain('lock')).slice(0, 8)
    .map((s) => ({ id: s.entity_id, label: name(s), locked: s.state === 'locked', state: s.state }));
  const openings = (E.openings ? E.openings.map(get).filter(Boolean)
    : byClass('binary_sensor', ['door', 'window', 'garage_door', 'opening'])).slice(0, 12)
    .map((s) => ({ id: s.entity_id, label: name(s), open: s.state === 'on', kind: s.attributes?.device_class }));
  // Cameras: explicit list (ids or {entity,label}) wins; else every visible camera,
  // with stream variants ("… Fluent" / "… Clear") and same-named duplicates folded.
  let cameras;
  const camList = E.cameras || (E.camera ? [E.camera] : null);
  if (camList) {
    cameras = camList.map((c) => (typeof c === 'string' ? { entity: c } : c))
      .map((c) => ({ id: c.entity, label: c.label || name(get(c.entity)) }));
  } else {
    const seen = new Set();
    cameras = byDomain('camera').filter((s) => s.state !== 'unavailable')
      .map((s) => ({ id: s.entity_id, label: name(s).replace(/\s+(fluent|clear|sub|main)$/i, '').trim() }))
      .filter((c) => { const k = c.label.toLowerCase().replace(/[^a-z0-9\u3000-\u9fff]/g, ''); return seen.has(k) ? false : (seen.add(k), true); });
  }
  cameras = cameras.slice(0, 12);
  const camera = cameras[0]?.id || null;

  // ---- people
  const people = (E.people ? E.people.map(get).filter(Boolean) : byDomain('person'))
    .map((s) => ({ label: name(s), home: s.state === 'home', zone: s.state }));

  // ---- controls (toggleables + scenes/scripts)
  const ctrlSrc = Array.isArray(E.controls) && E.controls.length
    ? E.controls.map((c) => (typeof c === 'string' ? { entity: c } : c))
    : [...byDomain('light'), ...byDomain('switch').filter((s) => !JUNK_SWITCH.test(`${s.entity_id} ${s.attributes?.friendly_name}`)),
        ...byDomain('fan'), ...byDomain('scene'), ...byDomain('script')]
        // group by area so related things sit together on the glasses
        .sort((a, b) => (areaOf(a.entity_id) || '\uffff').localeCompare(areaOf(b.entity_id) || '\uffff'))
        .slice(0, 20).map((s) => ({ entity: s.entity_id }));
  let controls = ctrlSrc.map((c) => {
    const s = get(c.entity);
    const d = domainOf(c.entity);
    const isAction = d === 'scene' || d === 'script' || d === 'button';
    return { id: c.entity, label: c.label || tidyName(name(s)), area: areaOf(c.entity), explicit: !!c.label, domain: d,
      on: isAction ? null : s?.state === 'on', available: !!s && !UNAVAILABLE.has(s.state) };
  }).slice(0, 20);
  // Disambiguate generic / duplicate names ("Channel 1 Switch") with the area, or the entity id.
  const count = {};
  for (const c of controls) count[c.label] = (count[c.label] || 0) + 1;
  controls = controls.map(({ area, explicit, ...c }) => {
    if (explicit || (count[c.label] === 1 && !GENERIC.test(c.label))) return c;
    if (area && !c.label.includes(area)) return { ...c, label: `${area} ${c.label}` };
    return { ...c, label: humanize(c.id) };
  });
  const lightsOn = byDomain('light').filter((s) => s.state === 'on').length;

  // ---- alerts: things worth interrupting your field of view for
  const alerts = [];
  const armed = alarm && /^armed/.test(alarm.state);
  if (alarm?.state === 'triggered') alerts.push('ALARM TRIGGERED');
  for (const s of alertClass('binary_sensor', ['smoke', 'gas', 'carbon_monoxide'])) if (s.state === 'on') alerts.push(`${name(s)}: DETECTED`);
  for (const s of alertClass('binary_sensor', ['moisture'])) if (s.state === 'on') alerts.push(`${name(s)}: LEAK`);
  for (const o of openings) if (o.open && armed) alerts.push(`${o.label} open`);
  for (const l of locks) if (!l.locked && l.state !== 'locking') alerts.push(`${l.label} unlocked`);
  for (const s of alertClass('sensor', ['battery'])) { const v = num(s.state); if (v != null && v < (cfg.lowBattery ?? 15)) alerts.push(`${name(s).replace(/ ?battery/i, '')} batt ${v}%`); }

  return {
    ts: Date.now(),
    online: extras.online !== false,
    weather, indoor, rooms, energy,
    security: { alarm: alarm?.state || null, armed: !!armed, locks, openings, openCount: openings.filter((o) => o.open).length, camera, cameras },
    people, controls, lightsOn, alerts,
    historyIds: [powerId, solarId].filter(Boolean),
  };
}

/** Downsample [{t,v}] into `buckets` evenly spaced averages over `hours`. */
export function bucketize(points, hours = 24, buckets = 48) {
  const now = Date.now(), start = now - hours * 3600_000, step = (now - start) / buckets;
  const sum = new Array(buckets).fill(0), cnt = new Array(buckets).fill(0);
  let lastV = null;
  for (const p of points) {
    const i = Math.floor((p.t - start) / step);
    if (i < 0) { lastV = p.v; continue; }
    if (i >= buckets) continue;
    sum[i] += p.v; cnt[i]++;
  }
  // HA history is change-based: carry the previous value through empty buckets.
  return sum.map((s, i) => (cnt[i] ? (lastV = s / cnt[i]) : lastV));
}
