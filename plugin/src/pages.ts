// The five HUD pages. Each returns a PageSpec for the 576×288 canvas.
//
// Themes share the same page content but differ in "chrome":
//   classic   — one-line header (page name, page dots, clock), body fills 40..288.
//   terminal  — retro terminal: boxed tab strip on top, boxed status bar at the
//               bottom carrying the page's key numbers + clock; body is 36..252.
//   wasteland — post-apocalyptic wrist-computer look: tabs strung on a rule,
//               all caps, a three-box segmented status bar (gauge │ stat │ clock).
// Only glyphs confirmed on G2 hardware are used (ASCII ° ▁-█ ●○ ▲▼ ←↑→↓ ━─│ ▌ ▶▷).
import type { PageSpec, Spec, TextSpec } from './display';
import type { BridgeApi } from './api';
import type { Snapshot } from './types';
import { COND, alarmShort, clock, fit, fmtT, fmtW, meter, spark } from './format';

export const PAGES = ['HOME', 'CLIMATE', 'ENERGY', 'SECURITY', 'CONTROL'] as const;
export type PageName = (typeof PAGES)[number];

export const THEMES = ['classic', 'terminal', 'wasteland'] as const;
export type Theme = (typeof THEMES)[number];

export interface Ctx {
  snap: Snapshot | null;
  error: string | null;
  page: number;
  api: BridgeApi;
  theme: Theme;
  /** bumps to force a camera refresh */
  camTick: number;
  /** which of snap.security.cameras is shown */
  camIdx: number;
  /** SECURITY live mode: refresh the camera back-to-back instead of every 20s */
  camLive: boolean;
  toast: string | null;
  /** Cursor on the CONTROL page. */
  cursor: number;
  /** CONTROL row waiting for a confirming second press (index), or null. */
  armed: number | null;
}

const W_ = 576;
const ROW = 31; // firmware line pitch, measured on hardware

// ── theme chrome ─────────────────────────────────────────────────────────────
interface Frame {
  /** body top / bottom (exclusive) */
  top: number; bottom: number;
  rows: number;
  /** a non-classic theme (has a status bar) */
  terminal: boolean;
  caps: (t: string) => string;
  /** header + status bar; `bar` = the page's status segments, most important first */
  chrome(bar: string[]): Spec[];
}

const TABS = ['HOME', 'CLIM', 'PWR', 'SEC', 'CTRL'];
const J = '  │  ';

function frame(ctx: Ctx): Frame {
  const { time } = clock(Date.now(), ctx.snap?.timezone);
  const top = 36, bottom = 252, rows = Math.floor((bottom - top) / ROW);
  const alert = ctx.error ? `▲ OFFLINE` : ctx.toast ? `▶ ${ctx.toast}` : null;
  if (ctx.theme === 'terminal') {
    return {
      top, bottom, rows, terminal: true, caps: (t) => t,
      chrome: (bar) => [
        {
          kind: 'text', id: 1, name: 'hdr', x: 0, y: 0, w: W_, h: 32, color: 4, border: 2, pad: 3,
          content: TABS.map((t, i) => (i === ctx.page ? `[${t}]` : ` ${t} `)).join('  '),
        },
        {
          kind: 'text', id: 7, name: 'bar', x: 0, y: 256, w: W_, h: 32, color: 3, border: 2, pad: 3,
          content: ctx.error ? `▲ OFFLINE${J}${fit(ctx.error, 300)}` : alert ?? `${bar.join(J)}${J}${time}`,
        },
      ],
    };
  }
  if (ctx.theme === 'wasteland') {
    const seg = (id: number, x: number, w: number, content: string, color = 4): Spec =>
      ({ kind: 'text', id, name: `seg${id}`, x, y: 256, w, h: 32, color, border: 3, pad: 3, content });
    return {
      top, bottom, rows, terminal: true, caps: (t) => t.toUpperCase(),
      chrome: (bar) => [
        {
          kind: 'text', id: 1, name: 'hdr', x: 0, y: 0, w: W_, h: 32, color: 4, pad: 3,
          content: `━ ${TABS.map((t, i) => (i === ctx.page ? `[ ${t} ]` : t)).join(' ━ ')} ━━━━━━━━`,
        },
        seg(7, 0, 236, alert ?? (bar[0] ?? '').toUpperCase()),
        seg(8, 240, 236, (bar[1] ?? '').toUpperCase(), 3),
        seg(9, 480, 96, time, 3),
      ],
    };
  }
  const tabs = PAGES.map((_, i) => (i === ctx.page ? '●' : '○')).join(' ');
  const status = ctx.error ? '  ▲ OFFLINE' : ctx.toast ? `  ${ctx.toast}` : '';
  return {
    top: 40, bottom: 288, rows: 8, terminal: false, caps: (t) => t,
    chrome: () => [{ kind: 'text', id: 1, name: 'hdr', x: 0, y: 0, w: W_, h: 32, color: 4, content: `▌${PAGES[ctx.page]}   ${tabs}   ${time}${status}` }],
  };
}

function emptyPage(ctx: Ctx): PageSpec {
  const f = frame(ctx);
  const boot = ctx.theme === 'wasteland'
    ? `*** HOMESTEAD OS  BIOS 2.0.77 ***
64K RAM SYSTEM   38911 BYTES FREE

> MOUNT HOLOTAPE ....... OK
> UPLINK TO HOME HUB ... ${ctx.error ? 'NO SIGNAL' : 'SEARCHING'}
${ctx.error ? `> ${ctx.error.toUpperCase()}
> SET ACCESS KEY ON PHONE. PRESS TO RETRY.` : '> PLEASE STAND BY'}`
    : f.terminal
    ? `HOME-LINK OS  v1.0\n> DISPLAY ............ OK\n> LINK BRIDGE ........ ${ctx.error ? 'FAILED' : '...'}\n${ctx.error ? `> ${ctx.error}\n> SET ACCESS KEY ON PHONE. PRESS TO RETRY.` : '> SYNC HOME ASSISTANT'}`
    : ctx.error
      ? `Cannot reach your HA bridge.\n\n${ctx.error}\n\nOpen the app on your phone to set\nthe bridge access key.  Press to retry.`
      : 'Connecting to Home Assistant...';
  return {
    key: `empty:${ctx.theme}`,
    items: [...f.chrome(['BOOT', ctx.error ? 'NO LINK' : 'LINKING']), { kind: 'text', id: 2, name: 'msg', x: 16, y: f.top + 8, w: 544, h: f.bottom - f.top - 8, capture: true, content: boot }],
  };
}

export function buildPage(ctx: Ctx): PageSpec {
  const s = ctx.snap;
  if (!s) return emptyPage(ctx);
  const f = frame(ctx);
  const p = ((): PageSpec => {
    switch (PAGES[ctx.page]) {
      case 'HOME': return home(ctx, s, f);
      case 'CLIMATE': return climate(ctx, s, f);
      case 'ENERGY': return energy(ctx, s, f);
      case 'SECURITY': return security(ctx, s, f);
      case 'CONTROL': return control(ctx, s, f);
    }
  })();
  return { ...p, key: `${p.key}:${ctx.theme}` };
}

// ── HOME: everything that matters in one glance ─────────────────────────────
function home(ctx: Ctx, s: Snapshot, f: Frame): PageSpec {
  const w = s.weather, e = s.energy;
  const home = s.people.filter((p) => p.home).length;
  const people = s.people.length ? `${s.people.map((p) => (p.home ? '●' : '○')).join('')}  ${home}/${s.people.length}` : '--';
  const K = ['INSIDE', 'OUTSIDE', 'POWER', 'SOLAR', 'TODAY', 'ALARM', 'PEOPLE'];
  const V = [
    `${fmtT(s.indoor.temp)}  ${s.indoor.humidity != null ? Math.round(s.indoor.humidity) + '%' : ''}`,
    w ? `${fmtT(w.temp)}  ${fit(COND[w.cond] || w.cond, 120)}` : '--',
    `${fmtW(e.power)}  ${meter((e.power ?? 0) / e.powerMax, 5)}`,
    fmtW(e.solar),
    e.today != null ? `${e.today.toFixed(1)} kWh` : '--',
    alarmShort(s.security.alarm),
    people,
  ];
  const chartBottom = f.top + 144;
  const alertLines = Math.max(1, Math.floor((f.bottom - chartBottom - 6) / ROW));
  const alerts = s.alerts.length
    ? s.alerts.slice(0, alertLines).map((a) => `▲ ${fit(f.caps(a), 260)}`).join('\n')
    : `● ALL CLEAR\n${s.lightsOn} lights on · ${s.security.openCount} open`;
  const bar = [`PWR ${meter((e.power ?? 0) / e.powerMax, 4)} ${fmtW(e.power)}`, s.alerts.length ? `▲ ${s.alerts.length} ALERT${s.alerts.length > 1 ? 'S' : ''}` : '● ALL CLEAR', `HOME ${home}/${s.people.length}`];
  return {
    key: 'home',
    items: [
      ...f.chrome(bar),
      { kind: 'text', id: 2, name: 'k', x: 8, y: f.top, w: 92, h: f.bottom - f.top, color: 2, content: K.map(f.caps).join('\n') },
      { kind: 'text', id: 3, name: 'v', x: 100, y: f.top, w: 184, h: f.bottom - f.top, capture: true, content: V.join('\n') },
      { kind: 'image', id: 4, name: 'chart', x: 288, y: f.top, w: 288, h: 144, key: `p${Math.floor(s.ts / 60000)}`, load: () => ctx.api.chart('power', 288, 144) },
      { kind: 'text', id: 5, name: 'alerts', x: 288, y: chartBottom + 4, w: 288, h: f.bottom - chartBottom - 4, color: s.alerts.length ? 4 : 2, content: alerts },
    ],
  };
}

// ── CLIMATE: one row per room — temperature, then what the AC is doing ──────
// Rows read like a sentence: "主卧  26°  ▼ cool → 24°". When a unit is off its
// stored setpoint is meaningless, so we show only "○ off" and no target.
const MODE: Record<string, string> = { heat: '▲ heat', cool: '▼ cool', heat_cool: '● auto', auto: '● auto', dry: '● dry', fan_only: '● fan' };
function climateState(r: Snapshot['rooms'][number]) {
  const mode = r.mode ?? r.action;
  if (!mode || mode === 'off' || mode === 'unavailable') return { on: false, txt: mode === 'unavailable' ? '- n/a' : '○ off', tgt: '' };
  const running = r.action === 'heating' || r.action === 'cooling' || r.action === 'drying' || r.action === 'fan';
  const txt = (MODE[mode] ?? `● ${mode}`) + (running ? '' : ' (idle)');
  const tgt = r.target != null && mode !== 'fan_only' && mode !== 'dry' ? `→ ${Math.round(r.target)}°` : '';
  return { on: true, txt, tgt };
}
function climate(ctx: Ctx, s: Snapshot, f: Frame): PageSpec {
  const all = s.rooms;
  const temps = all.map((r) => r.temp).filter((t): t is number => t != null);
  const avg = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null;
  const on = all.map(climateState).filter((x) => x.on).length;
  const range = temps.length ? `${fmtT(Math.min(...temps))}-${fmtT(Math.max(...temps))}` : '';
  if (!all.length) return { key: 'climate', items: [...f.chrome(['NO CLIMATE']), { kind: 'text', id: 2, name: 'k', x: 8, y: f.top, w: 560, h: 100, capture: true, content: 'No climate entities' }] };

  if (f.terminal) {
    // Two columns of four rooms (name │ "26.0°  ○ off"); the summary lives in the status bar.
    const rows = Math.min(4, f.rows);
    const col = (rooms: typeof all, x: number, id: number, capture: boolean): TextSpec[] => {
      const h = f.bottom - f.top;
      const val = (r: (typeof all)[number]) => {
        const c = climateState(r);
        return `${fmtT(r.temp)}  ${c.on ? `${c.txt.split(' ')[0]} ${c.tgt.replace('→ ', '') || c.txt.split(' ')[1]}` : c.txt}`;
      };
      return [
        { kind: 'text', id, name: `k${id}`, x, y: f.top, w: 96, h, color: 2, content: rooms.map((r) => fit(f.caps(r.label), 88)).join('\n') },
        { kind: 'text', id: id + 1, name: `v${id}`, x: x + 96, y: f.top, w: 188, h, capture, content: rooms.map(val).map(f.caps).join('\n') },
      ];
    };
    const left = all.slice(0, rows), right = all.slice(rows, rows * 2);
    return {
      key: 'climate',
      items: [
        ...f.chrome([`AVG ${fmtT(avg)}  ${range}`, `AC ON ${on}/${all.length}`]),
        ...col(left, 8, 2, true),
        ...(right.length ? col(right, 292, 4, false) : []),
      ],
    };
  }

  const rooms = all.slice(0, 7);
  const st = rooms.map(climateState);
  return {
    key: 'climate',
    items: [
      ...f.chrome([]),
      { kind: 'text', id: 2, name: 'sum', x: 8, y: 38, w: 568, h: 32, color: 2, content: `avg ${fmtT(avg)}   ${range}   AC on ${on}/${all.length}` },
      { kind: 'text', id: 3, name: 'k', x: 8, y: 72, w: 150, h: 216, color: 2, content: rooms.map((r) => fit(r.label, 140)).join('\n') },
      { kind: 'text', id: 4, name: 't', x: 158, y: 72, w: 90, h: 216, capture: true, content: rooms.map((r) => fmtT(r.temp)).join('\n') },
      { kind: 'text', id: 5, name: 'm', x: 248, y: 72, w: 200, h: 216, content: st.map((x) => x.txt).join('\n') },
      { kind: 'text', id: 6, name: 'tg', x: 448, y: 72, w: 128, h: 216, content: st.map((x) => x.tgt).join('\n') },
    ],
  };
}

// ── ENERGY: live gauge + 24h curve ──────────────────────────────────────────
function energy(ctx: Ctx, s: Snapshot, f: Frame): PageSpec {
  const e = s.energy;
  const peak = Math.max(...e.history.filter((x): x is number => x != null), 0);
  const net = e.power != null && e.solar != null ? e.power - e.solar : null;
  const netTxt = net == null ? '--' : (net < 0 ? '↑ ' : '↓ ') + fmtW(Math.abs(net));
  const bucket = Math.floor(s.ts / 30000);
  const y = f.top + (f.terminal ? 0 : -2);
  const below = y + 148;
  return {
    key: 'energy',
    items: [
      ...f.chrome([`LOAD ${meter((e.power ?? 0) / e.powerMax, 4)} ${fmtW(e.power)}`, `SUN ${fmtW(e.solar)}`]),
      { kind: 'image', id: 2, name: 'gauge', x: 4, y, w: 144, h: 144, key: `g${bucket}`, load: () => ctx.api.chart('gauge', 144, 144) },
      {
        kind: 'text', id: 3, name: 'now', x: 8, y: below, w: 148, h: f.bottom - below,
        content: f.terminal ? spark(e.history, 10) : `LOAD  ${fmtW(e.power)}\nSUN   ${fmtW(e.solar)}\n${spark(e.history, 10)}`,
      },
      { kind: 'image', id: 4, name: 'chart', x: 156, y, w: 288, h: 144, key: `c${Math.floor(s.ts / 60000)}`, load: () => ctx.api.chart('power', 288, 144) },
      { kind: 'text', id: 5, name: 'axis', x: 156, y: below, w: 288, h: 60, color: 2, content: f.caps(f.terminal ? '24h ───────── now\n━ load   ─ solar' : '24h ─────────────── now\n━ load    ─ solar') },
      {
        kind: 'text', id: 6, name: 'stat', x: 452, y, w: 124, h: f.bottom - y, capture: true,
        content: `TODAY\n${e.today != null ? e.today.toFixed(1) + ' kWh' : '--'}\nPEAK\n${fmtW(peak || null)}\nNET\n${netTxt}`,
      },
    ],
  };
}

// ── SECURITY: locks / openings + live camera ────────────────────────────────
function security(ctx: Ctx, s: Snapshot, f: Frame): PageSpec {
  const sec = s.security;
  const rows: [string, string][] = [['ALARM', alarmShort(sec.alarm)]];
  for (const l of sec.locks) rows.push([l.label, l.locked ? '● locked' : '○ UNLOCKED']);
  // open doors/windows first, so they survive the row limit
  for (const o of [...sec.openings].sort((a, b) => Number(b.open) - Number(a.open))) rows.push([o.label, o.open ? '○ OPEN' : '● shut']);
  const n = Math.min(9, f.rows);
  const cams = sec.cameras ?? (sec.camera ? [{ id: sec.camera, label: sec.camera.replace('camera.', '') }] : []);
  const i = cams.length ? ((ctx.camIdx % cams.length) + cams.length) % cams.length : 0;
  const cam = cams[i];
  const bar = [`ALARM ${alarmShort(sec.alarm)}`, `${sec.openCount} OPEN  ${cam ? `CAM ${i + 1}/${cams.length}${ctx.camLive ? ' ●LIVE' : ''}` : ''}`];
  const items: Spec[] = [
    ...f.chrome(bar),
    { kind: 'text', id: 2, name: 'k', x: 8, y: f.top, w: 140, h: f.bottom - f.top, color: 2, content: rows.slice(0, n).map((r) => fit(f.caps(r[0]), 132)).join('\n') },
    { kind: 'text', id: 3, name: 'v', x: 148, y: f.top, w: 136, h: f.bottom - f.top, capture: true, content: rows.slice(0, n).map((r) => f.caps(r[1])).join('\n') },
  ];
  if (cam) {
    // all-caps themes are wider: keep the hint on one line
    const hint = f.terminal
      ? (ctx.camLive ? '● live  hold = stop' : cams.length > 1 ? 'press next  hold live' : 'hold = live')
      : (ctx.camLive ? '● LIVE   hold = stop' : cams.length > 1 ? 'press = next   hold = live' : 'press = refresh   hold = live');
    const capY = f.top + 150;
    items.push(
      { kind: 'image', id: 4, name: 'cam', x: 288, y: f.top, w: 288, h: 144, key: `cam:${cam.id}:${ctx.camTick}`, load: () => ctx.api.cameraPng(288, 144, cam.id) },
      {
        kind: 'text', id: 5, name: 'cap', x: 288, y: capY, w: 288, h: f.bottom - capY, color: 2,
        content: f.terminal ? f.caps(`▶ ${fit(cam.label, 250)}\n${hint}`) : `▶ ${fit(cam.label, 170)}  ${i + 1}/${cams.length}\n${clock(Date.now(), s.timezone).time}\n${hint}`,
      },
    );
  }
  return { key: 'security', items };
}

// ── CONTROL: our own cursor over text containers ────────────────────────────
// Not a native list: rebuilding a list resets its cursor on G2 hardware. Text
// containers are patched in place, so cursor and states update without a rebuild.
function control(ctx: Ctx, s: Snapshot, f: Frame): PageSpec {
  const ROWS = f.rows;
  const all = s.controls;
  const n = all.length;
  const cur = Math.max(0, Math.min(n - 1, ctx.cursor));
  // scroll window that keeps the cursor visible
  const top = Math.max(0, Math.min(n - ROWS, cur - Math.floor(ROWS / 2)));
  const rows = all.slice(top, top + ROWS);
  const pos = n ? `${cur + 1}/${n}` : '';
  const more = `${top > 0 ? '▲' : ' '}${top + ROWS < n ? '▼' : ' '}`;
  const armed = ctx.armed === cur ? all[cur] : null;
  const ask = armed ? (armed.on == null ? 'press again = RUN' : `press again = ${armed.on ? 'OFF' : 'ON'}`) : null;
  const state = (c: (typeof all)[number], i: number) => {
    if (top + i === ctx.armed) return c.on == null ? '? run' : c.on ? '? → off' : '? → ON';
    return c.on == null ? '▷ run' : c.on ? '● ON' : '○ off';
  };
  const chrome: Spec[] = f.terminal
    ? f.chrome([`${pos} ${more}`, ask ?? 'press x2 = toggle'])
    : [
      { kind: 'text', id: 1, name: 'hdr', x: 0, y: 0, w: 490, h: 32, color: 4, content: `▌CONTROL   ${ctx.toast ?? ask ?? 'press x2 = toggle   double = back'}` },
      { kind: 'text', id: 6, name: 'pos', x: 496, y: 0, w: 80, h: 32, color: 2, content: `${pos} ${more}` },
    ];
  const h = f.bottom - f.top;
  return {
    key: 'control',
    items: [
      ...chrome,
      { kind: 'text', id: 3, name: 'cur', x: 8, y: f.top, w: 28, h, content: rows.map((_, i) => (top + i === cur ? (ctx.armed === cur ? '?' : '▶') : '')).join('\n') },
      { kind: 'text', id: 4, name: 'st', x: 36, y: f.top, w: 86, h, content: rows.map((c, i) => f.caps(state(c, i))).join('\n') },
      {
        kind: 'text', id: 5, name: 'lbl', x: 122, y: f.top, w: 454, h, capture: true,
        content: n ? rows.map((c) => fit(f.caps(c.label), 440)).join('\n') : 'No controls configured.\nAdd entities.controls in the bridge config.',
      },
    ],
  };
}
