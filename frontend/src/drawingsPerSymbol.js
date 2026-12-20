/**
 * Per-symbol drawing documents (a "host policy" per the Vela docs).
 * `persist: true` already saves each cell's drawings (lines, boxes, Fib, text...) in localStorage, but
 * keyed by CELL, so changing a cell's symbol would carry old drawings onto the new symbol.
 * Here every chart additionally saves its drawings under `vela.drawings.<symbol>` on each edit and,
 * when its symbol changes, swaps in the document stored for the new symbol (empty if none).
 */
import { parseSymbol } from './marketData.js';

// Key = `vela.drawings.<provider>:<ticker>` (`binance:BTCUSDT`, `hyperliquid:xyz:GOLD`, `hyperliquid:BTC`), so the same
// ticker on two venues never shares a document. Before providers were part of the key it was just `<ticker>`:
// only Binance and MT5 existed then, so for those two the old key is still read when the new one is empty.
const LEGACY_PROVIDERS = new Set(['binance', 'mt5']);

export function drawingsKeys(chart, symbol) {
  let id;
  try { id = chart.data.resolve(symbol); } catch { /* chart without a resolvable provider */ }
  const { provider, ticker } = id ?? parseSymbol(symbol);
  return {
    key: `vela.drawings.${provider}:${ticker}`,
    legacy: LEGACY_PROVIDERS.has(provider) ? `vela.drawings.${ticker}` : null,
  };
}

export function attachDrawingsPerSymbol(ws) {
  const wired = new WeakSet();

  function wire(chart) {
    if (wired.has(chart)) return;
    wired.add(chart);
    let cur = null;
    let timer = null;
    const save = () => {
      if (!cur) return;
      try { localStorage.setItem(drawingsKeys(chart, cur).key, JSON.stringify(chart.drawings.toJSON())); } catch { /* quota */ }
    };
    const later = () => { clearTimeout(timer); timer = setTimeout(save, 300); };
    for (const ev of ['drawing:created', 'drawing:edited', 'drawing:removed', 'drawing:replaced']) chart.on(ev, later);
    window.addEventListener('beforeunload', save);

    chart.on('market:changed', () => {
      const next = chart.market.symbol;
      if (!next || next === cur) return;
      if (cur) { clearTimeout(timer); save(); } // flush the symbol we are leaving
      cur = next;
      const k = drawingsKeys(chart, next);
      const raw = localStorage.getItem(k.key) ?? (k.legacy && localStorage.getItem(k.legacy));
      let doc = null;
      try { doc = raw ? JSON.parse(raw) : null; } catch { /* corrupt: start empty */ }
      chart.drawings.fromJSON(doc); // null/invalid -> empty chart for a symbol with no drawings
    });
    chart.ready().then(() => {
      if (cur) return;
      cur = chart.market.symbol ?? null;
      if (!cur) return;
      const k = drawingsKeys(chart, cur);
      const raw = localStorage.getItem(k.key) ?? (k.legacy && localStorage.getItem(k.legacy));
      if (raw) {
        try {
          const doc = JSON.parse(raw);
          if (doc) chart.drawings.fromJSON(doc);
        } catch { /* corrupt: keep restored workspace drawings */ }
      } else {
        save(); // seed from what persist restored
      }
    });
  }

  ws.cells().forEach((c) => wire(c.chart));
  ws.on('cell:created', ({ id }) => wire(ws.cell(id).chart));
}
