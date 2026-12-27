// Camera frame → small greyscale PNG for the dashboard widget (the widget only
// takes PNG, HA cameras serve JPEG). Cover-crops to w×h, box-filters down,
// stretches contrast (0.5th–99.5th percentile, close to the plugin's min–max) so night frames stay readable on
// the 4-bit green display, and adds the same HUD corner ticks as the plugin.
import jpeg from 'jpeg-js';
import { encodePNG } from './raster.js';

export function jpegToThumb(buf, w, h) {
  const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256, maxResolutionInMP: 40 });
  const sw = img.width, sh = img.height, d = img.data;
  // cover crop: largest centred source rect with the target aspect
  const s = Math.min(sw / w, sh / h);
  const cw = w * s, ch = h * s, ox = (sw - cw) / 2, oy = (sh - ch) / 2;
  const lum = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(oy + y * s), y1 = Math.max(y0 + 1, Math.floor(oy + (y + 1) * s));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(ox + x * s), x1 = Math.max(x0 + 1, Math.floor(ox + (x + 1) * s));
      let sum = 0, n = 0;
      // sample at most ~4×4 points per output pixel: plenty for a 100px thumbnail
      const sy = Math.max(1, ((y1 - y0) / 4) | 0), sx = Math.max(1, ((x1 - x0) / 4) | 0);
      for (let yy = y0; yy < y1; yy += sy) for (let xx = x0; xx < x1; xx += sx) {
        const i = (yy * sw + xx) * 4;
        sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++;
      }
      lum[y * w + x] = sum / n;
    }
  }
  const sorted = Float32Array.from(lum).sort();
  const lo = sorted[Math.floor(sorted.length * 0.005)], hi = sorted[Math.floor(sorted.length * 0.995)];
  const k = 255 / Math.max(1, hi - lo);
  const px = new Uint8Array(w * h);
  for (let i = 0; i < px.length; i++) px[i] = Math.max(0, Math.min(255, (lum[i] - lo) * k));
  // HUD corner ticks
  const L = Math.max(4, Math.round(Math.min(w, h) / 8));
  for (let t = 0; t < L; t++) for (const [x, y] of [[t, 0], [0, t], [w - 1 - t, 0], [w - 1, t], [t, h - 1], [0, h - 1 - t], [w - 1 - t, h - 1], [w - 1, h - 1 - t]]) px[y * w + x] = 255;
  return encodePNG(w, h, px, 1);
}

/** Cached thumbnail fetcher: one camera fetch per `ttlMs` no matter how often the widget polls. */
export function thumbCache(ha, ttlMs = 30000) {
  const cache = new Map();
  return async (entity, w, h) => {
    const k = `${entity}:${w}x${h}`;
    const hit = cache.get(k);
    if (hit && Date.now() - hit.t < ttlMs) return hit.png;
    const { type, body } = await ha.cameraSnapshot(entity, { width: Math.max(320, w * 3) });
    if (!/jpe?g/i.test(type)) throw new Error(`camera returned ${type}, expected JPEG`);
    const png = jpegToThumb(body, w, h);
    cache.set(k, { t: Date.now(), png });
    return png;
  };
}
