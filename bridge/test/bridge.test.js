import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { MockHA } from '../src/mock.js';
import { buildSnapshot, bucketize } from '../src/model.js';
import { widgetData } from '../src/widget.js';
import { areaChart, ringGauge } from '../src/raster.js';

const snap = async (cfg = {}) => {
  const ha = new MockHA({ info() {} });
  const history = await ha.history(['sensor.house_power', 'sensor.solar_power']);
  return buildSnapshot(ha.states, cfg, { history });
};

test('auto-discovery fills every section with zero config', async () => {
  const s = await snap();
  assert.equal(s.weather.cond, 'partlycloudy');
  assert.equal(s.rooms.length, 4);
  assert.equal(s.energy.power, 1240);
  assert.equal(s.energy.solar, 820);
  assert.equal(s.security.alarm, 'armed_home');
  assert.equal(s.security.camera, 'camera.front_door');
  assert.equal(s.people.filter((p) => p.home).length, 2);
  assert.ok(s.controls.some((c) => c.id === 'scene.movie' && c.on === null));
  assert.equal(s.lightsOn, 3);
});

test('alerts: open window while armed, unlocked lock, low battery', async () => {
  const s = await snap();
  assert.ok(s.alerts.includes('Kitchen Window open'));
  assert.ok(s.alerts.includes('Garage unlocked'));
  assert.ok(s.alerts.some((a) => a.includes('batt 12%')));
});

test('explicit config overrides discovery', async () => {
  const s = await snap({ entities: { controls: [{ entity: 'light.porch', label: 'Porch' }], rooms: [{ label: 'Lounge', climate: 'climate.living' }] } });
  assert.deepEqual(s.controls.map((c) => c.label), ['Porch']);
  assert.equal(s.rooms[0].label, 'Lounge');
  assert.equal(s.rooms[0].target, 22);
});

test('widget payload respects Even Hub limits', async () => {
  const d = widgetData(await snap(), {});
  for (const [k, v] of Object.entries(d)) {
    if (k === 'gauge' || k === 'spark') continue;
    assert.ok(Buffer.byteLength(v) <= 512, `${k} exceeds 512 bytes`);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(d)) < 256 * 1024);
  assert.match(d.sub, /^▲ /);
  assert.match(d.statsV, /● HOME/);
});

test('PNG encoder produces valid greyscale PNGs of the requested size', () => {
  for (const g of [areaChart(288, 144, [[1, 5, 3, 8]]), ringGauge(100, 0.4)]) {
    const png = g.toPNG();
    assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47]);
    assert.equal(png.readUInt32BE(16), g.w);
    assert.equal(png.readUInt32BE(20), g.h);
    const idatLen = png.readUInt32BE(33);
    const raw = inflateSync(png.subarray(41, 41 + idatLen));
    assert.equal(raw.length, (g.w + 1) * g.h);
  }
});

test('bucketize carries values through gaps (HA history is change-based)', () => {
  const now = Date.now();
  const b = bucketize([{ t: now - 23.5 * 3600e3, v: 100 }, { t: now - 1000, v: 300 }], 24, 24);
  assert.equal(b[0], 100);
  assert.equal(b[12], 100);
  assert.equal(b[23], 300);
});

test('registry: area names rooms, hides config/hidden entities, disambiguates generic names', async () => {
  const { tidyName } = await import('../src/model.js');
  assert.equal(tidyName('Heat lamp (mss305) - Main channel'), 'Heat lamp');
  assert.equal(tidyName('南屋吸顶灯 Light'), '南屋吸顶灯');
  assert.equal(tidyName('Light'), 'Light');
  const st = (entity_id, state, attributes = {}) => [entity_id, { entity_id, state, attributes }];
  const states = new Map([
    st('climate.ac_1', 'cool', { friendly_name: 'Mitsubishi AC', current_temperature: 22 }),
    st('light.kitchen_switch_1', 'on', { friendly_name: 'Channel 1 Switch' }),
    st('light.hall_switch_1', 'off', { friendly_name: 'Channel 1 Switch' }),
    st('light.porch', 'off', { friendly_name: 'Porch Light' }),
    st('switch.plug_do_not_disturb', 'off', { friendly_name: 'Plug Do not disturb' }),
    st('switch.fw_beta', 'off', { friendly_name: 'Beta firmware' }),
    st('light.hidden_one', 'off', { friendly_name: 'Hidden' }),
  ]);
  const registry = new Map([
    ['climate.ac_1', { area: 'Kids Room', category: null, hidden: false }],
    ['light.kitchen_switch_1', { area: 'Kitchen', category: null, hidden: false }],
    ['switch.fw_beta', { area: null, category: 'config', hidden: false }],
    ['light.hidden_one', { area: null, category: null, hidden: true }],
  ]);
  const s = buildSnapshot(states, {}, { registry });
  assert.equal(s.rooms[0].label, 'Kids Room');
  assert.deepEqual(s.controls.map((c) => c.label).sort(), ['Hall Switch 1', 'Kitchen Channel 1', 'Porch'].sort());
});

test('alerts still see diagnostic battery sensors', () => {
  const states = new Map([['sensor.door_battery', { entity_id: 'sensor.door_battery', state: '3', attributes: { friendly_name: 'Door Battery', device_class: 'battery' } }]]);
  const registry = new Map([['sensor.door_battery', { area: null, category: 'diagnostic', hidden: false }]]);
  assert.deepEqual(buildSnapshot(states, {}, { registry }).alerts, ['Door batt 3%']);
});

test('camera JPEG → widget thumbnail PNG', async () => {
  const jpeg = (await import('jpeg-js')).default;
  const { jpegToThumb } = await import('../src/camthumb.js');
  const w = 64, h = 48, data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { const v = (i % w) * 4; data.set([v, v, v, 255], i * 4); }
  const jpg = jpeg.encode({ data, width: w, height: h }, 80).data;
  const png = jpegToThumb(jpg, 100, 100);
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 100);
  assert.equal(png.readUInt32BE(20), 100);
});
