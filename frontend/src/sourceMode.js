/**
 * Data-source mode: "binance" (free, zero-setup, default) or "mt5" (local FastAPI bridge).
 * The choice lives in localStorage `vela.sourceMode`; switching saves it and reloads the page,
 * which is cleaner than hot-swapping four cells. Each mode persists its own workspace document
 * (drawings, layout...) so one mode's symbols never leak into the other.
 */
import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { Mt5Provider } from './mt5Provider.js';
import { getTopBarSlot } from './topBar.js';
import { connectMt5, mt5Base, mt5FirstSymbols } from './mt5Bridge.js';

const KEY = 'vela.sourceMode';

export const MODES = {
  binance: {
    label: 'Binance ฟรี',
    persist: 'vela-workspace-tabs-binance',
    // Public mode intentionally limited to Binance BTCUSDT / ETHUSDT (see /terms).
    symbols: ['BTCUSDT', 'ETHUSDT'],
    cells: {
      btc: { symbol: 'binance:BTCUSDT' },
      eth: { symbol: 'binance:ETHUSDT' },
    },
    providers: () => ({ binance: () => new BinanceProvider() }),
  },
  mt5: {
    label: 'MT5',
    persist: 'vela-workspace-tabs-mt5',
    get symbols() { return mt5FirstSymbols(); }, // as this broker names them
    providers: () => ({ mt5: () => new Mt5Provider({ apiBase: mt5Base() }) }),
  },
};

/** Switch the data source; the page reloads with it. */
export function setMode(id) {
  localStorage.setItem(KEY, id);
  location.reload();
}

export function getMode() {
  const m = localStorage.getItem(KEY);
  return m in MODES ? m : 'binance';
}

export function mountModeToggle(mode, { container = null } = {}) {
  if (!document.getElementById('nbc-mode-switch-css')) {
    document.head.append(Object.assign(document.createElement('style'), {
      id: 'nbc-mode-switch-css',
      textContent: `
.nbc-mode-switch{display:inline-flex;align-items:center;height:28px;border:1px solid #2a3142;border-radius:6px;overflow:hidden;background:rgba(15,19,28,.92);font:11px/1 system-ui,sans-serif}
.nbc-mode-switch button{height:100%;padding:0 8px;border:0;cursor:pointer;font:inherit;background:transparent;color:#94a3b8}
.nbc-mode-switch button:hover{color:#e2e8f0}
.nbc-mode-switch button.on{background:#2563eb;color:#fff;cursor:default}
@media (max-width:720px){.nbc-mode-switch{height:26px;font-size:10px}.nbc-mode-switch button{padding:0 6px}}
`,
    }));
  }
  const box = document.createElement('div');
  box.className = 'nbc-mode-switch';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'เลือกแหล่งข้อมูลกราฟ');
  for (const [id, m] of Object.entries(MODES)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = m.label;
    b.title = id === 'binance' ? 'ข้อมูลคริปโต/ทองคำฟรีจาก Binance — ไม่ต้องติดตั้งอะไรเพิ่ม' : 'โหมด MetaTrader 5 (ต้องรัน backend บนเครื่องตัวเอง)';
    const on = id === mode;
    if (on) b.className = 'on';
    b.onclick = async () => {
      if (on || b.disabled) return;
      if (id === 'mt5') {
        b.disabled = true;
        b.textContent = 'กำลังต่อ...';
        try { await connectMt5(); } catch (e) { alert(e.message); return; } finally { b.disabled = false; b.textContent = m.label; }
      }
      setMode(id);
    };
    box.append(b);
  }
  (container || getTopBarSlot()).append(box);
  return box;
}

/** Minimal feedback link (mounted independently while the MT5/Binance switch is hidden). */
export function mountFeedbackLink() {
  if (document.getElementById('nbc-feedback-link')) return null;
  // Placed clear of the left drawing toolbar, shifting automatically when the Quant sidebar opens.
  if (!document.getElementById('nbc-feedback-css')) {
    document.head.append(Object.assign(document.createElement('style'), {
      id: 'nbc-feedback-css',
      textContent: `
.nbc-feedback{position:fixed;left:56px;bottom:46px;z-index:60;font:11px system-ui,sans-serif;color:#64748b;text-decoration:none;opacity:.85;padding:2px 6px;border-radius:4px;background:rgba(15,19,28,.75);border:1px solid rgba(42,49,66,.5);transition:left .18s ease,color .15s,opacity .15s}
.nbc-feedback:hover{color:#cbd5e1;opacity:1}
@media (min-width:960px){body.nbq-open .nbc-feedback{left:356px}}
@media (max-width:720px){.nbc-feedback{left:12px;bottom:46px}}
`,
    }));
  }
  const a = document.createElement('a');
  a.id = 'nbc-feedback-link';
  a.className = 'nbc-feedback';
  a.textContent = 'ส่งความคิดเห็น / แจ้งปัญหา';
  a.href = 'mailto:contact@nextbrainth.com?subject=Feedback%20-%20NextBrain%20Chart';
  a.title = 'contact@nextbrainth.com';
  document.body.append(a);
  return a;
}
