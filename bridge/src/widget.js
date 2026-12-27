// Dashboard widget: formats a snapshot into the flat field map that
// plugin/public/widget/manifest.json binds onto layout.json containers.
// Only glyphs confirmed on the G2 firmware font are used (ASCII, °, ▁..█, ●○, ▲▼, ←↑→↓, ━─│).
import { areaChart, ringGauge } from './raster.js';
import { bucketize } from './model.js';

export const COND = {
  'clear-night': 'Clear', cloudy: 'Cloudy', exceptional: 'Extreme', fog: 'Fog', hail: 'Hail',
  lightning: 'Storm', 'lightning-rainy': 'T-Storm', partlycloudy: 'Partly cloudy', pouring: 'Heavy rain',
  rainy: 'Rain', snowy: 'Snow', 'snowy-rainy': 'Sleet', sunny: 'Sunny', windy: 'Windy', 'windy-variant': 'Windy',
};

export const fmtW = (w) => (w == null ? '--' : Math.abs(w) >= 1000 ? `${(w / 1000).toFixed(2)} kW` : `${Math.round(w)} W`);
export const fmtT = (t) => (t == null ? '--' : `${(+t).toFixed(1)}°`);
const BLOCKS = '▁▂▃▄▅▆▇█';
export const spark = (vals, n = 12) => {
  const v = vals.filter((x) => x != null).slice(-n);
  if (!v.length) return '';
  const lo = Math.min(...v), hi = Math.max(...v);
  return v.map((x) => BLOCKS[Math.round(((x - lo) / (hi - lo || 1)) * 7)]).join('');
};
export const meter = (f, n = 6) => {
  const k = Math.round(Math.max(0, Math.min(1, f)) * n);
  return '█'.repeat(k) + '▁'.repeat(n - k);
};
export const alarmLabel = (s) => {
  if (!s) return '--';
  if (s === 'triggered') return '▲ TRIGGERED';
  if (s === 'disarmed') return '○ OFF';
  if (s.startsWith('armed_')) return `● ${s.slice(6).replace('custom_bypass', 'CUSTOM').toUpperCase()}`;
  return s.toUpperCase();
};

function clock(ts, tz) {
  return new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz });
}

const b64 = (g) => g.toPNG().toString('base64');

/**
 * @param main optional replacement for the big gauge image: `{ png: Buffer, label: string }`
 *             (a camera thumbnail when `widget.image` is set in the bridge config).
 */
export function widgetData(snap, cfg = {}, main = null) {
  const { weather: w, indoor, energy: e, security: sec, people, rooms, alerts } = snap;
  const home = people.filter((p) => p.home).length;
  const pplDots = people.map((p) => (p.home ? '●' : '○')).join('');
  const openLocks = sec.locks.filter((l) => !l.locked).length;

  const title = `▌HOME  ${people.length ? `${pplDots} ${home}/${people.length}` : ''}`.trim();
  const weatherLine = w ? `${fmtT(w.temp)} ${COND[w.cond] || w.cond}${w.hi != null ? `  ↑${Math.round(w.hi)} ↓${Math.round(w.lo)}` : ''}` : '';
  const sub = alerts.length ? `▲ ${alerts[0]}${alerts.length > 1 ? ` +${alerts.length - 1}` : ''}` : weatherLine;

  const statsK = ['IN', 'PWR', 'SUN', 'LIGHT', 'ALARM', 'LOCKS', 'OPEN'].join('\n');
  const statsV = [
    `${fmtT(indoor.temp)}${indoor.humidity != null ? `  ${Math.round(indoor.humidity)}%` : ''}`,
    fmtW(e.power),
    fmtW(e.solar),
    `${snap.lightsOn} on`,
    alarmLabel(sec.alarm),
    openLocks ? `${openLocks} unlocked` : sec.locks.length ? 'all locked' : '--',
    sec.openCount ? `${sec.openCount} open` : 'all shut',
  ].join('\n');

  const roomsK = rooms.slice(0, 7).map((r) => r.label.slice(0, 10)).join('\n');
  const roomsV = rooms.slice(0, 7).map((r) => {
    const heat = r.action === 'heating' ? '▲' : r.action === 'cooling' ? '▼' : ' ';
    return `${fmtT(r.temp)} ${heat}${r.target != null ? `→${Math.round(r.target)}` : ''}`;
  }).join('\n');

  const series = bucketize(e.history, 24, 24);
  const solar = bucketize(e.solarHistory, 24, 24);
  const updated = clock(snap.ts, cfg.timezone);

  return {
    title,
    sub: sub || `updated ${updated}`,
    statsK, statsV, roomsK, roomsV,
    gaugeLbl: main ? `▶ ${main.label.slice(0, 9)}` : fmtW(e.power),
    updated,
    gauge: main ? main.png.toString('base64') : b64(ringGauge(100, (e.power ?? 0) / (e.powerMax || 5000), e.solar != null ? e.solar / (e.powerMax || 5000) : null)),
    spark: b64(areaChart(100, 76, [series, solar], { pad: 3, grid: false })),
  };
}
