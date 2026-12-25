import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { HyperliquidProvider } from '@luxalgo/vela/providers/hyperliquid';
import { registerLocale } from '@luxalgo/vela/plugin';
import th from '@luxalgo/vela/locales/th';
import { MODES, getMode, mountModeToggle, setMode } from './sourceMode.js';
import { mountBridgeNotice, mountMt5Status, mt5Base } from './mt5Bridge.js';
import { mountTopBar, getTopBarLeftSlot } from './topBar.js';
import { mountClearAiDrawingsButton } from './clearAiDrawingsButton.js';
import { isProMode } from './proMode.js';
import { getInitialTabs, mountChartTabs } from './chartTabs.js';
import { attachMarksOverlay } from './marksOverlay.js';
import { attachAlertsPanel } from './alertsPanel.js';
import { attachDrawingsPerSymbol } from './drawingsPerSymbol.js';
import { initAiTools } from './aiTools.js';
import { mountWatchProposalCard } from './watchProposalCard.js';
import { mountQuantPanel } from './quantPanel.js';
import { mountIcPartnersLink } from './partnerLink.js';
import { mountCtraderAuth } from './ctraderAuth.js';
import { mountTransparencyBadge } from './transparencyModal.js';
import { mountReplay } from './replay.js';
import { mountLegalFooter } from './legalFooter.js';
import { finishGoogleLogin } from './login.js';

const signIn = finishGoogleLogin(); // first, so the one-time code leaves the address bar at once

registerLocale(th); // Thai UI (menus, drawing tools, settings); our own strings are written in Thai directly

// Owner/family mode (?pro=1) shows MT5 switch + BYOK settings; normal customers are Binance-only.
// cTrader is hidden in ALL modes for now (kept for future XAUUSD phase).
const proMode = isProMode();
if (!proMode) {
  try { if (localStorage.getItem('vela.sourceMode') === 'mt5') localStorage.setItem('vela.sourceMode', 'binance'); } catch { /* storage unavailable */ }
}
const mode = proMode ? getMode() : 'binance';
const cfg = MODES[mode] ?? MODES.binance;

let quantPanel = null;
const topBar = mountTopBar({ onToggleSidebar: () => quantPanel?.toggle?.() });
// Pro-only MT5 switch sits in the left Top Bar group (right side keeps only the 4 core actions).
if (proMode) mountModeToggle(mode, { container: getTopBarLeftSlot() });
if (mode === 'mt5') mountMt5Status(getTopBarLeftSlot());

const providers = mode === 'binance'
  ? { ...cfg.providers(), hyperliquid: () => new HyperliquidProvider() }
  : cfg.providers();

// Single chart + browser-style tabs (public: BTCUSDT/ETHUSDT only; pro: add/close tabs).
const { tabs: initialTabs, activeId, ownerMarketsAdded } = getInitialTabs({
  proMode,
  mode,
  defaultSymbols: cfg.symbols,
});
const activeTab = initialTabs.find((t) => t.id === activeId) ?? initialTabs[0];
const ws = new VelaWorkspace('#app', {
  // '1' (not false) keeps Vela's full toolbar row: symbol, timeframe, style, layout picker,
  // indicators, alerts and undo/redo. Tabs still switch the single active chart via setMarket.
  layout: '1',
  symbol: activeTab.symbol,
  timeframe: activeTab.timeframe,
  theme: 'dark',
  locale: 'th',
  ...(proMode ? { timezone: 'Asia/Bangkok' } : {}), // a clock picked later is saved with the layout
  live: true,
  cells: { main: { symbol: activeTab.symbol, timeframe: activeTab.timeframe } },
  providers,
  sync: { crosshair: true },
  // Public mode has its own persisted document so pro tabs/symbols can never leak into it.
  persist: proMode ? cfg.persist : 'vela-workspace-tabs-public',
});

attachDrawingsPerSymbol(ws); // drawings per symbol, localStorage only (works in both modes)
const bridge = mode === 'mt5' ? mt5Base() : ''; // the MT5 bridge on the owner's computer (see mt5Bridge.js)
if (mode === 'mt5') attachMarksOverlay(ws, { apiBase: bridge }); // bot trades / sweeps come from the MT5 backend; skipped without it
const alerts = attachAlertsPanel(ws, { apiBase: bridge, local: mode === 'binance', symbols: cfg.symbols }); // binance: browser-side alerts
if (mode === 'mt5') mountBridgeNotice({ onUseBinance: () => setMode('binance') }); // says what to do when the bridge is not there
initAiTools(ws); // AI chart tools (V.2 step 1)
mountWatchProposalCard({ create: alerts.create });
quantPanel = mountQuantPanel(ws, { signIn }); // NextBrain Quant AI sidebar (V.2 step 2; BYOK in pro mode)
mountChartTabs({
  ws,
  proMode,
  mode,
  container: topBar.tabsSlot,
  tabs: initialTabs,
  activeId,
  ownerMarketsAdded,
  defaultSymbols: mode === 'mt5' ? cfg.symbols : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'PAXGUSDT'],
});
mountReplay(ws); // ⏪ rewind and reveal bar by bar
mountClearAiDrawingsButton(ws); // toolbar row 2: clear AI/SMC drawings only (user drawings stay)
// --- Hidden in ALL modes for V1.0 (kept for future activation) ---
// mountIcPartnersLink(); // optional IC Markets cTrader link (floating bottom-right)
// mountCtraderAuth(); // cTrader Open API OAuth connect button + ?code callback (hidden even in ?pro=1)
mountTransparencyBadge(); // transparency / support modal (toolbar row 2) — IB link only when VITE_IC_PARTNERS_URL is set
mountLegalFooter(); // footer links: /terms and /privacy (required for Omise storefront review)

// Console helpers for development only; a production build drops this block and its import.
if (import.meta.env.DEV) {
  window.ws = ws;
  import('./aiToolsDemo.js').then(({ installAiToolsDemo }) => installAiToolsDemo(ws)); // window.__testAiTools()
}
