import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { registerLocale } from '@luxalgo/vela/plugin';
import th from '@luxalgo/vela/locales/th';
import { MODES, getMode, mountModeToggle } from './sourceMode.js';
import { attachMarksOverlay } from './marksOverlay.js';
import { attachAlertsPanel } from './alertsPanel.js';
import { attachDrawingsPerSymbol } from './drawingsPerSymbol.js';
import { initAiTools } from './aiTools.js';
import { mountWatchProposalCard } from './watchProposalCard.js';
import { installAiToolsDemo } from './aiToolsDemo.js';

registerLocale(th); // Thai UI (menus, drawing tools, settings); our own strings are written in Thai directly

// Data source: "binance" (default, free, no backend) or "mt5" (local FastAPI bridge). See sourceMode.js.
const mode = getMode();
const cfg = MODES[mode];

// 2x2 monitor. Symbols carry the provider prefix so they route straight to it.
const ws = new VelaWorkspace('#app', {
  layout: '4',
  timeframe: '15',
  theme: 'dark',
  locale: 'th',
  live: true,
  cells: cfg.cells,
  providers: cfg.providers(),
  sync: { crosshair: true },
  persist: cfg.persist, // one saved workspace per mode
});

attachDrawingsPerSymbol(ws); // drawings per symbol, localStorage only (works in both modes)
if (mode === 'mt5') attachMarksOverlay(ws); // bot trades / sweeps come from the MT5 backend; skipped without it
const alerts = attachAlertsPanel(ws, { local: mode === 'binance', symbols: cfg.symbols }); // binance: browser-side alerts
initAiTools(ws); // AI chart tools (V.2 step 1; no LLM wired yet)
mountWatchProposalCard({ create: alerts.create });
installAiToolsDemo(ws); // window.__testAiTools() - temporary
mountModeToggle(mode);

window.ws = ws; // handy for the browser console
