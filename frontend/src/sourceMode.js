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
    label: 'Binance (Free)',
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
    b.title = id === 'binance' ? 'Free crypto/gold data straight from Binance — no backend needed' : 'MetaTrader 5 via the local backend';
    const on = id === mode;
    b.style.cssText = `padding:4px 10px;border:0;cursor:${on ? 'default' : 'pointer'};font:inherit;` +
      `background:${on ? '#2563eb' : 'transparent'};color:${on ? '#fff' : '#94a3b8'}`;
    b.onclick = () => { if (!on) { localStorage.setItem(KEY, id); location.reload(); } };
    box.append(b);
  }
  document.body.append(box);
  return box;
}
