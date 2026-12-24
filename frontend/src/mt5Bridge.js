/**
 * Whether the MT5 bridge on this computer answers, and what this broker calls its symbols. Checked before the page
 * switches to MT5, so nobody lands on an empty chart, and shown in the top bar while in MT5 mode.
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
};

async function getJson(path) {
  const res = await fetch(path, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json(); // the public site answers with a page, which is no JSON: no bridge either
}

/** @returns {Promise<'ok'|'clock'|'terminal'|'bridge'>} */
export async function mt5State() {
  try {
    const health = await getJson('/api/health');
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
  if (state === 'bridge' || state === 'terminal') throw new Error(`${MT5_STATES[state].label}\n\n${MT5_STATES[state].help}`);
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
