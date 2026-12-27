// Text helpers. Only glyphs confirmed in the G2 firmware font are used:
// ASCII, °, ▁▂▃▄▅▆▇█, ●○, ▲▼, ←↑→↓, ━─│, ▌.
export const COND: Record<string, string> = {
  'clear-night': 'Clear', cloudy: 'Cloudy', exceptional: 'Extreme', fog: 'Fog', hail: 'Hail',
  lightning: 'Storm', 'lightning-rainy': 'T-Storm', partlycloudy: 'Partly cloudy', pouring: 'Heavy rain',
  rainy: 'Rain', snowy: 'Snow', 'snowy-rainy': 'Sleet', sunny: 'Sunny', windy: 'Windy', 'windy-variant': 'Windy',
};

export const fmtW = (w: number | null | undefined) =>
  w == null ? '--' : Math.abs(w) >= 1000 ? `${(w / 1000).toFixed(2)} kW` : `${Math.round(w)} W`;
export const fmtT = (t: number | null | undefined) => (t == null ? '--' : `${t.toFixed(1)}°`);

const BLOCKS = '▁▂▃▄▅▆▇█';
export function meter(f: number, n = 8) {
  const k = Math.round(Math.max(0, Math.min(1, f)) * n);
  return '█'.repeat(k) + '▁'.repeat(n - k);
}
export function spark(vals: (number | null)[], n = 12) {
  const v = vals.filter((x): x is number => x != null).slice(-n);
  if (!v.length) return '';
  const lo = Math.min(...v), hi = Math.max(...v);
  return v.map((x) => BLOCKS[Math.round(((x - lo) / (hi - lo || 1)) * 7)]).join('');
}
export const alarmLabel = (s: string | null) => (s ? s.replace('armed_', 'ARMED ').replace(/_/g, ' ').toUpperCase() : '--');

export function clock(ts: number, tz?: string | null) {
  const d = new Date(ts);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) });
  const day = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(tz ? { timeZone: tz } : {}) });
  return { time, day };
}

/** Approximate glyph width in the G2 font: CJK ≈ 20px, capitals/digits ≈ 13px, the rest ≈ 10px. */
const cw = (ch: string) => (/[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 20 : /[A-Z0-9@#%&MW]/.test(ch) ? 13 : 10);
/** Truncate so the text fits a column `px` wide (ends with "." when cut). */
export const fit = (s: string, px: number) => {
  let w = 0;
  const chars = [...s];
  for (let i = 0; i < chars.length; i++) {
    w += cw(chars[i]);
    if (w > px) return chars.slice(0, Math.max(1, i - 1)).join('') + '.';
  }
  return s;
};

/** Compact alarm state that fits a narrow column without wrapping. */
export function alarmShort(s: string | null) {
  if (!s) return '--';
  if (s === 'triggered') return '▲ TRIGGERED';
  if (s === 'disarmed') return '○ OFF';
  if (s.startsWith('armed_')) return `● ${s.slice(6).replace('custom_bypass', 'CUSTOM').toUpperCase()}`;
  return s.toUpperCase();
}
