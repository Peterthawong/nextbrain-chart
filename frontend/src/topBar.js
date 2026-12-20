/**
 * Application top bar (36px) + second-row chart toolbar cluster.
 *
 * Top bar:
 *   left   : sidebar toggle (NextBrain Quant) + small logo + "Next Brain"
 *   center : chart tabs container (#nbc-chart-tabs) managed by chartTabs.js
 *   right  : "ความคิดเห็น" dropdown (report issue / feedback via email)
 *
 * Second row (#nbc-topbar-right, kept for existing modules):
 *   [ล้างโซน AI] [mode switch in ?pro=1] [🔔] [+ Quant] [ความโปร่งใส / สนับสนุนเรา]
 */
import { createLogoMark } from './brand.js';

const TOP_BAR_H = 36;
const FOOTER_H = 26;

const CSS = `
:root{--nbc-topbar-h:${TOP_BAR_H}px;--nbc-footer-h:${FOOTER_H}px}
body.nbc-has-topbar #app{margin-top:var(--nbc-topbar-h);height:calc(100% - var(--nbc-topbar-h))}
body.nbc-has-topbar.nbc-has-legal-footer #app{height:calc(100% - var(--nbc-topbar-h) - var(--nbc-footer-h))}

#nbc-app-topbar{
  position:fixed;top:0;left:0;right:0;height:var(--nbc-topbar-h);z-index:66;
  display:flex;align-items:stretch;justify-content:space-between;
  background:#080b11;border-bottom:1px solid #1c2333;
  font:12px/1 system-ui,-apple-system,"Segoe UI",sans-serif;color:#cbd5e1;
  user-select:none;
}
.nbc-topbar-left{display:flex;align-items:center;gap:8px;padding:0 10px;flex-shrink:0}
.nbc-topbar-left-actions{display:flex;align-items:center;gap:5px}
.nbc-topbar-right-side{display:flex;align-items:center;justify-content:flex-end;gap:6px;padding:0 10px;flex-shrink:0;position:relative}
.nbc-topbar-center{flex:1;min-width:0;display:flex;align-items:flex-end;justify-content:center;overflow:hidden}

.nbc-topbar-icon-btn{
  width:28px;height:28px;padding:0;display:inline-grid;place-items:center;flex-shrink:0;
  background:transparent;border:1px solid transparent;border-radius:6px;color:#94a3b8;cursor:pointer;
  transition:background .18s ease,color .18s ease,border-color .18s ease;
}
.nbc-topbar-icon-btn:hover{background:#141b29;color:#f1f5f9}
.nbc-topbar-icon-btn.active{background:#172554;border-color:#2b4a78;color:#fff}
.nbc-topbar-brand{display:inline-flex;align-items:center;gap:6px;color:#e2e8f0;font-weight:600;font-size:12.5px;letter-spacing:.01em;white-space:nowrap}
.nbc-topbar-brand .nbc-logo-mark{opacity:.95}

.nbc-topbar-feedback-btn{
  height:28px;padding:0 8px;display:inline-flex;align-items:center;gap:5px;
  background:transparent;border:1px solid transparent;border-radius:6px;
  color:#94a3b8;font:11.5px system-ui,sans-serif;cursor:pointer;white-space:nowrap;
  transition:background .18s ease,color .18s ease;
}
.nbc-topbar-feedback-btn:hover,.nbc-topbar-feedback-btn.open{background:#141b29;color:#e2e8f0}
.nbc-topbar-feedback-btn svg{opacity:.85}
.nbc-topbar-feedback-btn .nbc-caret{font-size:9px;opacity:.7;margin-left:-1px}
.nbc-feedback-menu{
  position:absolute;top:32px;right:8px;min-width:210px;padding:5px;
  display:none;flex-direction:column;gap:1px;z-index:80;
  background:#0f141f;border:1px solid #2a3142;border-radius:8px;box-shadow:0 10px 30px #000a;
}
.nbc-feedback-menu.open{display:flex}
.nbc-feedback-menu a{
  display:block;padding:7px 9px;border-radius:5px;color:#cbd5e1;text-decoration:none;
  font:11.5px/1.35 system-ui,sans-serif;white-space:nowrap;
}
.nbc-feedback-menu a:hover{background:#1a2234;color:#fff}

/* Custom app actions live in the new Top Bar (row 1) so Vela's own toolbar row 2
   (symbol / timeframe / style / layout / indicators / undo-redo ...) is never covered. */
#nbc-topbar-right{
  position:static; display:flex; align-items:center; justify-content:flex-end; gap:5px;
  flex-wrap:nowrap; pointer-events:auto;
}
#nbc-topbar-right > *{pointer-events:auto}
.nbc-top-btn{
  height:28px; padding:0 9px; display:inline-flex; align-items:center; justify-content:center; gap:5px;
  font:11px/1 system-ui,-apple-system,sans-serif; color:#cbd5e1;
  background:rgba(15,19,28,.92); border:1px solid #2a3142; border-radius:6px;
  cursor:pointer; white-space:nowrap; transition:background .18s ease,border-color .18s ease,color .18s ease;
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
  .nbc-topbar-left{min-width:0;padding:0 6px;gap:5px}
  .nbc-topbar-right-side{min-width:0;padding:0 6px;gap:4px}
  .nbc-topbar-brand span:last-child{display:none}
  #nbc-topbar-right{gap:3px}
  .nbc-top-btn{height:25px;padding:0 6px;font-size:9.5px}
  .nbc-feedback-menu{right:2px}
}
`;

export const TOP_BAR_ID = 'nbc-topbar-right';
export const APP_TOP_BAR_ID = 'nbc-app-topbar';
export const CHART_TABS_ID = 'nbc-chart-tabs';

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
      'aria-label': 'เครื่องมือกราฟด้านบน',
    });
    document.body.append(slot);
  }
  return slot;
}

export function getChartTabsSlot() {
  return document.getElementById(CHART_TABS_ID);
}

export function getTopBarLeftSlot() {
  return document.getElementById('nbc-topbar-left-actions');
}

export function mountTopBar({ onToggleSidebar } = {}) {
  if (!document.getElementById('nbc-topbar-css')) {
    document.head.append(Object.assign(document.createElement('style'), {
      id: 'nbc-topbar-css',
      textContent: CSS,
    }));
  }
  document.body.classList.add('nbc-has-topbar');

  if (document.getElementById(APP_TOP_BAR_ID)) {
    return { element: document.getElementById(APP_TOP_BAR_ID), toolbar: getTopBarSlot(), tabsSlot: getChartTabsSlot() };
  }
  // Custom actions cluster (clear AI / bell / +Quant / transparency / pro mode switch).
  const toolbar = getTopBarSlot();

  const topbar = Object.assign(document.createElement('header'), {
    id: APP_TOP_BAR_ID,
    className: 'nbc-app-topbar',
  });

  // ---- Left: sidebar toggle + logo/brand
  const sidebarBtn = Object.assign(document.createElement('button'), {
    id: 'nbc-sidebar-toggle',
    className: 'nbc-topbar-icon-btn',
    type: 'button',
    title: 'เปิด/ปิด NextBrain Quant',
  });
  sidebarBtn.setAttribute('aria-label', 'เปิด/ปิด NextBrain Quant');
  sidebarBtn.setAttribute('aria-pressed', 'false');
  sidebarBtn.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/><path d="M5.7 9h1.1M5.7 12h1.1M5.7 15h1.1"/></svg>';
  sidebarBtn.onclick = () => onToggleSidebar?.();

  const brand = Object.assign(document.createElement('div'), { className: 'nbc-topbar-brand' });
  brand.append(createLogoMark(20), Object.assign(document.createElement('span'), { textContent: 'Next Brain' }));

  const leftActions = Object.assign(document.createElement('div'), {
    id: 'nbc-topbar-left-actions',
    className: 'nbc-topbar-left-actions',
  });

  const left = Object.assign(document.createElement('div'), { className: 'nbc-topbar-left' });
  left.append(sidebarBtn, brand, leftActions);

  // ---- Center: chart tabs slot
  const tabsSlot = Object.assign(document.createElement('div'), {
    id: CHART_TABS_ID,
    className: 'nbc-topbar-center',
    role: 'tablist',
    'aria-label': 'แท็บกราฟ',
  });

  // ---- Right: feedback dropdown
  const right = Object.assign(document.createElement('div'), { className: 'nbc-topbar-right-side' });
  const feedbackBtn = Object.assign(document.createElement('button'), {
    id: 'nbc-feedback-btn',
    className: 'nbc-topbar-feedback-btn',
    type: 'button',
    title: 'ส่งความคิดเห็นหรือแจ้งปัญหา',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
  });
  feedbackBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><span>ความคิดเห็น</span><span class="nbc-caret">▾</span>';

  const menu = Object.assign(document.createElement('div'), {
    id: 'nbc-feedback-menu',
    className: 'nbc-feedback-menu',
    role: 'menu',
  });
  const itemFeedback = Object.assign(document.createElement('a'), {
    href: 'mailto:contact@nextbrainth.com?subject=Feedback%20-%20Next%20Brain%20Chart',
    textContent: 'ส่งความคิดเห็น / แนะนำฟีเจอร์',
    role: 'menuitem',
  });
  const itemIssue = Object.assign(document.createElement('a'), {
    href: 'mailto:contact@nextbrainth.com?subject=Issue%20Report%20-%20Next%20Brain%20Chart',
    textContent: 'แจ้งปัญหาการใช้งาน',
    role: 'menuitem',
  });
  menu.append(itemFeedback, itemIssue);

  const setMenu = (open) => {
    menu.classList.toggle('open', Boolean(open));
    feedbackBtn.classList.toggle('open', Boolean(open));
    feedbackBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  feedbackBtn.onclick = (e) => {
    e.stopPropagation();
    setMenu(!menu.classList.contains('open'));
  };
  menu.addEventListener('click', () => setMenu(false));
  document.addEventListener('click', (e) => {
    if (!menu.classList.contains('open')) return;
    if (!right.contains(e.target)) setMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setMenu(false);
  });

  right.append(toolbar, feedbackBtn, menu);
  topbar.append(left, tabsSlot, right);
  document.body.append(topbar);

  // Sync sidebar toggle active state with Quant Panel open/close.
  window.addEventListener('nbc:quant-state', (e) => {
    const open = Boolean(e?.detail?.open);
    sidebarBtn.classList.toggle('active', open);
    sidebarBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
  });

  return { element: topbar, toolbar, tabsSlot, sidebarBtn };
}
