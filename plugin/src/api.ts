import type { Snapshot } from './types';

export class BridgeApi {
  constructor(public base: string, public key: string) {}

  private headers(): HeadersInit {
    return this.key ? { Authorization: `Bearer ${this.key}` } : {};
  }

  async snapshot(): Promise<Snapshot> {
    const r = await fetch(`${this.base}/api/snapshot`, { headers: this.headers(), signal: AbortSignal.timeout(8000) });
    if (r.status === 401) throw new Error('Unauthorized: check access key');
    if (!r.ok) throw new Error(`Bridge ${r.status}`);
    return r.json();
  }

  async bytes(path: string): Promise<Uint8Array> {
    const r = await fetch(`${this.base}${path}`, { headers: this.headers(), signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`Bridge ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }

  chart(kind: 'power' | 'gauge' | 'rooms', w: number, h: number) {
    return this.bytes(`/api/chart/${kind}.png?w=${w}&h=${h}`);
  }

  async service(entity_id: string, service: string, data: Record<string, unknown> = {}) {
    const r = await fetch(`${this.base}/api/service`, {
      method: 'POST',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity_id, service, data }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Bridge ${r.status}`);
  }

  /** Camera frame → greyscale PNG of exactly w×h (cover-crop, contrast stretch). */
  async cameraPng(w: number, h: number, entity?: string): Promise<Uint8Array> {
    const raw = await this.bytes(entity ? `/api/camera?entity=${encodeURIComponent(entity)}` : '/api/camera');
    const bmp = await createImageBitmap(new Blob([raw as BlobPart]));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d')!;
    const s = Math.max(w / bmp.width, h / bmp.height);
    ctx.drawImage(bmp, (w - bmp.width * s) / 2, (h - bmp.height * s) / 2, bmp.width * s, bmp.height * s);
    const img = ctx.getImageData(0, 0, w, h), d = img.data;
    let lo = 255, hi = 0;
    const lum = new Uint8ClampedArray(w * h);
    for (let i = 0; i < w * h; i++) {
      const y = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      lum[i] = y; if (y < lo) lo = y; if (y > hi) hi = y;
    }
    for (let i = 0; i < w * h; i++) {
      const v = ((lum[i] - lo) / (hi - lo || 1)) * 255;
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    // thin HUD frame corners
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
    for (const [x, y, dx, dy] of [[1, 1, 1, 1], [w - 1, 1, -1, 1], [1, h - 1, 1, -1], [w - 1, h - 1, -1, -1]]) {
      ctx.beginPath(); ctx.moveTo(x, y + 14 * dy); ctx.lineTo(x, y); ctx.lineTo(x + 14 * dx, y); ctx.stroke();
    }
    const blob: Blob = await new Promise((res) => cv.toBlob((b) => res(b!), 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  }
}
