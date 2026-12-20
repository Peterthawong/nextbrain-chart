import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { HyperliquidProvider } from '@luxalgo/vela/providers/hyperliquid';
import { registerLocale } from '@luxalgo/vela/plugin';
import th from '@luxalgo/vela/locales/th';
import { MODES, getMode, mountModeToggle, mountFeedbackLink } from './sourceMode.js';
import { mountTopBar } from './topBar.js';
import { mountClearAiDrawingsButton } from './clearAiDrawingsButton.js';
import { isProMode } from './proMode.js';
import { attachMarksOverlay } from './marksOverlay.js';
import { attachAlertsPanel } from './alertsPanel.js';
import { attachDrawingsPerSymbol } from './drawingsPerSymbol.js';
import { initAiTools } from './aiTools.js';
import { mountWatchProposalCard } from './watchProposalCard.js';
import { mountQuantPanel } from './quantPanel.js';
import { installAiToolsDemo } from './aiToolsDemo.js';
import { mountIcPartnersLink } from './partnerLink.js';
import { mountCtraderAuth } from './ctraderAuth.js';
import { mountTransparencyBadge } from './transparencyModal.js';
import { mountLegalFooter } from './legalFooter.js';

registerLocale(th); // Thai UI (menus, drawing tools, settings); our own strings are written in Thai directly

// Owner/family mode (?pro=1) shows MT5 switch + BYOK settings; normal customers are Binance-only.
// cTrader is hidden in ALL modes for now (kept for future XAUUSD phase).
const proMode = isProMode();
if (!proMode) {
  try { if (localStorage.getItem('vela.sourceMode') === 'mt5') localStorage.setItem('vela.sourceMode', 'binance'); } catch { /* storage unavailable */ }
}
const mode = proMode ? getMode() : 'binance';
const cfg = MODES[mode] ?? MODES.binance;
mountTopBar(); // right-side top bar: [ล้างโซน AI] [MT5 switch only in pro] [🔔] [✨ Quant] [ความโปร่งใส]
if (proMode) mountModeToggle(mode); // MT5 switch lives on the top bar (never bottom-right)
const providers = mode === 'binance'
  ? { ...cfg.providers(), hyperliquid: () => new HyperliquidProvider() }
  : cfg.providers();

// 2x2 monitor. Symbols carry the provider prefix so they route straight to it.
const ws = new VelaWorkspace('#app', {
  layout: '4',
  timeframe: '15',
  theme: 'dark',
  locale: 'th',
  live: true,
  cells: cfg.cells,
  providers,
  sync: { crosshair: true },
  persist: cfg.persist, // one saved workspace per mode
});

attachDrawingsPerSymbol(ws); // drawings per symbol, localStorage only (works in both modes)
if (mode === 'mt5') attachMarksOverlay(ws); // bot trades / sweeps come from the MT5 backend; skipped without it
const alerts = attachAlertsPanel(ws, { local: mode === 'binance', symbols: cfg.symbols }); // binance: browser-side alerts
initAiTools(ws); // AI chart tools (V.2 step 1)
mountWatchProposalCard({ create: alerts.create });
mountQuantPanel(ws); // NextBrain Quant AI sidebar (V.2 step 2; BYOK in localStorage)
mountClearAiDrawingsButton(ws); // top-bar clear button for AI/SMC drawings only (user drawings stay)
// --- Hidden in ALL modes for V1.0 (kept for future activation) ---
// mountIcPartnersLink(); // optional IC Markets cTrader link (floating bottom-right)
// mountCtraderAuth(); // cTrader Open API OAuth connect button + ?code callback (hidden even in ?pro=1)
mountFeedbackLink(); // feedback mail link (left-bottom, not over bottom-right chart area)
mountTransparencyBadge(); // transparency / support modal (top bar) — IB link only when VITE_IC_PARTNERS_URL is set
mountLegalFooter(); // footer links: /terms and /privacy (required for Omise storefront review)
installAiToolsDemo(ws); // window.__testAiTools() - temporary

window.ws = ws; // handy for the browser console
