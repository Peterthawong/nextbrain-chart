/**
 * Per-symbol drawing documents (a "host policy" per the Vela docs).
 * `persist: true` already saves each cell's drawings (lines, boxes, Fib, text...) in localStorage, but
 * keyed by CELL, so changing a cell's symbol would carry old drawings onto the new symbol.
 * Here every chart additionally saves its drawings under `vela.drawings.<symbol>` on each edit and,
 * when its symbol changes, swaps in the document stored for the new symbol (empty if none).
 */
const KEY = (s) => `vela.drawings.${s.replace(/^[^:]+:/, '')}`;

export function attachDrawingsPerSymbol(ws) {
  const wired = new WeakSet();

  function wire(chart) {
    if (wired.has(chart)) return;
    wired.add(chart);
    let cur = null;
    let timer = null;
    const save = () => {
      if (!cur) return;
      try { localStorage.setItem(KEY(cur), JSON.stringify(chart.drawings.toJSON())); } catch { /* quota */ }
    };
    const later = () => { clearTimeout(timer); timer = setTimeout(save, 300); };
    for (const ev of ['drawing:created', 'drawing:edited', 'drawing:removed', 'drawing:replaced']) chart.on(ev, later);
    window.addEventListener('beforeunload', save);

    chart.on('market:changed', () => {
      const next = chart.market.symbol;
      if (!next || next === cur) return;
      if (cur) { clearTimeout(timer); save(); } // flush the symbol we are leaving
      cur = next;
      const raw = localStorage.getItem(KEY(next));
      let doc = null;
      try { doc = raw ? JSON.parse(raw) : null; } catch { /* corrupt: start empty */ }
      chart.drawings.fromJSON(doc); // null/invalid -> empty chart for a symbol with no drawings
    });
    chart.ready().then(() => {
      if (cur) return;
      cur = chart.market.symbol ?? null;
      if (cur && !localStorage.getItem(KEY(cur))) save(); // seed from what persist restored
    });
  }

  ws.cells().forEach((c) => wire(c.chart));
  ws.on('cell:created', ({ id }) => wire(ws.cell(id).chart));
}
