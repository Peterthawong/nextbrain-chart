/**
 * Browser-style chart tabs in the top bar.
 * - Public mode: fixed tabs BTCUSDT 15m and ETHUSDT 15m (Binance only).
 * - Pro mode (?pro=1): add/close tabs for other symbols/timeframes, persisted in localStorage.
 *   Its first tabs are gold and XYZ100 from Hyperliquid (see OWNER_TABS).
 * Switching a tab calls chart.setMarket({ symbol, timeframe }) on the single workspace chart;
 * per-symbol drawings are handled by drawingsPerSymbol.js.
 */
import { parseSymbol } from './marketData.js';

export const PUBLIC_TABS = [
  { id: 'public-btc', ticker: 'BTCUSDT', symbol: 'binance:BTCUSDT', timeframe: '15' },
  { id: 'public-eth', ticker: 'ETHUSDT', symbol: 'binance:ETHUSDT', timeframe: '15' },
];
/**
 * Owner mode starts with these. Both are Hyperliquid perpetuals that trade around the clock, so prices differ
 * from a broker's XAUUSD and US100. XYZ100 is that venue's own index of 100 large US companies, not the Nasdaq-100.
 */
const OWNER_TABS = [['hyperliquid:xyz:GOLD', '240'], ['hyperliquid:xyz:XYZ100', '15']];
const OWNER_TABS_KEY = 'nb_owner_markets';
const TAB_NAMES = { 'hyperliquid:xyz:GOLD': 'ทอง', 'hyperliquid:xyz:XYZ100': 'XYZ100' };
const TAB_TIMEFRAMES = ['1', '5', '15', '30', '60', '240', '1D', '1W'];
const STORAGE_PREFIX = 'nb_pro_tabs_';

function fmtTf(tf) {
  const s = String(tf ?? '');
  if (/^\d+$/.test(s)) return s === '60' ? '1h' : s === '240' ? '4h' : `${s}m`;
  return s || '15m';
}

function makeTab(symbol, timeframe = '15', fallbackProvider = 'binance', id = null) {
  const raw = String(symbol || '').trim();
  const parsed = parseSymbol(raw, fallbackProvider);
  let provider = parsed.provider;
  let ticker = parsed.ticker;
  if (provider === 'binance') ticker = ticker.toUpperCase();
  const normalizedSymbol = `${provider}:${ticker}`;
  return {
    id: id || `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    ticker,
    provider,
    symbol: normalizedSymbol,
    timeframe: String(timeframe || '15'),
  };
}

function storageKey(mode) {
  return `${STORAGE_PREFIX}${mode === 'mt5' ? 'mt5' : 'binance'}`;
}

function loadProState(mode) {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(mode)) ?? 'null');
    if (!raw || !Array.isArray(raw.tabs) || !raw.tabs.length) return null;
    const tabs = raw.tabs
      .filter((t) => t && t.symbol)
      .map((t) => makeTab(t.symbol, t.timeframe || '15', mode === 'mt5' ? 'mt5' : 'binance', t.id || null));
    if (!tabs.length) return null;
    const activeId = tabs.some((t) => t.id === raw.activeId) ? raw.activeId : tabs[0].id;
    return { tabs, activeId };
  } catch {
    return null;
  }
}

function saveProState(mode, tabs, activeId) {
  try {
    localStorage.setItem(storageKey(mode), JSON.stringify({
      tabs: tabs.map(({ id, symbol, timeframe }) => ({ id, symbol, timeframe })),
      activeId,
    }));
  } catch { /* storage unavailable */ }
}

function ownerMarketsAdded() {
  try { return localStorage.getItem(OWNER_TABS_KEY) === '1'; } catch { return true; }
}

export function getInitialTabs({ proMode, mode, defaultSymbols = [] }) {
  if (!proMode) {
    return { tabs: PUBLIC_TABS.map((t) => ({ ...t })), activeId: PUBLIC_TABS[0].id };
  }
  const saved = loadProState(mode);
  if (mode !== 'mt5' && !ownerMarketsAdded()) {
    const owner = OWNER_TABS.map(([symbol, timeframe]) => makeTab(symbol, timeframe));
    const others = saved?.tabs ?? defaultSymbols.map((symbol) => makeTab(symbol));
    const known = new Set(others.map((t) => t.symbol));
    const tabs = [...owner.filter((t) => !known.has(t.symbol)), ...others];
    return { tabs, activeId: tabs.find((t) => t.symbol === OWNER_TABS[0][0]).id, ownerMarketsAdded: true };
  }
  if (saved) return saved;
  const fallbackProvider = mode === 'mt5' ? 'mt5' : 'binance';
  const symbols = Array.isArray(defaultSymbols) && defaultSymbols.length
    ? defaultSymbols
    : (mode === 'mt5' ? ['USTECm', 'US500m', 'XAUUSDm', 'EURUSDm'] : ['BTCUSDT', 'ETHUSDT']);
  const seen = new Set();
  const tabs = [];
  for (const sym of symbols) {
    const tab = makeTab(sym, '15', fallbackProvider);
    const key = `${tab.symbol}_${tab.timeframe}`;
    if (seen.has(key)) continue;
    seen.add(key);
    tabs.push(tab);
  }
  if (!tabs.length) tabs.push(makeTab('binance:BTCUSDT', '15', 'binance'));
  return { tabs, activeId: tabs[0].id };
}

const CSS = `
.nbc-chart-tabs{display:flex;align-items:flex-end;gap:2px;height:100%;max-width:100%;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;padding:0 4px}
.nbc-chart-tabs::-webkit-scrollbar{display:none}
.nbc-chart-tab{height:30px;padding:0 10px;display:inline-flex;align-items:center;gap:6px;border:1px solid transparent;border-bottom:0;border-radius:7px 7px 0 0;background:transparent;color:#7f8da3;font:11px/1 system-ui,-apple-system,sans-serif;cursor:pointer;white-space:nowrap;position:relative;bottom:-1px;flex-shrink:0;transition:background .15s,color .15s,border-color .15s}
.nbc-chart-tab:hover{color:#cbd5e1;background:#0d131f}
.nbc-chart-tab.active{background:#111827;color:#f1f5f9;border-color:#25324a;border-bottom:1px solid #111827;font-weight:600}
.nbc-tab-close{width:16px;height:16px;padding:0;display:inline-grid;place-items:center;border:0;border-radius:4px;background:transparent;color:#64748b;font:12px/1 system-ui,sans-serif;cursor:pointer}
.nbc-tab-close:hover:not(:disabled){background:#263247;color:#fff}
.nbc-tab-close:disabled{opacity:.25;cursor:default}
.nbc-tabs-add-wrap{position:relative;display:flex;align-items:flex-end;height:100%;flex-shrink:0}
.nbc-tab-add{height:26px;width:26px;margin:0 2px 3px;display:inline-grid;place-items:center;border:1px solid transparent;border-radius:6px;background:transparent;color:#94a3b8;font:16px/1 system-ui,sans-serif;cursor:pointer}
.nbc-tab-add:hover{background:#141b29;color:#fff;border-color:#2a3142}
.nbc-tab-popover{position:absolute;top:35px;left:50%;transform:translateX(-50%);z-index:90;width:250px;padding:10px;background:#0f141f;border:1px solid #2a3142;border-radius:9px;box-shadow:0 12px 34px #000b;display:none;flex-direction:column;gap:7px;font:11px/1.35 system-ui,sans-serif;color:#cbd5e1}
.nbc-tab-popover.open{display:flex}
.nbc-tab-popover label{display:flex;flex-direction:column;gap:3px;color:#94a3b8;font-size:10px}
.nbc-tab-popover input,.nbc-tab-popover select{background:#0b0e14;color:#e2e8f0;border:1px solid #2a3142;border-radius:5px;padding:5px 7px;font:11px system-ui,sans-serif;min-width:0}
.nbc-tab-popover input:focus,.nbc-tab-popover select:focus{outline:none;border-color:#2563eb}
.nbc-tab-popover-row{display:flex;gap:6px;align-items:flex-end}
.nbc-tab-popover-row label:first-child{flex:1}
.nbc-tab-popover-btns{display:flex;gap:6px;justify-content:flex-end}
.nbc-tab-popover-btns button{padding:5px 9px;border-radius:5px;border:1px solid #2a3142;background:#1e2536;color:#e2e8f0;font:11px system-ui,sans-serif;cursor:pointer}
.nbc-tab-popover-btns button:hover{background:#293349}
.nbc-tab-popover-btns button.primary{background:#2563eb;border-color:#2563eb;color:#fff}
.nbc-tab-popover-btns button.primary:hover{background:#1d4ed8}
@media (max-width:720px){
  .nbc-chart-tab{height:28px;padding:0 8px;font-size:10px}
  .nbc-tab-popover{width:220px}
}
`;

export function mountChartTabs({ ws, proMode, mode, container, tabs, activeId, defaultSymbols = [], ownerMarketsAdded: added = false }) {
  if (!container) return null;
  if (!document.getElementById('nbc-tabs-css')) {
    document.head.append(Object.assign(document.createElement('style'), { id: 'nbc-tabs-css', textContent: CSS }));
  }
  const fallbackProvider = mode === 'mt5' ? 'mt5' : 'binance';
  let stateTabs = tabs.map((t) => ({ ...t }));
  let active = stateTabs.some((t) => t.id === activeId) ? activeId : stateTabs[0].id;
  let switching = false;

  const strip = Object.assign(document.createElement('div'), { className: 'nbc-chart-tabs' });
  container.replaceChildren(strip);

  const normSymbol = (sym) => {
    const p = parseSymbol(String(sym ?? ''), fallbackProvider);
    let ticker = p.ticker;
    if (p.provider === 'binance') ticker = ticker.toUpperCase();
    return `${p.provider}:${ticker}`;
  };

  const persist = () => {
    if (proMode) saveProState(mode, stateTabs, active);
  };

  async function applyMarket(tab, enforce = false) {
    if (!tab) return;
    try {
      const chart = ws.active.chart;
      const currentSymbol = normSymbol(chart.market?.symbol ?? '');
      const currentTf = String(chart.market?.timeframe ?? '');
      if (currentSymbol === tab.symbol && currentTf === String(tab.timeframe)) return;
      switching = true;
      await chart.setMarket({ symbol: tab.symbol, timeframe: String(tab.timeframe) });
    } catch (err) {
      console.warn('[chartTabs] setMarket failed', err?.message || err);
    } finally {
      switching = false;
      if (enforce) renderTabs();
    }
  }

  function activateTab(id, { byUser = true } = {}) {
    const tab = stateTabs.find((t) => t.id === id);
    if (!tab) return;
    const changed = active !== id;
    active = id;
    if (changed || byUser) renderTabs();
    persist();
    if (byUser) void applyMarket(tab);
  }

  function closeTab(id) {
    if (!proMode || stateTabs.length <= 1) return;
    const idx = stateTabs.findIndex((t) => t.id === id);
    if (idx === -1) return;
    stateTabs.splice(idx, 1);
    if (active === id) {
      const next = stateTabs[Math.max(0, idx - 1)] ?? stateTabs[0];
      active = next.id;
      renderTabs();
      persist();
      void applyMarket(next);
    } else {
      renderTabs();
      persist();
    }
  }

  // ---- Pro-only add-tab popover
  let plusWrap = null;
  let popover = null;
  let symbolInput = null;
  let tfSelect = null;

  function buildProAddControls() {
    if (!proMode || plusWrap) return;
    plusWrap = Object.assign(document.createElement('div'), { className: 'nbc-tabs-add-wrap' });
    const addBtn = Object.assign(document.createElement('button'), {
      className: 'nbc-tab-add',
      type: 'button',
      textContent: '+',
      title: 'เพิ่มแท็บกราฟ',
      'aria-label': 'เพิ่มแท็บกราฟ',
    });
    popover = Object.assign(document.createElement('div'), { className: 'nbc-tab-popover', role: 'dialog', 'aria-label': 'เพิ่มแท็บกราฟ' });

    const datalistId = 'nbc-tab-symbol-suggestions';
    const datalist = Object.assign(document.createElement('datalist'), { id: datalistId });
    const suggestions = Array.from(new Set([
      ...(defaultSymbols || []),
      ...(mode === 'mt5' ? ['USTECm', 'US500m', 'XAUUSDm', 'EURUSDm'] : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'PAXGUSDT']),
    ]));
    for (const s of suggestions) datalist.append(Object.assign(document.createElement('option'), { value: s }));

    symbolInput = Object.assign(document.createElement('input'), {
      type: 'text',
      placeholder: mode === 'mt5' ? 'เช่น USTECm / XAUUSDm' : 'เช่น BTCUSDT',
      autocomplete: 'off',
      spellcheck: false,
    });
    symbolInput.setAttribute('list', datalistId);
    tfSelect = Object.assign(document.createElement('select'), {});
    for (const tf of TAB_TIMEFRAMES) {
      tfSelect.append(Object.assign(document.createElement('option'), { value: tf, textContent: fmtTf(tf) }));
    }
    tfSelect.value = '15';

    const addLabel = Object.assign(document.createElement('label'), {}, 'คู่เงิน / Symbol', symbolInput);
    const tfLabel = Object.assign(document.createElement('label'), {}, 'Timeframe', tfSelect);
    const row = Object.assign(document.createElement('div'), { className: 'nbc-tab-popover-row' }, addLabel, tfLabel);

    const cancelBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: 'ยกเลิก' });
    const createBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: 'เพิ่มแท็บ' });
    const buttons = Object.assign(document.createElement('div'), { className: 'nbc-tab-popover-btns' }, cancelBtn, createBtn);

    popover.append(datalist, row, buttons);

    const closePopover = () => {
      popover.classList.remove('open');
      addBtn.classList.remove('active');
    };
    const openPopover = () => {
      popover.classList.add('open');
      addBtn.classList.add('active');
      symbolInput.focus();
    };
    const submit = () => {
      const raw = symbolInput.value.trim();
      if (!raw) { symbolInput.focus(); return; }
      const full = raw.includes(':') ? raw : `${fallbackProvider}:${raw}`;
      const tab = makeTab(full, tfSelect.value || '15', fallbackProvider);
      const dup = stateTabs.find((t) => t.symbol === tab.symbol && String(t.timeframe) === tab.timeframe);
      if (dup) {
        symbolInput.value = '';
        closePopover();
        activateTab(dup.id);
        return;
      }
      stateTabs.push(tab);
      active = tab.id;
      symbolInput.value = '';
      closePopover();
      renderTabs();
      persist();
      void applyMarket(tab);
    };
    addBtn.onclick = (e) => {
      e.stopPropagation();
      if (popover.classList.contains('open')) closePopover();
      else openPopover();
    };
    cancelBtn.onclick = () => closePopover();
    createBtn.onclick = () => submit();
    symbolInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      if (e.key === 'Escape') closePopover();
    });
    tfSelect.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePopover(); });
    popover.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', (e) => {
      if (!popover.classList.contains('open')) return;
      if (!plusWrap.contains(e.target)) closePopover();
    });

    plusWrap.append(addBtn, popover);
    return { closePopover };
  }

  function renderTabs() {
    const nodes = stateTabs.map((tab) => {
      const btn = Object.assign(document.createElement('button'), {
        className: `nbc-chart-tab${tab.id === active ? ' active' : ''}`,
        type: 'button',
        role: 'tab',
        title: `${tab.symbol} · ${fmtTf(tab.timeframe)}`,
      });
      btn.setAttribute('aria-selected', tab.id === active ? 'true' : 'false');
      btn.append(Object.assign(document.createElement('span'), { textContent: `${TAB_NAMES[tab.symbol] ?? tab.ticker} ${fmtTf(tab.timeframe)}` }));
      if (proMode) {
        const close = Object.assign(document.createElement('span'), {
          className: 'nbc-tab-close',
          textContent: '×',
          title: stateTabs.length <= 1 ? 'ต้องมีอย่างน้อย 1 แท็บ' : `ปิดแท็บ ${tab.ticker}`,
          role: 'button',
          'aria-label': `ปิดแท็บ ${tab.ticker}`,
        });
        if (stateTabs.length <= 1) close.style.pointerEvents = 'none';
        close.onclick = (e) => {
          e.stopPropagation();
          if (stateTabs.length <= 1) return;
          closeTab(tab.id);
        };
        btn.append(close);
      }
      btn.onclick = () => activateTab(tab.id);
      return btn;
    });
    if (proMode) {
      buildProAddControls();
      if (plusWrap) nodes.push(plusWrap);
    }
    strip.replaceChildren(...nodes);
  }

  // ---- Sync with chart market changes (Vela built-in symbol/timeframe pickers etc.)
  let unsubMarket = null;
  try {
    const chart = ws.active.chart;
    unsubMarket = chart.on('market:changed', ({ symbol, timeframe } = {}) => {
      if (switching) return;
      const sym = normSymbol(symbol ?? chart.market?.symbol ?? '');
      const tf = String(timeframe ?? chart.market?.timeframe ?? '15');
      const exact = stateTabs.find((t) => normSymbol(t.symbol) === sym && String(t.timeframe) === tf);
      if (exact) {
        if (active !== exact.id) {
          active = exact.id;
          renderTabs();
          persist();
        }
        return;
      }
      if (proMode) {
        // A new market chosen in Vela adds a new tab automatically (pro mode only).
        const tab = makeTab(sym, tf, fallbackProvider);
        stateTabs.push(tab);
        active = tab.id;
        renderTabs();
        persist();
        return;
      }
      // Public mode: enforce Binance BTCUSDT/ETHUSDT + the active tab's timeframe.
      const allowed = PUBLIC_TABS.some((t) => t.symbol === sym);
      if (!allowed || !PUBLIC_TABS.some((t) => t.symbol === sym && String(t.timeframe) === tf)) {
        const current = stateTabs.find((t) => t.id === active) ?? PUBLIC_TABS[0];
        void applyMarket(current, true);
      }
    });
  } catch { /* workspace not ready */ }

  renderTabs();
  if (added) void showOwnerMarkets(active);

  /** First visit in owner mode since the gold tab exists: open it, on a Thai clock. A saved chart layout would win otherwise. */
  async function showOwnerMarkets(goldTab) {
    persist();
    await ws.active.chart.ready();
    ws.setTimezone('Asia/Bangkok');
    activateTab(goldTab);
    try { localStorage.setItem(OWNER_TABS_KEY, '1'); } catch { /* storage unavailable */ }
  }

  return {
    getActiveTab: () => stateTabs.find((t) => t.id === active) ?? stateTabs[0],
    getTabs: () => stateTabs.map((t) => ({ ...t })),
    switchTo: (id) => activateTab(id),
    destroy() {
      try { unsubMarket?.(); } catch { /* ignore */ }
      container.replaceChildren();
    },
  };
}
