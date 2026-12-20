/**
 * Shared right-side top bar cluster for V1.0 (replaces old bottom-right floating buttons).
 * Children: [Clear AI drawings] [🔔 alerts] [✨ Quant] [Transparency / support]
 */
const CSS = `
#nbc-topbar-right{
  position:fixed; top:7px; right:12px; z-index:62;
  display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:6px;
  max-width:calc(100vw - 24px); pointer-events:none;
}
#nbc-topbar-right > *{pointer-events:auto}
.nbc-top-btn{
  height:28px; padding:0 9px; display:inline-flex; align-items:center; justify-content:center; gap:5px;
  font:11px/1 system-ui,-apple-system,sans-serif; color:#cbd5e1;
  background:rgba(15,19,28,.92); border:1px solid #2a3142; border-radius:6px;
  cursor:pointer; white-space:nowrap; transition:background .15s,border-color .15s,color .15s;
}
.nbc-top-btn:hover:not(:disabled){background:#1a2234;border-color:#60a5fa;color:#fff}
.nbc-top-btn:disabled{opacity:.4;cursor:default}
.nbc-top-btn.active{background:#1d4ed8;border-color:#2563eb;color:#fff}
.nbc-top-badge{
  min-width:16px; height:16px; padding:0 4px; display:inline-grid; place-items:center;
  border-radius:999px; background:#eab308; color:#1c1917; font:700 10px/1 system-ui,sans-serif;
}
.nbc-top-badge.zero{background:#334155;color:#cbd5e1}
@media (max-width:720px){
  #nbc-topbar-right{top:6px;right:8px;gap:4px}
  .nbc-top-btn{height:26px;padding:0 7px;font-size:10px}
}
`;

export const TOP_BAR_ID = 'nbc-topbar-right';

export function getTopBarSlot() {
  if (!document.getElementById('nbc-topbar-css')) {
    document.head.append(Object.assign(document.createElement('style'), {
      id: 'nbc-topbar-css',
      textContent: CSS,
    }));
  }
  let slot = document.getElementById(TOP_BAR_ID);
  if (!slot) {
    slot = Object.assign(document.createElement('div'), {
      id: TOP_BAR_ID,
      role: 'toolbar',
      'aria-label': 'เครื่องมือด้านบน',
    });
    document.body.append(slot);
  }
  return slot;
}

export function mountTopBar() {
  return getTopBarSlot();
}
