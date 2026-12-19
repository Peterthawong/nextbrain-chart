/**
 * Pins bot trades and liquidity sweeps on every workspace cell via `chart.marks`.
 * Data: GET /api/marks?symbol&timeframe&days. Marks are not persisted by Vela and are not
 * tied to a symbol, so each cell's set is replaced on `market:changed` and on a 30 s poll
 * (only when the payload actually changed, so the chart never re-snaps for nothing).
 * Replacing marks never touches the viewport, so a scrolled-back chart stays put.
 */
const STYLE = {
  entry_buy:   { shape: 'circle',  color: '#22c55e' },
  entry_sell:  { shape: 'circle',  color: '#ef4444' },
  exit_tp:     { shape: 'diamond', color: '#10b981' },
  exit_sl:     { shape: 'diamond', color: '#f97316' },
  exit_manual: { shape: 'square',  color: '#94a3b8' },
  sweep_bsl:   { shape: 'pin',     color: '#eab308' },
  sweep_ssl:   { shape: 'pin',     color: '#a855f7' },
};
const GROUPS = [
  { id: 'trades', label: 'Trades' },
  { id: 'sweeps', label: 'Sweeps' },
];

export function toVelaMark(m) {
  const style = STYLE[m.type] ?? { shape: 'circle', color: '#64748b' };
  const items = (m.details ?? []).map(([label, value]) => ({ type: 'field', label, value }));
  return {
    id: m.id,
    time: m.time,
    title: m.title,
    tooltip: m.tooltip,
    group: m.group,
    glyph: { shape: style.shape, color: style.color, letter: m.label.slice(0, 2) },
    ...(items.length ? { content: { panel: { items } } } : {}),
  };
}

export function attachMarksOverlay(ws, { pollMs = 30_000, days = 7, apiBase = '' } = {}) {
  const state = new WeakMap(); // chart -> { sig, seq }
  const wired = new WeakSet();
  const saved = JSON.parse(localStorage.getItem('marks.visible') ?? '{"trades":true,"sweeps":true}');

  async function refresh(chart) {
    const { symbol, timeframe } = chart.market;
    if (!symbol || !timeframe) return;
    const st = state.get(chart) ?? { sig: '', seq: 0 };
    state.set(chart, st);
    const seq = ++st.seq;
    try {
      const q = new URLSearchParams({ symbol: symbol.replace(/^[^:]+:/, ''), timeframe, days });
      const res = await fetch(`${apiBase}/api/marks?${q}`);
      if (!res.ok) return;
      const marks = await res.json();
      if (seq !== st.seq) return; // a newer request (symbol/timeframe switch) superseded this one
      const sig = `${symbol}|${timeframe}|${JSON.stringify(marks)}`;
      if (sig === st.sig) return;
      st.sig = sig;
      chart.marks.set(marks.map(toVelaMark));
    } catch { /* backend down: keep what is shown, retry on next poll */ }
  }

  function wire(chart) {
    if (wired.has(chart)) return;
    wired.add(chart);
    for (const g of GROUPS) chart.marks.defineGroup({ ...g, visible: saved[g.id] !== false });
    chart.on('market:changed', () => { state.get(chart) && (state.get(chart).sig = ''); refresh(chart); });
    chart.ready().then(() => refresh(chart));
  }

  const charts = () => ws.cells().map((c) => c.chart);
  charts().forEach(wire);
  ws.on('cell:created', ({ id }) => wire(ws.cell(id).chart));

  const timer = setInterval(() => charts().forEach(refresh), pollMs);

  // ---- tiny control panel: toggles + manual refresh
  const box = document.createElement('div');
  Object.assign(box.style, {
    position: 'fixed', right: '12px', bottom: '44px', zIndex: 50, display: 'flex', gap: '10px',
    alignItems: 'center', padding: '4px 10px', font: '12px system-ui, sans-serif', color: '#cbd5e1',
    background: 'rgba(15,19,28,.85)', border: '1px solid #2a3142', borderRadius: '6px',
  });
  for (const g of GROUPS) {
    const label = document.createElement('label');
    label.style.cssText = 'display:flex;gap:4px;align-items:center;cursor:pointer';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = saved[g.id] !== false;
    cb.onchange = () => {
      saved[g.id] = cb.checked;
      localStorage.setItem('marks.visible', JSON.stringify(saved));
      charts().forEach((c) => c.marks.setGroupVisible(g.id, cb.checked));
    };
    label.append(cb, g.label);
    box.append(label);
  }
  const btn = document.createElement('button');
  btn.textContent = '↻';
  btn.title = 'Refresh marks';
  btn.style.cssText = 'background:none;border:1px solid #2a3142;border-radius:4px;color:inherit;cursor:pointer';
  btn.onclick = () => charts().forEach(refresh);
  box.append(btn);
  document.body.append(box);

  return { refresh: () => charts().forEach(refresh), destroy() { clearInterval(timer); box.remove(); } };
}
