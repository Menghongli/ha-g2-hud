// Phone-side UI (inside the Even Realities app WebView): live mirror of the
// glasses, gesture pad, quick controls and the bridge access-key setting.
import { PAGES, type Ctx, type Theme } from './pages';
import { alarmLabel, fmtT, fmtW } from './format';

export interface PhoneUi { update(ctx: Ctx): void }
interface Opts {
  bridgeUrl: string;
  hasGlasses: boolean;
  initialKey: string;
  onSaveKey(k: string): void;
  onGesture(g: 'next' | 'prev' | 'press' | 'double' | 'long'): void;
  onActivate(i: number): void;
  onPage(i: number): void;
  onTheme(t: Theme): void;
}

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function mountPhoneUi(o: Opts): PhoneUi {
  $('#bridge-url').textContent = o.bridgeUrl || '(VITE_BRIDGE_URL not set)';
  $('#glasses-state').textContent = o.hasGlasses ? 'G2 linked' : 'Preview mode';
  $('#glasses-state').classList.toggle('ok', o.hasGlasses);
  const keyInput = $<HTMLInputElement>('#key');
  keyInput.value = o.initialKey;
  $('#save-key').addEventListener('click', () => o.onSaveKey(keyInput.value.trim()));

  $('#themes').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-t]');
    if (b) o.onTheme(b.dataset.t as Theme);
  });

  $('#tabs').innerHTML = PAGES.map((p, i) => `<button data-i="${i}">${p}</button>`).join('');
  $('#tabs').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (b) o.onPage(+b.dataset.i!);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-g]').forEach((b) =>
    b.addEventListener('click', () => o.onGesture(b.dataset.g as 'next')));
  $('#controls').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-c]');
    if (b) { b.classList.add('busy'); o.onActivate(+b.dataset.c!); }
  });

  // Keyboard for desktop dev: ↑/↓ swipe, Enter press, Backspace double press.
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const g = ({ ArrowDown: 'next', ArrowUp: 'prev', Enter: 'press', Backspace: 'double', l: 'long' } as const)[e.key as 'Enter'];
    if (g) { e.preventDefault(); o.onGesture(g); }
  });

  // Scale the 576×288 mirror to the available width.
  const fitMirror = () => {
    const wrap = $('#g2-wrap');
    const s = Math.min(1, wrap.clientWidth / 576);
    $('#g2').style.transform = `scale(${s})`;
    wrap.style.height = `${288 * s}px`;
  };
  window.addEventListener('resize', fitMirror);
  fitMirror();

  return {
    update(ctx) {
      document.querySelectorAll<HTMLElement>('[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === ctx.theme));
      document.body.dataset.theme = ctx.theme;
      document.querySelectorAll('#tabs button').forEach((b, i) => b.classList.toggle('on', i === ctx.page));
      const st = $('#conn');
      st.textContent = ctx.error ? ctx.error : ctx.snap ? (ctx.snap.online ? 'HA live' : 'HA reconnecting') : 'Connecting…';
      st.className = 'chip ' + (ctx.error ? 'bad' : ctx.snap?.online ? 'ok' : '');
      document.body.classList.toggle('needs-key', !!ctx.error && /unauthorized|401/i.test(ctx.error));
      const s = ctx.snap;
      if (!s) return;
      $('#tiles').innerHTML = [
        ['Inside', fmtT(s.indoor.temp), s.indoor.humidity != null ? `${Math.round(s.indoor.humidity)}% RH` : ''],
        ['Power', fmtW(s.energy.power), `solar ${fmtW(s.energy.solar)}`],
        ['Security', alarmLabel(s.security.alarm), `${s.security.openCount} open`],
        ['Alerts', String(s.alerts.length), s.alerts[0] || 'all clear'],
      ].map(([k, v, sub]) => `<div class="tile"><span>${esc(k)}</span><b>${esc(v)}</b><small>${esc(sub)}</small></div>`).join('');
      $('#controls').innerHTML = s.controls.map((c, i) =>
        `<button data-c="${i}" class="ctl ${c.on ? 'on' : ''} ${c.available ? '' : 'na'}">
           <i></i><span>${esc(c.label)}</span><em>${c.on == null ? 'RUN' : c.on ? 'ON' : 'OFF'}</em></button>`).join('');
    },
  };
}
