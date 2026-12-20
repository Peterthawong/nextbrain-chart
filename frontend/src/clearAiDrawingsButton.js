/**
 * Top-bar button: "ล้างโซน AI" — removes ONLY drawings in aiTools' 'ai-quant' group
 * (SMC Engine zones, AI drawings, auto-created plan boxes). User drawings are never touched.
 * Disabled/faded when there are no AI drawings on any chart.
 */
import { listAiDrawings, clearAiDrawings } from './aiTools.js';
import { getTopBarSlot } from './topBar.js';

export function mountClearAiDrawingsButton(ws) {
  if (document.getElementById('nbc-clear-ai-btn')) return null;

  const btn = Object.assign(document.createElement('button'), {
    id: 'nbc-clear-ai-btn',
    className: 'nbc-top-btn',
    type: 'button',
    textContent: 'ล้างโซน AI',
  });
  btn.title = 'ล้างโซน/ดราฟที่ AI และ SMC Engine วาดไว้ (ไม่กระทบเส้นที่คุณวาดเอง)';

  let resetTimer = null;
  let totalAi = 0;

  const countAiDrawings = () => {
    let total = 0;
    try {
      const cells = ws?.cells?.() ?? [];
      if (cells.length) {
        for (const cell of cells) {
          try { total += listAiDrawings({ cell: cell.id }).length; } catch { /* chart not ready */ }
        }
      } else {
        total = listAiDrawings().length;
      }
    } catch {
      try { total = listAiDrawings().length; } catch { total = 0; }
    }
    return total;
  };

  const refresh = () => {
    totalAi = countAiDrawings();
    if (resetTimer) return; // keep "ล้างแล้ว ✓" flash while active
    btn.disabled = totalAi <= 0;
    btn.classList.toggle('has-drawings', totalAi > 0);
    btn.title = totalAi > 0
      ? `ล้างโซน/ดราฟที่ AI และ SMC Engine วาดไว้ ${totalAi} รายการ (ไม่กระทบเส้นที่คุณวาดเอง)`
      : 'ยังไม่มีดราฟของ AI บนกราฟ';
    btn.setAttribute('aria-label', totalAi > 0 ? `ล้างโซน AI ${totalAi} รายการ` : 'ล้างโซน AI (ไม่มีรายการ)');
  };

  btn.onclick = () => {
    if (countAiDrawings() <= 0) return;
    try {
      const cells = ws?.cells?.() ?? [];
      if (cells.length) {
        for (const cell of cells) {
          try { clearAiDrawings(null, { cell: cell.id }); } catch { /* ignore */ }
        }
      } else {
        clearAiDrawings();
      }
    } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('nbc:ai-drawings-cleared'));
    const previous = btn.textContent;
    btn.textContent = 'ล้างแล้ว ✓';
    btn.disabled = true;
    resetTimer = setTimeout(() => {
      resetTimer = null;
      btn.textContent = previous || 'ล้างโซน AI';
      refresh();
    }, 1200);
    refreshCountSoon();
  };

  function refreshCountSoon() {
    setTimeout(() => { if (!resetTimer) refresh(); }, 0);
  }

  const onChanged = () => refresh();
  window.addEventListener('nbc:ai-drawings-changed', onChanged);
  window.addEventListener('nbc:ai-drawings-cleared', onChanged);
  // Poll as a fallback for Vela-native create/remove/edit events.
  const timer = setInterval(refresh, 900);

  getTopBarSlot().prepend(btn);
  refresh();

  return {
    element: btn,
    refresh,
    destroy() {
      clearInterval(timer);
      if (resetTimer) clearTimeout(resetTimer);
      window.removeEventListener('nbc:ai-drawings-changed', onChanged);
      window.removeEventListener('nbc:ai-drawings-cleared', onChanged);
      btn.remove();
    },
  };
}
