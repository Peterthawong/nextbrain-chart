/**
 * Where the MT5 bridge (backend/server.py) is, for the owner's MT5 mode (?pro=1).
 *
 * The bridge runs on the owner's own Windows computer next to the MT5 terminal. On our site the browser reaches
 * it at 127.0.0.1:8000; Chrome asks once whether the site may reach this computer. The dev server passes /api and
 * /ws on to it, so there it is the page itself. Another address (another computer at home) can be saved in
 * localStorage `nb_mt5_bridge`; the site's content policy allows only 127.0.0.1:8000, so it works until that is
 * enforced.
 */

export const LOCAL_BRIDGE = 'http://127.0.0.1:8000';
const STORE_KEY = 'nb_mt5_bridge';
const DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const here = () => (typeof location === 'undefined' ? undefined : location);
const saved = () => { try { return localStorage.getItem(STORE_KEY); } catch { return null; } };

/** The bridge's origin, or '' for the page itself. */
export function mt5Base({ location: loc = here(), stored = saved() } = {}) {
  if (stored) {
    try {
      const url = new URL(stored);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
    } catch { /* not an address: use the default */ }
  }
  if (!loc) return '';
  return DEV_HOSTS.has(loc.hostname) ? '' : LOCAL_BRIDGE;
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
