/**
 * Where the MT5 bridge (backend/server.py) is, for the owner's MT5 mode (?pro=1).
 *
 * The bridge runs on the owner's own Windows computer next to the MT5 terminal and answers only that computer.
 * On our site (https) the browser reaches it at 127.0.0.1:8000; Chrome asks once whether the site may reach this
 * computer. A dev server (http, opened by any name) passes /api and /ws on to it, so there it is the page itself.
 */

export const LOCAL_BRIDGE = 'http://127.0.0.1:8000';

const here = () => (typeof location === 'undefined' ? undefined : location);

/** The bridge's origin, or '' for the page itself. */
export function mt5Base({ location: loc = here() } = {}) {
  return loc?.protocol === 'https:' ? LOCAL_BRIDGE : '';
}

/** The WebSocket origin that goes with an API origin ('' = the page itself). */
export function wsBaseOf(apiBase, loc = here()) {
  if (apiBase) return apiBase.replace(/^http/, 'ws');
  return `${loc?.protocol === 'https:' ? 'wss' : 'ws'}://${loc?.host ?? ''}`;
}

/**
 * Ask the bridge whether MT5 is there.
 * @returns {Promise<{ok:true, name?:string} | {ok:false, reason:'bridge'|'origin'|'mt5'}>}
 */
export async function checkBridge(base = mt5Base(), fetchFn = fetch) {
  let res;
  try {
    res = await fetchFn(`${base}/api/health`);
  } catch {
    return { ok: false, reason: 'bridge' }; // not running, or the browser was not allowed to reach this computer
  }
  if (res.status === 403) return { ok: false, reason: 'origin' };
  if (!res.ok) return { ok: false, reason: 'bridge' };
  const body = await res.json().catch(() => ({}));
  return body?.connected ? { ok: true, ...(body.name ? { name: body.name } : {}) } : { ok: false, reason: 'mt5' };
}

/** What to tell the owner, in Thai; null when all is well. */
export function bridgeMessage(result) {
  if (result?.ok) return null;
  switch (result?.reason) {
    case 'mt5': return 'ตัวกลาง MT5 ทำงานแล้ว แต่ MT5 ยังไม่ได้ login หรือยังไม่ได้เชื่อมโบรกเกอร์ เปิด MT5 แล้ว login ค้างไว้ จากนั้นรีเฟรชหน้านี้';
    case 'origin': return 'ตัวกลาง MT5 ไม่ยอมให้เว็บนี้อ่านข้อมูล ตรวจค่า MT5_ALLOWED_ORIGINS ของตัวกลาง แล้วเปิดตัวกลางใหม่';
    default: return 'ยังเชื่อมตัวกลาง MT5 บนเครื่องนี้ไม่ได้ เปิด MT5 แล้วรัน backend/server.py ที่ port 8000 (ถ้า Chrome ถามว่าให้เว็บนี้เข้าถึงอุปกรณ์ในเครือข่ายไหม ให้กดอนุญาต) จากนั้นรีเฟรชหน้านี้';
  }
}

/** A bar over the chart while MT5 mode cannot reach the bridge, with a way back to Binance. */
export async function mountBridgeNotice({ onUseBinance } = {}) {
  const result = await checkBridge();
  const text = bridgeMessage(result);
  if (!text) return result;
  const bar = document.createElement('div');
  bar.setAttribute('role', 'alert');
  bar.style.cssText = 'position:fixed;left:50%;top:72px;transform:translateX(-50%);z-index:50;max-width:640px;'
    + 'padding:10px 14px;border:1px solid #b45309;border-radius:8px;background:#1f1a12;color:#fde7c7;'
    + 'font:13px/1.5 system-ui,sans-serif;display:flex;gap:12px;align-items:flex-start;box-shadow:0 6px 20px rgba(0,0,0,.4)';
  const msg = document.createElement('span');
  msg.textContent = text;
  const back = document.createElement('button');
  back.textContent = 'กลับไปใช้ Binance';
  back.style.cssText = 'flex:none;padding:4px 10px;border:1px solid #475569;border-radius:6px;background:#0f172a;color:#e2e8f0;cursor:pointer';
  back.addEventListener('click', () => onUseBinance?.());
  const close = document.createElement('button');
  close.textContent = '×';
  close.setAttribute('aria-label', 'ปิด');
  close.style.cssText = 'flex:none;border:0;background:transparent;color:#fde7c7;font-size:16px;cursor:pointer';
  close.addEventListener('click', () => bar.remove());
  bar.append(msg, back, close);
  document.body.append(bar);
  return result;
}

// ---------------------------------------------------------------- status light, symbols and the switch (this computer)
/*
 * The light in the top bar, the broker's own symbol names, and the check before the page switches to MT5.
 * The notice above says what to do when the bridge is missing; the light shows the state all the time.
 */
const SYMBOLS_KEY = 'nb_mt5_symbols';
const TABS_KEY = 'nb_pro_tabs_mt5'; // written by chartTabs.js
const DEFAULT_SYMBOLS = ['USTECm', 'US500m', 'XAUUSDm', 'EURUSDm'];
const FIRST_TABS = 4;

const HOW = 'เปิดโปรแกรม MT5 แล้ว login จากนั้นดับเบิลคลิก start-mt5.bat ในโฟลเดอร์โปรเจกต์';
export const MT5_STATES = {
  ok: { label: 'MT5 ต่อแล้ว', help: 'อ่านราคาจาก MT5 ในเครื่องนี้ ระบบนี้ไม่ส่งคำสั่งซื้อขาย' },
  clock: { label: 'MT5 เวลาอาจคลาด', help: 'ตลาดปิดอยู่ จึงยังไม่รู้เวลาของโบรกเกอร์ แท่งเทียนอาจเลื่อนไปหลายชั่วโมง ตั้ง MT5_SERVER_UTC_OFFSET_HOURS ใน backend/.env หรือรอตลาดเปิด' },
  terminal: { label: 'MT5 ยังไม่เชื่อมต่อ', help: 'ตัวเชื่อมทำงานอยู่ แต่ MT5 ยังไม่ได้เปิดหรือยังไม่ได้ login เปิดแล้วจะต่อให้เอง' },
  bridge: { label: 'ไม่พบตัวเชื่อม MT5', help: HOW },
  origin: { label: 'MT5 ไม่ให้เว็บนี้อ่าน', help: 'ตัวเชื่อมปฏิเสธเว็บนี้ ตรวจค่า MT5_ALLOWED_ORIGINS ของตัวเชื่อม แล้วเปิดตัวเชื่อมใหม่' },
};

async function getJson(path) {
  const res = await fetch(`${mt5Base()}${path}`, { signal: AbortSignal.timeout(4000) }); // the bridge on this computer, or the dev server that passes /api on
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json(); // the public site answers with a page, which is no JSON: no bridge either
}

/** @returns {Promise<'ok'|'clock'|'terminal'|'bridge'|'origin'>} */
export async function mt5State() {
  try {
    const res = await fetch(`${mt5Base()}/api/health`, { signal: AbortSignal.timeout(4000) });
    if (res.status === 403) return 'origin'; // the bridge is there but does not let this site in
    if (!res.ok) return 'bridge';
    const health = await res.json(); // the public site answers with a page, which is no JSON: no bridge either
    if (typeof health?.connected !== 'boolean') return 'bridge';
    if (!health.connected) return 'terminal';
    return health.clock_known === false ? 'clock' : 'ok';
  } catch { return 'bridge'; }
}

/** The broker's symbols as last seen, or the ones this was built with. */
export function mt5Symbols() {
  try {
    const saved = JSON.parse(localStorage.getItem(SYMBOLS_KEY));
    if (Array.isArray(saved) && saved.length && saved.every((s) => typeof s === 'string')) return saved;
  } catch { /* storage unavailable or damaged */ }
  return DEFAULT_SYMBOLS;
}
export const mt5FirstSymbols = () => mt5Symbols().slice(0, FIRST_TABS);

/** Learn the broker's symbols, and drop saved tabs that this broker has none of (another account's names). */
export async function prepareMt5() {
  const names = (await getJson('/api/symbols')).map((s) => s?.ticker).filter((t) => typeof t === 'string' && t);
  if (!names.length) return;
  localStorage.setItem(SYMBOLS_KEY, JSON.stringify(names));
  try {
    const tabs = JSON.parse(localStorage.getItem(TABS_KEY))?.tabs;
    if (Array.isArray(tabs) && !tabs.some((t) => names.includes(String(t?.symbol).replace(/^mt5:/, '')))) localStorage.removeItem(TABS_KEY);
  } catch { localStorage.removeItem(TABS_KEY); }
}

/** For the switch: may the page go to MT5 now? Throws with what to do when it may not. */
export async function connectMt5() {
  const state = await mt5State();
  if (state === 'bridge' || state === 'terminal' || state === 'origin') throw new Error(`${MT5_STATES[state].label}\n\n${MT5_STATES[state].help}`);
  await prepareMt5();
}

/** A small light in the top bar. Loads the page again when MT5 comes up after an empty start. */
export function mountMt5Status(container, { every = 5000, reload = () => location.reload() } = {}) {
  const chip = Object.assign(document.createElement('span'), { className: 'nbc-mt5-status' });
  chip.setAttribute('role', 'status');
  chip.style.cssText = 'display:inline-flex;align-items:center;gap:5px;font:11px/1 system-ui,sans-serif;color:#94a3b8;white-space:nowrap;cursor:help';
  const dot = Object.assign(document.createElement('span'), {});
  dot.style.cssText = 'width:7px;height:7px;border-radius:50%';
  const text = document.createElement('span');
  chip.append(dot, text);
  container.append(chip);
  const up = (s) => s === 'ok' || s === 'clock';
  let startedDown = null;
  const check = async () => {
    const state = await mt5State();
    text.textContent = MT5_STATES[state].label;
    chip.title = MT5_STATES[state].help;
    dot.style.background = { ok: '#22c55e', clock: '#eab308' }[state] ?? '#ef4444';
    if (startedDown === null) startedDown = !up(state);
    else if (startedDown && up(state)) { await prepareMt5().catch(() => {}); reload(); return; }
    setTimeout(check, every);
  };
  void check();
  return chip;
}
