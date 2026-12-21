import { wsBaseOf } from './mt5Bridge.js';

/**
 * Custom Vela DataProvider backed by the FastAPI/MT5 bridge.
 *   getBars       -> GET  /api/history
 *   listSymbols   -> GET  /api/symbols
 *   subscribe     -> WS   /ws/stream/{symbol}/{timeframe}
 */
export class Mt5Provider {
  constructor({ apiBase = '', wsBase } = {}) {
    this.apiBase = apiBase.replace(/\/$/, '');
    // The bridge's own address when it has one; otherwise the page itself (the Vite proxy passes /ws on).
    this.wsBase = wsBase ?? wsBaseOf(this.apiBase);
  }

  info() {
    return {
      name: 'mt5',
      displayName: 'MetaTrader 5',
      capabilities: { enumerate: true, stream: true, symbolInfo: true },
    };
  }

  async listSymbols() {
    const res = await fetch(`${this.apiBase}/api/symbols`);
    if (!res.ok) throw new Error(`symbols: HTTP ${res.status}`);
    return res.json();
  }

  async getSymbolInfo(ticker) {
    return { ticker, timezone: 'Etc/UTC', session: '24x7' };
  }

  /** Ticker/timeframe are read from the arguments on every call (Vela caches and re-calls with ranges). */
  async getBars(ticker, timeframe, range = {}) {
    const q = new URLSearchParams({ symbol: ticker, timeframe: String(timeframe) });
    if (range.limit) q.set('limit', String(range.limit));
    if (range.from != null) q.set('from', String(Math.floor(range.from)));
    if (range.to != null) q.set('to', String(Math.floor(range.to)));

    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`${this.apiBase}/api/history?${q}`);
        if (res.status === 404 || res.status === 400) return []; // unknown symbol/timeframe: not retryable
        if (!res.ok) throw new Error(`history: HTTP ${res.status}`);
        const bars = await res.json();
        // Sorted + de-duplicated by open time, as the provider contract requires.
        const seen = new Map();
        for (const b of bars) seen.set(b.time, b);
        return [...seen.values()].sort((a, b) => a.time - b.time);
      } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
    throw lastErr;
  }

  /** Live candles. Returns an unsubscribe fn; reconnects with backoff until unsubscribed. */
  subscribe(ticker, timeframe, onBar) {
    let ws;
    let closed = false;
    let retry = 0;
    let timer;
    const url = `${this.wsBase}/ws/stream/${encodeURIComponent(ticker)}/${encodeURIComponent(timeframe)}`;

    const connect = () => {
      if (closed) return;
      ws = new WebSocket(url);
      ws.onopen = () => { retry = 0; };
      ws.onmessage = (ev) => {
        try { onBar(JSON.parse(ev.data)); } catch { /* ignore malformed frame */ }
      };
      ws.onclose = () => {
        if (closed) return;
        timer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 15000));
      };
      ws.onerror = () => ws.close();
    };
    connect();

    return () => {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    };
  }
}
