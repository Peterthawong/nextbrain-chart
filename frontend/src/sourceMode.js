/**
 * Data-source mode: "binance" (free, zero-setup, default) or "mt5" (local FastAPI bridge).
 * The choice lives in localStorage `vela.sourceMode`; switching saves it and reloads the page,
 * which is cleaner than hot-swapping four cells. Each mode persists its own workspace document
 * (drawings, layout...) so one mode's symbols never leak into the other.
 */
import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { Mt5Provider } from './mt5Provider.js';

const KEY = 'vela.sourceMode';

export const MODES = {
  binance: {
    label: 'Binance ฟรี',
    persist: 'vela-workspace-binance',
    symbols: ['PAXGUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    cells: {
      gold: { symbol: 'binance:PAXGUSDT' },
      btc: { symbol: 'binance:BTCUSDT' },
      eth: { symbol: 'binance:ETHUSDT' },
      sol: { symbol: 'binance:SOLUSDT' },
    },
    providers: () => ({ binance: () => new BinanceProvider() }),
  },
  mt5: {
    label: 'MT5',
    persist: 'vela-workspace', // unchanged key: keeps the drawings saved before modes existed
    symbols: ['USTECm', 'US500m', 'XAUUSDm', 'EURUSDm'],
    cells: {
      nas: { symbol: 'mt5:USTECm' },
      spx: { symbol: 'mt5:US500m' },
      xau: { symbol: 'mt5:XAUUSDm' },
      eur: { symbol: 'mt5:EURUSDm' },
    },
    providers: () => ({ mt5: () => new Mt5Provider() }),
  },
};

export function getMode() {
  const m = localStorage.getItem(KEY);
  return m in MODES ? m : 'binance';
}

export function mountModeToggle(mode) {
  const box = document.createElement('div');
  Object.assign(box.style, {
    position: 'fixed', right: '130px', bottom: '80px', zIndex: 60, display: 'flex',
    font: '12px system-ui, sans-serif', border: '1px solid #2a3142', borderRadius: '6px',
    overflow: 'hidden', background: 'rgba(15,19,28,.9)',
  });
  for (const [id, m] of Object.entries(MODES)) {
    const b = document.createElement('button');
    b.textContent = m.label;
    b.title = id === 'binance' ? 'ข้อมูลคริปโต/ทองคำฟรีจาก Binance — ไม่ต้องติดตั้งอะไรเพิ่ม' : 'โหมด MetaTrader 5 (ต้องรัน backend บนเครื่องตัวเอง)';
    const on = id === mode;
    b.style.cssText = `padding:4px 10px;border:0;cursor:${on ? 'default' : 'pointer'};font:inherit;` +
      `background:${on ? '#2563eb' : 'transparent'};color:${on ? '#fff' : '#94a3b8'}`;
    b.onclick = () => { if (!on) { localStorage.setItem(KEY, id); location.reload(); } };
    box.append(b);
  }
  document.body.append(box);

  // Minimal feedback link placed cleanly above Vela's bottom range bar (1D 7D 1M ... ทั้งหมด)
  // and clear of the left drawing toolbar, shifting automatically when the Quant sidebar opens.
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
  a.className = 'nbc-feedback';
  a.textContent = 'ส่งความคิดเห็น / แจ้งปัญหา';
  a.href = 'mailto:contact@nextbrainth.com?subject=Feedback%20-%20NextBrain%20Chart';
  a.title = 'contact@nextbrainth.com';
  document.body.append(a);
  return box;
}
