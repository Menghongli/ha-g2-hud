// Home Assistant client: WebSocket for live state (with auto-reconnect),
// REST for services, history and camera snapshots. Uses Node ≥22 globals (fetch, WebSocket).

export class HAClient {
  constructor({ url, token, wsUrl }, log = console) {
    this.base = url.replace(/\/+$/, '');
    this.wsUrl = wsUrl || this.base.replace(/^http/, 'ws') + '/api/websocket';
    this.token = token;
    this.log = log;
    this.states = new Map();
    /** entity_id → { area, category, hidden } from HA registries (empty if the token lacks admin rights). */
    this.registry = new Map();
    this.listeners = new Set();
    this.connected = false;
    this._id = 1;
    this._pending = new Map();
    this._retry = 1000;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(entityId) { for (const fn of this.listeners) try { fn(entityId); } catch {} }

  async start() {
    // Prime state over REST so the first request is never empty, then go live.
    try { await this.refreshAll(); } catch (e) { this.log.warn('[ha] initial REST load failed:', e.message); }
    this._connect();
    // Safety net: full resync every 5 min even if WS silently stalls.
    setInterval(() => this.refreshAll().catch(() => {}), 300_000).unref();
  }

  async refreshAll() {
    const list = await this.rest('GET', '/api/states');
    this.states.clear();
    for (const s of list) this.states.set(s.entity_id, s);
    this._emit('*');
  }

  _connect() {
    const wsUrl = this.wsUrl;
    let ws;
    try { ws = new WebSocket(wsUrl); } catch (e) { return this._reconnect(e); }
    this.ws = ws;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: this.token }));
      else if (msg.type === 'auth_ok') {
        this.connected = true; this._retry = 1000;
        this.log.info('[ha] websocket connected, HA', msg.ha_version);
        this._send({ type: 'subscribe_events', event_type: 'state_changed' });
        this.refreshAll().catch(() => {});
        this.loadRegistry();
      } else if (msg.type === 'auth_invalid') {
        this.log.error('[ha] auth invalid — check your long-lived access token');
        ws.close();
      } else if (msg.type === 'event' && msg.event?.event_type === 'state_changed') {
        const { entity_id, new_state } = msg.event.data;
        if (new_state) this.states.set(entity_id, new_state); else this.states.delete(entity_id);
        this._emit(entity_id);
      } else if (msg.type === 'result' && this._pending.has(msg.id)) {
        const { res, rej } = this._pending.get(msg.id);
        this._pending.delete(msg.id);
        msg.success ? res(msg.result) : rej(new Error(msg.error?.message || 'ws error'));
      }
    };
    ws.onclose = () => { this.connected = false; this._reconnect(); };
    ws.onerror = () => {};
  }

  /** Areas + entity metadata, used to name rooms/controls and skip config/diagnostic/hidden entities. */
  async loadRegistry() {
    try {
      const [areas, ents, devs] = await Promise.all(
        ['config/area_registry/list', 'config/entity_registry/list', 'config/device_registry/list'].map((type) => this._send({ type })),
      );
      const areaName = new Map(areas.map((a) => [a.area_id, a.name]));
      const devArea = new Map(devs.map((d) => [d.id, d.area_id]));
      const reg = new Map();
      for (const e of ents) {
        reg.set(e.entity_id, {
          area: areaName.get(e.area_id || devArea.get(e.device_id)) || null,
          category: e.entity_category || null,
          hidden: !!(e.hidden_by || e.disabled_by),
        });
      }
      this.registry = reg;
      this._emit('*');
      this.log.info(`[ha] registry: ${areas.length} areas, ${ents.length} entities`);
    } catch (e) {
      this.log.warn('[ha] registry unavailable (needs an admin token):', e.message);
    }
    clearTimeout(this._regTimer);
    this._regTimer = setTimeout(() => this.loadRegistry(), 600_000);
    this._regTimer.unref?.();
  }

  _reconnect(err) {
    if (err) this.log.warn('[ha] ws error:', err.message);
    setTimeout(() => this._connect(), this._retry).unref?.();
    this._retry = Math.min(this._retry * 2, 30_000);
  }

  _send(payload) {
    const id = this._id++;
    return new Promise((res, rej) => {
      this._pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, ...payload }));
      setTimeout(() => { if (this._pending.delete(id)) rej(new Error('ws timeout')); }, 10_000).unref?.();
    });
  }

  async rest(method, path, body, raw = false) {
    const r = await fetch(this.base + path, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`HA ${method} ${path} → ${r.status}`);
    return raw ? r : r.json();
  }

  callService(domain, service, data) { return this.rest('POST', `/api/services/${domain}/${service}`, data); }

  /** Returns { [entity_id]: [{t, v}] } numeric history since `hours` ago. */
  async history(entityIds, hours = 24) {
    if (!entityIds.length) return {};
    const start = new Date(Date.now() - hours * 3600_000).toISOString();
    const q = `filter_entity_id=${entityIds.join(',')}&minimal_response&no_attributes`;
    const res = await this.rest('GET', `/api/history/period/${encodeURIComponent(start)}?${q}`);
    const out = {};
    for (const series of res) {
      if (!series.length) continue;
      const id = series[0].entity_id;
      out[id] = series
        .map((p) => ({ t: Date.parse(p.last_changed || p.lu * 1000), v: parseFloat(p.state ?? p.s) }))
        .filter((p) => Number.isFinite(p.v));
    }
    return out;
  }

  /** `opts.width/height` ask HA to downscale the JPEG before sending it. */
  async cameraSnapshot(entityId, opts = {}) {
    const q = new URLSearchParams(Object.entries(opts).filter(([, v]) => v).map(([k, v]) => [k, String(Math.round(v))])).toString();
    const r = await this.rest('GET', `/api/camera_proxy/${entityId}${q ? `?${q}` : ''}`, null, true);
    return { type: r.headers.get('content-type') || 'image/jpeg', body: Buffer.from(await r.arrayBuffer()) };
  }
}
