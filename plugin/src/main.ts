import './style.css';
import { waitForEvenAppBridge, OsEventTypeList, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { BridgeApi } from './api';
import { Display, Mirror } from './display';
import { PAGES, THEMES, buildPage, type Ctx, type Theme } from './pages';
import { mountPhoneUi, type PhoneUi } from './phone';

const BRIDGE_URL = (import.meta.env.VITE_BRIDGE_URL as string | undefined)?.replace(/\/+$/, '') || '';
const POLL_MS = 5000;

/** Resolve the Even bridge, or null after a timeout so the page also runs in a desktop browser. */
async function getBridge(): Promise<EvenAppBridge | null> {
  const timeout = <T,>(ms: number) => new Promise<T | null>((r) => setTimeout(() => r(null), ms));
  const b = await Promise.race([waitForEvenAppBridge(), timeout<EvenAppBridge>(2500)]);
  if (!b) return null;
  // The SDK object also exists in a plain browser, where host calls never answer.
  // Probe with a real call so the engine never awaits a dead channel.
  // Without a host the SDK logs "Flutter handler not available" and resolves defaults (uid 0).
  if ('flutter_inappwebview' in window) return b;
  const user = await Promise.race([b.getUserInfo().catch(() => null), timeout<null>(1500)]);
  return user && user.uid ? b : null;
}

async function storeGet(bridge: EvenAppBridge | null, k: string) {
  try { if (bridge) return (await bridge.getLocalStorage(k)) || ''; } catch {}
  return localStorage.getItem(k) || '';
}
async function storeSet(bridge: EvenAppBridge | null, k: string, v: string) {
  localStorage.setItem(k, v);
  // The widget's config reads `bridgeKey` from this storage.
  try { if (bridge) await bridge.setLocalStorage(k, v); } catch {}
}

async function main() {
  const bridge = await getBridge();
  const key = await storeGet(bridge, 'bridgeKey');
  const api = new BridgeApi(BRIDGE_URL, key);

  const ctx: Ctx = { snap: null, error: null, page: 0, api, camTick: 0, camIdx: Number(await storeGet(bridge, 'camIdx')) || 0, camLive: false,
    theme: (THEMES as readonly string[]).includes(await storeGet(bridge, 'theme')) ? (await storeGet(bridge, 'theme')) as Theme : 'classic', toast: null, cursor: 0, armed: null };
  let toastTimer = 0;
  let foreground = true;

  let ui: PhoneUi;
  const mirror = new Mirror(document.getElementById('g2')!);
  const display = new Display(bridge, mirror);

  let rendering: Promise<void> = Promise.resolve();
  const render = () => (rendering = rendering.then(() => display.render(buildPage(ctx))).catch((e) => console.error(e)));

  const toast = (msg: string, ms = 2500) => {
    ctx.toast = msg;
    render();
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { ctx.toast = null; render(); }, ms);
  };

  async function refresh() {
    try {
      ctx.snap = await api.snapshot();
      ctx.error = null;
    } catch (e) {
      ctx.error = (e as Error).message;
    }
    ui.update(ctx);
    render();
  }

  function goto(page: number) {
    ctx.page = (page + PAGES.length) % PAGES.length;
    disarm();
    if (PAGES[ctx.page] === 'SECURITY') ctx.camTick++;
    else ctx.camLive = false; // live mode ends when you leave the camera page
    ui.update(ctx);
    render();
  }

  // CONTROL needs two presses: the first arms the row, a second within ARM_MS fires it.
  // Swiping, leaving the page or waiting it out disarms — stray taps can't switch anything.
  const ARM_MS = 3000;
  let armTimer = 0;
  function disarm() { if (ctx.armed != null) { ctx.armed = null; clearTimeout(armTimer); } }
  function pressControl(index: number) {
    if (ctx.armed === index) { disarm(); render(); return void activate(index); }
    ctx.armed = index;
    clearTimeout(armTimer);
    armTimer = window.setTimeout(() => { ctx.armed = null; render(); }, ARM_MS);
    render();
  }

  async function activate(index: number) {
    const c = ctx.snap?.controls[index];
    if (!c) return;
    const service = c.domain === 'button' ? 'press' : c.on == null ? 'turn_on' : 'toggle';
    try {
      await api.service(c.id, service);
      // Optimistic: flip locally so the list redraws right away, then confirm with the bridge.
      if (c.on != null) c.on = !c.on;
      toast(c.on == null ? `▶ ${c.label}` : `${c.label} → ${c.on ? 'ON' : 'OFF'}`);
      setTimeout(refresh, 600);
    } catch (e) {
      toast(`▲ ${(e as Error).message}`, 4000);
    }
  }

  // ── Input mapping ──────────────────────────────────────────────────────────
  //  swipe down/up : next / previous page
  //  press         : page action (HOME→CONTROL, SECURITY→next camera, CONTROL→arm/confirm toggle, error→retry)
  //  double press  : HOME → exit dialog, elsewhere → back to HOME
  //  long press    : SECURITY → live camera on/off
  type Gesture = 'next' | 'prev' | 'press' | 'double' | 'long';

  // Live camera: fetch the next frame as soon as the previous one reached the
  // glasses (BLE is the bottleneck), at most one every LIVE_MIN_MS.
  const LIVE_MIN_MS = 1500;
  let liveRunning = false;
  async function liveLoop() {
    if (liveRunning) return;
    liveRunning = true;
    try {
      while (ctx.camLive && foreground && PAGES[ctx.page] === 'SECURITY') {
        const t0 = Date.now();
        ctx.camTick++;
        render();
        await display.imagesIdle();
        await new Promise((r) => setTimeout(r, Math.max(0, LIVE_MIN_MS - (Date.now() - t0))));
      }
    } finally { liveRunning = false; }
  }
  function onGesture(g: Gesture) {
    if (Date.now() - display.lastRebuild < 300 && g !== 'double') return;
    const page = PAGES[ctx.page];
    if (g === 'long') {
      if (page !== 'SECURITY') return;
      ctx.camLive = !ctx.camLive;
      toast(ctx.camLive ? '● LIVE' : '○ live off', 1500);
      if (ctx.camLive) void liveLoop();
      return;
    }
    if (g === 'double') {
      if (page === 'HOME') bridge?.shutDownPageContainer(1);
      else goto(0);
      return;
    }
    if (g === 'next' || g === 'prev') {
      if (page === 'CONTROL') {
        const n = ctx.snap?.controls.length ?? 0;
        disarm();
        ctx.cursor = Math.max(0, Math.min(n - 1, ctx.cursor + (g === 'next' ? 1 : -1)));
        return void render();
      }
      return goto(ctx.page + (g === 'next' ? 1 : -1));
    }
    // press
    if (!ctx.snap) return void refresh();
    if (page === 'HOME') return goto(PAGES.indexOf('CONTROL'));
    if (page === 'SECURITY') {
      const n = ctx.snap.security.cameras?.length ?? 1;
      if (n > 1) { ctx.camIdx = (ctx.camIdx + 1) % n; void storeSet(bridge, 'camIdx', String(ctx.camIdx)); }
      ctx.camTick++;
      return void render();
    }
    if (page === 'CONTROL') return pressControl(ctx.cursor);
    refresh();
  }

  bridge?.onEvenHubEvent((ev: EvenHubEvent) => {
    if (ev.textEvent) {
      const t = ev.textEvent.eventType;
      if (t === OsEventTypeList.SCROLL_BOTTOM_EVENT) onGesture('next');
      else if (t === OsEventTypeList.SCROLL_TOP_EVENT) onGesture('prev');
      else if (t === OsEventTypeList.LONG_PRESS_EVENT) onGesture('long');
      return;
    }
    if (ev.sysEvent) {
      const t = ev.sysEvent.eventType ?? OsEventTypeList.CLICK_EVENT;
      switch (t) {
        case OsEventTypeList.CLICK_EVENT: return onGesture('press');
        case OsEventTypeList.DOUBLE_CLICK_EVENT: return onGesture('double');
        case OsEventTypeList.LONG_PRESS_EVENT: return onGesture('long');
        case OsEventTypeList.SCROLL_BOTTOM_EVENT: return onGesture('next');
        case OsEventTypeList.SCROLL_TOP_EVENT: return onGesture('prev');
        case OsEventTypeList.FOREGROUND_ENTER_EVENT: foreground = true; display.invalidateImage('chart'); void liveLoop(); return void refresh();
        case OsEventTypeList.FOREGROUND_EXIT_EVENT: foreground = false; return;
      }
    }
  });

  ui = mountPhoneUi({
    bridgeUrl: BRIDGE_URL,
    hasGlasses: !!bridge,
    initialKey: key,
    onSaveKey: async (k) => { api.key = k; await storeSet(bridge, 'bridgeKey', k); await refresh(); },
    onGesture: (g) => onGesture(g),
    onActivate: (i) => activate(i),
    onPage: (i) => goto(i),
    onTheme: (t) => { ctx.theme = t; void storeSet(bridge, 'theme', t); ui.update(ctx); render(); },
  });

  await refresh();
  // dev conveniences: ?page=2 opens the third page, ?theme=wasteland previews a theme
  const qs = new URLSearchParams(location.search);
  const qTheme = qs.get('theme');
  if (qTheme && (THEMES as readonly string[]).includes(qTheme)) { ctx.theme = qTheme as Theme; ui.update(ctx); render(); }
  const startPage = Number(qs.get('page'));
  if (startPage) goto(startPage);
  setInterval(() => { if (foreground) refresh(); }, POLL_MS);
  // Camera page: refresh the frame every 20s.
  setInterval(() => { if (foreground && !ctx.camLive && PAGES[ctx.page] === 'SECURITY') { ctx.camTick++; render(); } }, 20000);
}

main();
