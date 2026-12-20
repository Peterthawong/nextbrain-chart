/**
 * Price alerts UI: bottom-right "Alerts" button + drawer (create form, Active/Triggered lists),
 * live toasts + Web Audio beep from WS /ws/alerts. Backend: /api/alerts, /ws/alerts.
 */
import { msg, registerDrawingAction, registerIcon } from '@luxalgo/vela/plugin';
import { createLocalAlerts } from './localAlerts.js';
import { priceFor, parseSymbol } from './marketData.js';
import { isSupported, describeDrawing, drawingToAlert, fibRatios, drawingTag } from './drawingToAlert.js';
import { getTopBarSlot } from './topBar.js';

const COND = { crosses_above: 'ตัดขึ้นเหนือ', crosses_below: 'ตัดลงต่ำกว่า', enters_zone: 'เข้าโซน', close_above: 'แท่งปิดเหนือ', close_below: 'แท่งปิดต่ำกว่า' };
const FORM_COND = ['crosses_above', 'crosses_below', 'enters_zone']; // close_* come from AI watch proposals (they need a timeframe)
const css = `
.al-btn{padding:0 8px;font-size:13px}
.al-badge{min-width:16px;height:16px;padding:0 4px;display:inline-grid;place-items:center;border-radius:999px;background:#eab308;color:#1c1917;font:700 10px/1 system-ui,sans-serif}
.al-badge.zero{background:#334155;color:#cbd5e1}
.al-drawer{position:fixed;top:78px;right:12px;width:340px;max-width:calc(100vw - 24px);max-height:min(70vh,540px);overflow:auto;z-index:60;padding:10px;font:12px system-ui,sans-serif;color:#cbd5e1;background:#0f131c;border:1px solid #2a3142;border-radius:8px;display:none;box-shadow:0 8px 28px #0009}
.al-drawer.open{display:block}
.al-drawer h4{margin:10px 0 4px;font-size:12px;color:#94a3b8;text-transform:uppercase}
.al-drawer form{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.al-drawer input,.al-drawer select{background:#0b0e14;color:#e2e8f0;border:1px solid #2a3142;border-radius:4px;padding:4px;font:inherit;min-width:0}
.al-drawer .full{grid-column:1/3}
.al-drawer button{background:#1e2536;color:inherit;border:1px solid #2a3142;border-radius:4px;padding:3px 8px;cursor:pointer;font:inherit}
.al-row{display:flex;gap:6px;align-items:center;justify-content:space-between;padding:4px 0;border-bottom:1px solid #1a2030}
.al-row.off{opacity:.5}.al-row small{display:block;color:#64748b}
.al-pick{grid-column:1/3;border:1px solid #2a3142;border-radius:4px;max-height:140px;overflow:auto}.al-pick div{padding:4px 6px;cursor:pointer}.al-pick div:hover{background:#1e2536}.al-tag{color:#eab308;margin-right:4px}
.al-toasts{position:fixed;top:78px;right:12px;z-index:70;display:flex;flex-direction:column;gap:8px;max-width:calc(100vw - 24px)}
.al-toast{max-width:320px;padding:10px 12px;font:13px system-ui,sans-serif;color:#fff;background:#7c2d12;border-left:4px solid #eab308;border-radius:6px;box-shadow:0 4px 16px #0008;cursor:pointer}
`;

// ---- Vela drawing toolbar bell (official registerDrawingAction API; registered at import time,
// i.e. before the workspace is constructed). One action per state, gated by `when`:
// outline bell = no alert linked yet, filled bell = an alert already references this drawing.
let panel = null; // set by attachAlertsPanel
const LINKED = (d) => panel?.linked(d.id);
const BELL = '<path d="M8 2a4 4 0 0 0-4 4v2.5L2.5 11v1h11v-1L12 8.5V6a4 4 0 0 0-4-4z"/><path d="M6.5 13.5a1.5 1.5 0 0 0 3 0"/>';
registerIcon('vela-mt5-bell-on', `<g fill="#eab308" stroke="#eab308">${BELL}</g>`);
const SUPPORTED_ONLY = (d) => isSupported(d);
registerDrawingAction({
  id: 'vela-mt5.alert', icon: 'bell', label: msg('vela-mt5.alert', 'สร้างแจ้งเตือนราคา'), order: 100,
  surfaces: ['toolbar', 'menu'], when: (d) => SUPPORTED_ONLY(d) && !LINKED(d),
  run: (ctx, d) => panel?.openFor(ctx, d),
});
registerDrawingAction({
  id: 'vela-mt5.alert-linked', icon: 'vela-mt5-bell-on', label: msg('vela-mt5.alert-linked', 'มี Alert ผูกอยู่แล้ว — กดเพื่อดู/เพิ่ม'), order: 100,
  surfaces: ['toolbar', 'menu'], when: (d) => SUPPORTED_ONLY(d) && LINKED(d),
  run: (ctx, d) => panel?.openFor(ctx, d),
});

export function attachAlertsPanel(ws, { apiBase = '', local = false, symbols: SYMBOLS = ['USTECm', 'US500m', 'XAUUSDm', 'EURUSDm'] } = {}) {
  // local = backend-free mode: alerts live in localStorage and are checked in the browser (no network to our backend)
  let localEngine = null;
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
  let muted = localStorage.getItem('alerts.muted') === '1';
  let alerts = [];
  let actx = null;

  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const remoteApi = async (path, opts) => {
    const r = await fetch(apiBase + path, opts && { headers: { 'Content-Type': 'application/json' }, ...opts });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail ?? r.statusText);
    return r.json();
  };

  const api = (path, opts) => (local ? localEngine.api(path, opts) : remoteApi(path, opts));

  // ---- sound (Web Audio, no files)
  function beep() {
    if (muted) return;
    try {
      actx ??= new (window.AudioContext || window.webkitAudioContext)();
      const t = actx.currentTime;
      [880, 1175, 880].forEach((f, i) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.frequency.value = f; o.type = 'sine';
        g.gain.setValueAtTime(0.2, t + i * 0.18); g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.18 + 0.16);
        o.connect(g).connect(actx.destination); o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.17);
      });
    } catch { /* audio blocked until a user gesture */ }
  }

  // ---- toasts
  const toasts = el('div', { className: 'al-toasts' });
  function toast(a, message) {
    const t = el('div', { className: 'al-toast', textContent: `🔔 ${message ?? a.symbol}` });
    t.onclick = () => t.remove();
    toasts.append(t);
    setTimeout(() => t.remove(), 15_000);
  }

  // ---- top-bar bell button with count badge + drawer
  const btn = el('button', { className: 'nbc-top-btn al-btn', type: 'button', title: 'แจ้งเตือนราคา' });
  const alertBadge = el('span', { className: 'nbc-top-badge al-badge zero', textContent: '0' });
  btn.append(document.createTextNode('🔔'), alertBadge);
  const drawer = el('div', { className: 'al-drawer' });
  btn.onclick = () => { drawer.classList.toggle('open'); if (drawer.classList.contains('open')) actx?.resume?.(); load(); };

  const activeParsed = () => {
    try { return parseSymbol(ws.active.chart.market.symbol, local ? 'binance' : 'mt5'); } catch { return { provider: local ? 'binance' : 'mt5', ticker: SYMBOLS[0] }; }
  };
  const activeSymbol = () => activeParsed().ticker;

  async function latestPrice(symbol, provider = activeParsed().provider) {
    if (local) return priceFor(provider, symbol);
    try {
      const r = await api(`/api/history?${new URLSearchParams({ symbol, timeframe: '1', limit: 1 })}`);
      return r.at(-1)?.close ?? null;
    } catch { return null; }
  }

  function level(a) { return a.condition === 'enters_zone' ? `${a.zone_low} – ${a.zone_high}` : a.price; }

  function row(a) {
    const r = el('div', { className: 'al-row' + (a.status === 'disabled' ? ' off' : '') });
    const info = el('div', {}, a.drawing_type ? el('span', { className: 'al-tag', textContent: drawingTag(a) }) : '', `${a.symbol} · ${COND[a.condition] ?? a.condition} ${level(a)}${a.timeframe ? ` (${a.timeframe})` : ''}`);
    if (a.note) info.append(el('small', { textContent: a.note }));
    if (a.triggered_at) info.append(el('small', { textContent: new Date(a.triggered_at).toLocaleString() }));
    const acts = el('div');
    const mk = (label, fn) => acts.append(el('button', { textContent: label, onclick: async () => { try { await fn(); } catch (e) { alert(e.message); } load(); } }), ' ');
    const patch = (b) => api(`/api/alerts/${a.id}`, { method: 'PATCH', body: JSON.stringify(b) });
    if (a.status === 'triggered') mk('เริ่มใหม่', () => patch({ status: 'active' }));
    else mk(a.status === 'active' ? 'ปิด' : 'เปิด', () => patch({ status: a.status === 'active' ? 'disabled' : 'active' }));
    mk('ลบ', () => api(`/api/alerts/${a.id}`, { method: 'DELETE' }));
    r.append(info, acts);
    return r;
  }

  function render() {
    const act = alerts.filter((a) => a.status !== 'triggered');
    const activeCount = act.filter((a) => a.status === 'active').length;
    alertBadge.textContent = String(activeCount);
    alertBadge.classList.toggle('zero', activeCount === 0);
    btn.title = `แจ้งเตือนราคา (กำลังเฝ้า ${activeCount})`;
    if (!drawer.classList.contains('open')) return;
    const keep = drawer.querySelector('form');
    const form = keep ?? buildForm();
    const mute = el('label', {}, el('input', { type: 'checkbox', checked: muted, onchange: (e) => { muted = e.target.checked; localStorage.setItem('alerts.muted', muted ? '1' : '0'); } }), ' ปิดเสียง ',
      el('button', { textContent: 'ทดสอบ', onclick: () => { const m = muted; muted = false; beep(); muted = m; } }));
    const hint = local ? el('small', { style: 'display:block;color:#64748b;margin-top:4px', textContent: 'แจ้งเตือนทำงานขณะเปิดหน้านี้ไว้เท่านั้น (เช็กทุก 2 วินาที) — โหมดฟรีไม่มี Telegram' }) : '';
    drawer.replaceChildren(form, mute, hint,
      el('h4', { textContent: `กำลังเฝ้า (${act.length})` }), ...act.map(row),
      el('h4', { textContent: `เตือนแล้ว (${alerts.length - act.length})` }), ...alerts.filter((a) => a.status === 'triggered').map(row));
  }

  function buildForm() {
    const sym = el('select', {}, ...SYMBOLS.map((s) => el('option', { value: s, textContent: s })));
    const setSym = (v) => { if (![...sym.options].some((o) => o.value === v)) sym.append(el('option', { value: v, textContent: v })); sym.value = v; };
    setSym(activeSymbol());
    const cond = el('select', {}, ...FORM_COND.map((v) => el('option', { value: v, textContent: COND[v] })));
    const price = el('input', { type: 'number', step: 'any', placeholder: 'ราคา' });
    const lo = el('input', { type: 'number', step: 'any', placeholder: 'โซนล่าง' });
    const hi = el('input', { type: 'number', step: 'any', placeholder: 'โซนบน' });
    const note = el('input', { type: 'text', placeholder: 'โน้ต (เช่น แนวรับสำคัญ)', className: 'full' });
    const sync = () => { const z = cond.value === 'enters_zone'; price.style.display = z ? 'none' : ''; lo.style.display = hi.style.display = z ? '' : 'none'; };
    cond.onchange = sync;
    const add = el('button', { type: 'submit', textContent: 'เพิ่มแจ้งเตือน', className: 'full' });
    let drawing = null; // { id, type } of the picked drawing, sent with the alert
    const fibSel = el('select', { className: 'full', style: 'display:none' });
    let picked = null, lastPrice = null;
    const pick = el('div', { className: 'al-pick', style: 'display:none' });
    const fillFromFib = () => { const a = drawingToAlert(picked, sym.value, lastPrice, { ratio: +fibSel.value }); price.value = a.price; cond.value = a.condition; drawing = { drawing_id: a.drawing_id, drawing_type: a.drawing_type }; };
    fibSel.onchange = fillFromFib;
    // Fill the form from a drawing (picker list or the toolbar bell). `symbol` overrides the symbol dropdown.
    const useDrawing = (d, symbol) => {
      if (symbol) setSym(symbol);
      picked = d;
      const isFib = d.type === 'fibretracement';
      fibSel.style.display = isFib ? '' : 'none';
      if (isFib) { fibSel.replaceChildren(...fibRatios(d).map((r) => el('option', { value: r, textContent: `Fib ${r}` }))); fibSel.value = '0.5'; fillFromFib(); }
      else {
        const a = drawingToAlert(d, sym.value, lastPrice);
        cond.value = a.condition; note.value = a.note; drawing = { drawing_id: a.drawing_id, drawing_type: a.drawing_type };
        if (a.condition === 'enters_zone') { lo.value = a.zone_low; hi.value = a.zone_high; } else price.value = a.price;
      }
      sync(); if (isFib) note.value = d.text?.value ?? '';
    };
    const fromDrawing = el('button', { type: 'button', textContent: 'สร้างจากเส้น/กล่องที่วาด', className: 'full', onclick: async () => {
      if (pick.style.display === '') { pick.style.display = 'none'; return; }
      let chart, list;
      try { chart = ws.active.chart; list = chart.drawings.all().filter(isSupported); } catch { list = []; }
      setSym(activeSymbol());
      lastPrice = await latestPrice(sym.value);
      pick.replaceChildren(...(list.length ? list.map((d) => el('div', { textContent: describeDrawing(d), onclick: () => { pick.style.display = 'none'; useDrawing(d); } })) : [el('div', { textContent: 'ไม่มีเส้น / กล่อง / Fib บนกราฟที่เลือก' })]));
      pick.style.display = '';
    } });
    const f = el('form', {}, sym, cond, price, lo, hi, fromDrawing, pick, fibSel, note, add);
    f.useDrawing = useDrawing; f.setLast = (v) => { lastPrice = v; };
    sync();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const z = cond.value === 'enters_zone';
      const body = { symbol: sym.value, ...(local ? { provider: activeParsed().provider } : {}), condition: cond.value, note: note.value, ...(z ? { zone_low: +lo.value, zone_high: +hi.value } : { price: +price.value }), ...(drawing ?? {}) };
      try { await api('/api/alerts', { method: 'POST', body: JSON.stringify(body) }); price.value = lo.value = hi.value = note.value = ''; drawing = null; fibSel.style.display = 'none'; load(); }
      catch (err) { alert(err.message); }
    };
    return f;
  }

  async function load() { try { alerts = await api('/api/alerts'); render(); } catch { /* backend down */ } }

  // ---- WS /ws/alerts with reconnect
  let sock, retry;
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const base = apiBase ? apiBase.replace(/^http/, 'ws') : `${proto}://${location.host}`;
    sock = new WebSocket(`${base}/ws/alerts`);
    sock.onmessage = (m) => {
      const ev = JSON.parse(m.data);
      if (ev.type !== 'alert_triggered') return;
      toast(ev.alert, ev.message); beep(); load();
    };
    sock.onclose = () => { retry = setTimeout(connect, 3000); };
    sock.onerror = () => sock.close();
  }

  panel = {
    linked: (id) => alerts.some((a) => a.drawing_id === id),
    async openFor(ctx, d) {
      const parsed = parseSymbol((ctx?.chart ?? ws.active.chart).market.symbol, local ? 'binance' : 'mt5');
      const symbol = parsed.ticker;
      drawer.classList.add('open');
      actx?.resume?.();
      await load();
      if (!drawer.querySelector('form')) render(); // backend down: still show the form
      const form = drawer.querySelector('form');
      form.setLast(await latestPrice(symbol, parsed.provider));
      form.useDrawing(d, symbol);
      form.scrollIntoView?.({ block: 'nearest' });
    },
  };
  getTopBarSlot().append(btn);
  document.body.append(drawer, toasts);
  if (local) {
    localEngine = createLocalAlerts({ onTrigger: (a, message) => { toast(a, message); beep(); load(); } });
    btn.title = 'แจ้งเตือนในเบราว์เซอร์: ทำงานขณะเปิดหน้านี้ไว้ (ไม่มี backend / Telegram)';
  }
  load(); if (!local) connect();
  const poll = setInterval(load, 15_000);
  /** Create an alert programmatically (AI watch card). Backend mode only understands the three classic conditions. */
  async function create(body) {
    const b = local ? body : (({ provider, timeframe, ...rest }) => rest)(body);
    const made = await api('/api/alerts', { method: 'POST', body: JSON.stringify(b) });
    await load();
    return made;
  }
  return { reload: load, create, destroy() { clearInterval(poll); clearTimeout(retry); if (sock) { sock.onclose = null; sock.close(); } localEngine?.destroy(); panel = null; btn.remove(); drawer.remove(); toasts.remove(); } };
}
