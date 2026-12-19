import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { MODES, getMode, mountModeToggle } from './sourceMode.js';
import { attachMarksOverlay } from './marksOverlay.js';
import { attachAlertsPanel } from './alertsPanel.js';
import { attachDrawingsPerSymbol } from './drawingsPerSymbol.js';

// Data source: "binance" (default, free, no backend) or "mt5" (local FastAPI bridge). See sourceMode.js.
const mode = getMode();
const cfg = MODES[mode];

// 2x2 monitor. Symbols carry the provider prefix so they route straight to it.
const ws = new VelaWorkspace('#app', {
  layout: '4',
  timeframe: '15',
  theme: 'dark',
  live: true,
  cells: cfg.cells,
  providers: cfg.providers(),
  sync: { crosshair: true },
  persist: cfg.persist, // one saved workspace per mode
});

attachDrawingsPerSymbol(ws); // drawings per symbol, localStorage only (works in both modes)
if (mode === 'mt5') attachMarksOverlay(ws); // bot trades / sweeps come from the MT5 backend; skipped without it
attachAlertsPanel(ws, { local: mode === 'binance', symbols: cfg.symbols }); // binance: browser-side alerts
mountModeToggle(mode);

window.ws = ws; // handy for the browser console
