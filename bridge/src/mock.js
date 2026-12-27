// A fake Home Assistant with plausible, slowly-drifting data. Run with MOCK=1.
import { readFileSync } from 'node:fs';
import { Gray } from './raster.js';

const st = (entity_id, state, attributes = {}) => ({
  entity_id, state: String(state), attributes, last_changed: new Date().toISOString(),
});

export class MockHA {
  constructor(log = console) {
    this.log = log;
    this.states = new Map();
    this.registry = new Map();
    this.listeners = new Set();
    this.connected = true;
    const add = (s) => this.states.set(s.entity_id, s);
    add(st('weather.home', 'partlycloudy', { friendly_name: 'Home', temperature: 6, temperature_unit: '°C', humidity: 71,
      forecast: [{ temperature: 9, templow: 2 }] }));
    add(st('sensor.living_temperature', 21.4, { friendly_name: 'Living Temp', unit_of_measurement: '°C', device_class: 'temperature' }));
    add(st('sensor.living_humidity', 46, { friendly_name: 'Living Humidity', unit_of_measurement: '%', device_class: 'humidity' }));
    add(st('climate.living', 'heat', { friendly_name: 'Living', current_temperature: 21.4, temperature: 22, hvac_action: 'heating', current_humidity: 46 }));
    add(st('climate.bedroom', 'heat', { friendly_name: 'Bedroom', current_temperature: 19.2, temperature: 19, hvac_action: 'idle', current_humidity: 51 }));
    add(st('climate.study', 'off', { friendly_name: 'Study', current_temperature: 17.8, temperature: 20, hvac_action: 'off' }));
    add(st('climate.kids', 'heat', { friendly_name: 'Kids', current_temperature: 20.6, temperature: 21, hvac_action: 'heating' }));
    add(st('sensor.house_power', 1240, { friendly_name: 'House Power', unit_of_measurement: 'W', device_class: 'power' }));
    add(st('sensor.solar_power', 820, { friendly_name: 'Solar Power', unit_of_measurement: 'W', device_class: 'power' }));
    add(st('sensor.energy_today', 9.8, { friendly_name: 'Energy Today', unit_of_measurement: 'kWh', device_class: 'energy' }));
    add(st('alarm_control_panel.home', 'armed_home', { friendly_name: 'Alarm' }));
    add(st('lock.front_door', 'locked', { friendly_name: 'Front Door' }));
    add(st('lock.garage', 'unlocked', { friendly_name: 'Garage' }));
    add(st('binary_sensor.back_door', 'off', { friendly_name: 'Back Door', device_class: 'door' }));
    add(st('binary_sensor.kitchen_window', 'on', { friendly_name: 'Kitchen Window', device_class: 'window' }));
    add(st('binary_sensor.bath_leak', 'off', { friendly_name: 'Bath Leak', device_class: 'moisture' }));
    add(st('sensor.door_sensor_battery', 12, { friendly_name: 'Door Sensor Battery', unit_of_measurement: '%', device_class: 'battery' }));
    add(st('camera.front_door', 'idle', { friendly_name: 'Front Door Cam' }));
    add(st('person.alex', 'home', { friendly_name: 'Alex' }));
    add(st('person.sam', 'not_home', { friendly_name: 'Sam' }));
    add(st('person.kai', 'home', { friendly_name: 'Kai' }));
    for (const [id, name, on] of [['light.living', 'Living Light', 'on'], ['light.kitchen', 'Kitchen Light', 'on'],
      ['light.bedroom', 'Bedroom Light', 'off'], ['light.porch', 'Porch Light', 'on'], ['switch.coffee', 'Coffee Maker', 'off'],
      ['fan.bedroom', 'Bedroom Fan', 'off']]) add(st(id, on, { friendly_name: name }));
    add(st('scene.movie', 'scening', { friendly_name: 'Movie Night' }));
    add(st('scene.goodnight', 'scening', { friendly_name: 'Good Night' }));
    add(st('script.away', 'off', { friendly_name: 'Leave Home' }));
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(id) { for (const fn of this.listeners) fn(id); }
  _set(id, state, attrs) {
    const cur = this.states.get(id);
    this.states.set(id, { ...cur, state: String(state), attributes: { ...cur.attributes, ...attrs }, last_changed: new Date().toISOString() });
    this._emit(id);
  }

  async start() {
    this.log.info('[mock] fake Home Assistant running');
    setInterval(() => {
      const t = Date.now() / 1000;
      this._set('sensor.house_power', Math.round(900 + 500 * Math.sin(t / 40) + Math.random() * 200));
      this._set('sensor.solar_power', Math.max(0, Math.round(800 + 300 * Math.sin(t / 90))));
      const lt = +(21.3 + 0.3 * Math.sin(t / 120)).toFixed(1);
      this._set('sensor.living_temperature', lt);
      this._set('climate.living', 'heat', { current_temperature: lt });
    }, 3000).unref();
  }

  async callService(domain, service, data) {
    const id = data.entity_id;
    const cur = this.states.get(id);
    if (!cur) return [];
    if (service === 'toggle') this._set(id, cur.state === 'on' ? 'off' : 'on');
    else if (service === 'turn_on') this._set(id, domain === 'scene' || domain === 'script' ? cur.state : 'on');
    else if (service === 'turn_off') this._set(id, 'off');
    else if (service === 'lock') this._set(id, 'locked');
    else if (service === 'unlock') this._set(id, 'unlocked');
    return [];
  }

  async history(ids, hours = 24) {
    const out = {}, now = Date.now();
    for (const id of ids) {
      const pts = [];
      for (let m = hours * 60; m >= 0; m -= 10) {
        const t = now - m * 60_000, h = new Date(t).getHours() + new Date(t).getMinutes() / 60;
        let v;
        if (id.includes('solar')) v = Math.max(0, 2600 * Math.sin(((h - 7) / 11) * Math.PI)) * (0.8 + 0.2 * Math.random());
        else if (id.includes('power')) v = 350 + (h > 6 && h < 9 ? 1800 : 0) + (h > 17 && h < 22 ? 2200 : 0) + Math.random() * 400 + 300 * Math.sin(h);
        else v = 20 + Math.sin(h / 3);
        pts.push({ t, v: Math.round(v) });
      }
      out[id] = pts;
    }
    return out;
  }

  // Synthetic "porch camera" frame: door, path, moving figure.
  // MOCK_CAMERA_JPEG=/path/frame.jpg serves a real frame instead (used for README screenshots).
  async cameraSnapshot() {
    if (process.env.MOCK_CAMERA_JPEG) return { type: 'image/jpeg', body: readFileSync(process.env.MOCK_CAMERA_JPEG) };
    const g = new Gray(320, 180);
    for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) g.px[y * 320 + x] = 20 + Math.round(y / 6) + ((x * 7 + y * 13) % 11);
    g.fillRect(130, 30, 60, 110, 90); g.fillRect(136, 36, 48, 104, 50); g.circle(176, 90, 3, 200);
    g.line(0, 179, 120, 140, 140, 2); g.line(320, 179, 200, 140, 140, 2); g.fillRect(120, 138, 80, 3, 140);
    const fx = 60 + ((Date.now() / 200) % 200);
    g.circle(fx, 92, 9, 210); g.fillRect(fx - 9, 102, 18, 34, 180); g.line(fx - 4, 136, fx - 7, 160, 170, 4); g.line(fx + 4, 136, fx + 7, 160, 170, 4);
    return { type: 'image/png', body: g.toPNG() };
  }
}
