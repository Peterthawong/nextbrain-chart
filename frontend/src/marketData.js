/**
 * Browser-side market data (REST only, no keys, no backend except MT5 mode): candles + last price per
 * provider. Shared by localAlerts.js (price/candle-close watching) and aiTools.js (getCandles).
 * Providers: 'binance' (spot), 'hyperliquid' (perps + HIP-3 such as `xyz:GOLD`), 'mt5' (local FastAPI bridge).
 */
import { mt5Base } from './mt5Bridge.js';

const BINANCE_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api.binance.us'];
const HL_INFO = 'https://api.hyperliquid.xyz/info'; // mainnet (same endpoint Vela's HyperliquidProvider uses)
const PROVIDERS = ['binance', 'hyperliquid', 'mt5'];

/** Split "provider:ticker" (ticker may itself contain ':', e.g. `hyperliquid:xyz:GOLD`). */
export function parseSymbol(symbol, fallbackProvider = 'binance') {
  const i = symbol.indexOf(':');
  if (i > 0 && PROVIDERS.includes(symbol.slice(0, i).toLowerCase())) {
    return { provider: symbol.slice(0, i).toLowerCase(), ticker: symbol.slice(i + 1) };
  }
  // A bare `dex:COIN` can only be a Hyperliquid HIP-3 market.
  return { provider: i > 0 ? 'hyperliquid' : fallbackProvider, ticker: symbol };
}

const MIN_INTERVALS = { 1: '1m', 3: '3m', 5: '5m', 15: '15m', 30: '30m', 60: '1h', 120: '2h', 240: '4h', 480: '8h', 720: '12h' };

/** Vela timeframe ('15', '60', '1D', '1W') -> milliseconds per bar (month ~ 30 days). */
export function tfToMs(tf) {
  const m = /^(\d*)([DWM])?$/i.exec(String(tf));
  if (!m) throw new Error(`timeframe ไม่รองรับ: ${tf}`);
  const n = +m[1] || 1;
  const unit = (m[2] ?? '').toUpperCase();
  return n * { '': 60_000, D: 86_400_000, W: 604_800_000, M: 2_592_000_000 }[unit];
}

/** Vela timeframe -> interval string used by both Binance and Hyperliquid ('15m', '1h', '1d'...). */
export function tfToInterval(tf) {
  const m = /^(\d*)([DWM])?$/i.exec(String(tf));
  if (!m) throw new Error(`timeframe ไม่รองรับ: ${tf}`);
  const n = +m[1] || 1;
  const unit = (m[2] ?? '').toUpperCase();
  if (!unit) { if (MIN_INTERVALS[n]) return MIN_INTERVALS[n]; throw new Error(`timeframe ไม่รองรับ: ${tf}`); }
  if (n !== 1) throw new Error(`timeframe ไม่รองรับ: ${tf}`);
  return { D: '1d', W: '1w', M: '1M' }[unit];
}

let binHost = 0;
async function binanceGet(path) {
  let err;
  for (let i = 0; i < BINANCE_HOSTS.length; i++) {
    const h = (binHost + i) % BINANCE_HOSTS.length;
    try {
      const r = await fetch(BINANCE_HOSTS[h] + path);
      if (!r.ok) { err = new Error(`binance HTTP ${r.status}`); continue; }
      binHost = h;
      return await r.json();
    } catch (e) { err = e; /* geo-block / offline: next host */ }
  }
  throw err ?? new Error('binance unreachable');
}

async function binanceCandles(ticker, timeframe, { startTime, endTime, limit }) {
  const q = new URLSearchParams({ symbol: ticker, interval: tfToInterval(timeframe), limit: String(Math.min(limit, 1000)) });
  if (startTime != null) q.set('startTime', String(Math.floor(startTime)));
  if (endTime != null) q.set('endTime', String(Math.floor(endTime)));
  const rows = await binanceGet(`/api/v3/klines?${q}`);
  return rows.map((k) => ({ time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }));
}

async function hyperliquidCandles(ticker, timeframe, { startTime, endTime, limit }) {
  const end = endTime ?? Date.now();
  const start = startTime ?? end - (limit + 2) * tfToMs(timeframe);
  const r = await fetch(HL_INFO, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'candleSnapshot', req: { coin: ticker, interval: tfToInterval(timeframe), startTime: Math.floor(start), endTime: Math.floor(end) } }),
  });
  if (!r.ok) throw new Error(`hyperliquid HTTP ${r.status}`);
  const rows = await r.json();
  return rows.map((k) => ({ time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v }));
}

async function mt5Candles(ticker, timeframe, { startTime, endTime, limit }) {
  const q = new URLSearchParams({ symbol: ticker, timeframe: String(timeframe), limit: String(limit) });
  if (startTime != null) q.set('from', String(Math.floor(startTime)));
  if (endTime != null) q.set('to', String(Math.floor(endTime)));
  const r = await fetch(`${mt5Base()}/api/history?${q}`); // the bridge on this computer (see mt5Bridge.js)
  if (!r.ok) throw new Error(`mt5 history HTTP ${r.status}`);
  return (await r.json()).map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? b.tick_volume ?? 0 }));
}

const FETCHERS = { binance: binanceCandles, hyperliquid: hyperliquidCandles, mt5: mt5Candles };

/** OHLCV for "provider:ticker" — sorted ascending, de-duplicated, at most `limit` bars. */
export async function fetchCandles({ provider, ticker, timeframe, startTime, endTime, limit = 100 }) {
  const f = FETCHERS[provider];
  if (!f) throw new Error(`provider ไม่รู้จัก: ${provider}`);
  const rows = await f(ticker, timeframe, { startTime, endTime, limit });
  const byTime = new Map(rows.map((b) => [b.time, b]));
  const out = [...byTime.values()].sort((a, b) => a.time - b.time);
  return startTime != null ? out.slice(0, limit) : out.slice(-limit);
}

export async function binancePrice(symbol) {
  try {
    const j = await binanceGet(`/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`);
    const p = parseFloat(j.price);
    return p > 0 ? p : null;
  } catch { return null; }
}

/** Last traded price: close of the newest 1m candle (works for main perps and HIP-3 alike). */
export async function hyperliquidPrice(ticker) {
  try {
    const c = await hyperliquidCandles(ticker, '1', { limit: 3 });
    const p = c.at(-1)?.close;
    return p > 0 ? p : null;
  } catch { return null; }
}

export async function mt5Price(symbol) {
  try { return (await mt5Candles(symbol, '1', { limit: 1 })).at(-1)?.close ?? null; } catch { return null; }
}

const PRICERS = { binance: binancePrice, hyperliquid: hyperliquidPrice, mt5: mt5Price };

/** Latest price for a provider's ticker, or null when unreachable / unknown. */
export const priceFor = (provider, ticker) => (PRICERS[provider] ?? (async () => null))(ticker);
