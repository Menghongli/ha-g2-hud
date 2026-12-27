// Tiny greyscale raster + PNG encoder (no dependencies).
// The G2 display is 4-bit greyscale rendered green; black = off. We draw in 0..255
// and let the Even app quantise to 16 levels.
import { deflateSync } from 'node:zlib';

export class Gray {
  constructor(w, h) {
    this.w = w | 0;
    this.h = h | 0;
    this.px = new Uint8Array(this.w * this.h);
  }

  // Max-blend so overlapping strokes never darken each other.
  plot(x, y, v) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = y * this.w + x;
    if (v > this.px[i]) this.px[i] = v;
  }

  // Anti-aliased-ish plot for fractional coverage.
  plotAA(x, y, v, cov) { this.plot(x, y, Math.round(v * Math.max(0, Math.min(1, cov)))); }

  fillRect(x, y, w, h, v) {
    for (let j = Math.max(0, y | 0); j < Math.min(this.h, (y + h) | 0); j++)
      for (let i = Math.max(0, x | 0); i < Math.min(this.w, (x + w) | 0); i++) this.plot(i, j, v);
  }

  // Thick line via distance-to-segment test over its bounding box (simple, AA edges).
  line(x0, y0, x1, y1, v, width = 1) {
    const r = width / 2;
    const minX = Math.floor(Math.min(x0, x1) - r - 1), maxX = Math.ceil(Math.max(x0, x1) + r + 1);
    const minY = Math.floor(Math.min(y0, y1) - r - 1), maxY = Math.ceil(Math.max(y0, y1) + r + 1);
    const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy || 1;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        let t = ((x - x0) * dx + (y - y0) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        const px = x0 + t * dx - x, py = y0 + t * dy - y;
        const d = Math.sqrt(px * px + py * py);
        if (d <= r + 0.5) this.plotAA(x, y, v, r + 0.5 - d);
      }
    }
  }

  dashedH(x0, x1, y, v, dash = 2, gap = 4) {
    for (let x = x0; x <= x1; x += dash + gap) this.fillRect(x, y, Math.min(dash, x1 - x + 1), 1, v);
  }

  circle(cx, cy, r, v, fill = true) {
    for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++)
      for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (fill ? d <= r + 0.5 : Math.abs(d - r) <= 0.75) this.plotAA(x, y, v, fill ? r + 0.5 - d : 1);
      }
  }

  // Arc band between radii [r0,r1], angles in radians (0 = +x, clockwise since y grows down).
  arc(cx, cy, r0, r1, a0, a1, shade) {
    const TAU = Math.PI * 2;
    for (let y = Math.floor(cy - r1 - 1); y <= cy + r1 + 1; y++)
      for (let x = Math.floor(cx - r1 - 1); x <= cx + r1 + 1; x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d < r0 - 0.5 || d > r1 + 0.5) continue;
        let a = Math.atan2(y - cy, x - cx);
        while (a < a0) a += TAU;
        while (a > a0 + TAU) a -= TAU;
        if (a > a1) continue;
        const edge = Math.min(d - (r0 - 0.5), r1 + 0.5 - d, 1);
        const v = typeof shade === 'function' ? shade((a - a0) / (a1 - a0 || 1)) : shade;
        this.plotAA(x, y, v, edge);
      }
  }

  toPNG() { return encodePNG(this.w, this.h, this.px); }
}

// ---------- PNG (8-bit greyscale) ----------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** channels: 1 = 8-bit grey, 4 = RGBA. `px` is row-major, `channels` bytes per pixel. */
export function encodePNG(w, h, px, channels = 1) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = channels === 4 ? 6 : 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = w * channels;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(px.buffer, px.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- Charts ----------

/**
 * HUD-style area chart. series[0] = primary (bright line + gradient fill), series[1] = secondary (dim line).
 * Draws a faint dotted grid and a glowing "now" marker on the last sample.
 */
export function areaChart(w, h, series, { pad = 4, grid = true, max } = {}) {
  const g = new Gray(w, h);
  const all = series.flat().filter(Number.isFinite);
  if (!all.length) { g.dashedH(pad, w - pad, h >> 1, 90); return g; }
  const hi = max ?? Math.max(...all, 1) * 1.1;
  const lo = Math.min(0, ...all);
  const X = (i, n) => pad + (i * (w - pad * 2)) / Math.max(1, n - 1);
  const Y = (v) => h - pad - ((v - lo) / (hi - lo || 1)) * (h - pad * 2);

  if (grid) {
    for (let k = 1; k < 4; k++) g.dashedH(pad, w - pad, Math.round(pad + (k * (h - pad * 2)) / 4), 45, 1, 3);
    for (let k = 1; k < 6; k++) {
      const x = Math.round(pad + (k * (w - pad * 2)) / 6);
      for (let y = pad; y < h - pad; y += 4) g.plot(x, y, 45);
    }
  }
  // secondary first (dimmer)
  const s2 = series[1];
  if (s2?.length) for (let i = 1; i < s2.length; i++)
    if (Number.isFinite(s2[i - 1]) && Number.isFinite(s2[i])) g.line(X(i - 1, s2.length), Y(s2[i - 1]), X(i, s2.length), Y(s2[i]), 120, 1.2);

  const s = series[0] || [];
  const n = s.length;
  // gradient fill under the primary curve
  for (let i = 0; i < n - 1; i++) {
    if (!Number.isFinite(s[i]) || !Number.isFinite(s[i + 1])) continue;
    const xa = X(i, n), xb = X(i + 1, n);
    for (let x = Math.ceil(xa); x <= Math.floor(xb); x++) {
      const t = (x - xa) / (xb - xa || 1);
      const yTop = Y(s[i] + (s[i + 1] - s[i]) * t);
      for (let y = Math.ceil(yTop); y <= h - pad; y++) {
        const f = 1 - (y - yTop) / (h - pad - yTop + 1);
        g.plot(x, y, Math.round(20 + 70 * f));
      }
    }
  }
  for (let i = 1; i < n; i++)
    if (Number.isFinite(s[i - 1]) && Number.isFinite(s[i])) g.line(X(i - 1, n), Y(s[i - 1]), X(i, n), Y(s[i]), 255, 2);
  // baseline
  g.fillRect(pad, h - pad, w - pad * 2, 1, 80);
  // now marker
  const last = [...s].reverse().findIndex(Number.isFinite);
  if (last >= 0) {
    const i = n - 1 - last;
    g.circle(X(i, n), Y(s[i]), 5, 70, false);
    g.circle(X(i, n), Y(s[i]), 2.5, 255, true);
  }
  return g;
}

/** 270° ring gauge with ticks; value 0..1. Optional second value as thin inner ring. */
export function ringGauge(size, value, inner) {
  const g = new Gray(size, size);
  const c = size / 2, R = size / 2 - 3, T = Math.max(5, size * 0.09);
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
  // track
  g.arc(c, c, R - T, R, a0, a1, 38);
  // value with brightness ramp
  const v = Math.max(0, Math.min(1, value || 0));
  if (v > 0) g.arc(c, c, R - T, R, a0, a0 + (a1 - a0) * v, (t) => Math.round(110 + 145 * t));
  // ticks
  for (let k = 0; k <= 10; k++) {
    const a = a0 + ((a1 - a0) * k) / 10;
    const r0 = R - T - 4, r1 = R - T - (k % 5 === 0 ? 10 : 7);
    g.line(c + Math.cos(a) * r0, c + Math.sin(a) * r0, c + Math.cos(a) * r1, c + Math.sin(a) * r1, k % 5 === 0 ? 180 : 90, 1);
  }
  if (inner != null && Number.isFinite(inner)) {
    const iv = Math.max(0, Math.min(1, inner));
    const r = R - T - 14;
    g.arc(c, c, r - 2, r, a0, a1, 30);
    if (iv > 0) g.arc(c, c, r - 2, r, a0, a0 + (a1 - a0) * iv, 170);
  }
  // end cap glow
  if (v > 0) {
    const a = a0 + (a1 - a0) * v, rm = R - T / 2;
    g.circle(c + Math.cos(a) * rm, c + Math.sin(a) * rm, T / 2 + 1.5, 255, true);
  }
  return g;
}

/** Horizontal bars (e.g. per-room temperatures). values: [{v, target?}], range [lo,hi]. */
export function barStack(w, h, values, lo, hi) {
  const g = new Gray(w, h);
  const n = Math.max(1, values.length), rowH = h / n;
  values.forEach((it, i) => {
    const y = Math.round(i * rowH + rowH * 0.3), bh = Math.max(3, Math.round(rowH * 0.4));
    g.fillRect(0, y, w, bh, 30);
    const f = Math.max(0, Math.min(1, ((it.v ?? lo) - lo) / (hi - lo || 1)));
    for (let x = 0; x < Math.round(w * f); x++) g.fillRect(x, y, 1, bh, Math.round(90 + 165 * (x / w)));
    if (it.target != null) {
      const tx = Math.round(w * Math.max(0, Math.min(1, (it.target - lo) / (hi - lo || 1))));
      g.fillRect(tx - 1, y - 3, 2, bh + 6, 255);
    }
  });
  return g;
}

/**
 * Even Hub app icon: 24×24 PNG, only #F4F4F4 or transparent, drawn in whole 2×2 blocks.
 * `rows` is a 12×12 bitmap ('#' = lit) that is doubled to 24×24.
 */
export function hubIcon(rows) {
  if (rows.length !== 12 || rows.some((r) => r.length !== 12)) throw new Error('icon bitmap must be 12x12');
  const px = new Uint8Array(24 * 24 * 4);
  for (let y = 0; y < 24; y++)
    for (let x = 0; x < 24; x++)
      if (rows[y >> 1][x >> 1] === '#') px.set([0xf4, 0xf4, 0xf4, 0xff], (y * 24 + x) * 4);
  return encodePNG(24, 24, px, 4);
}
