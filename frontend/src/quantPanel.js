/**
 * NextBrain Quant Sidebar — V1.0 (Deterministic SMC + Credit-ready + Clean UI)
 *
 * Step 1 (free): "วิเคราะห์ SMC ใหม่" / "วิเคราะห์ ICT ใหม่" -> backend smc_engine.py computes
 *   structure + exact zones deterministically and draws them on Vela. No LLM, no credits.
 * AI explain (optional, 1 credit or BYOK): sends ONLY the engine JSON to the LLM for a Thai explanation.
 * Step 2 (free): "เครื่องคำนวณแผน" -> user enters/drags Entry/SL/TP/Risk themselves; computes R:R
 *   and Position Size. AI never picks entries/exits.
 */
import { PROVIDERS, loadQuantConfig, saveQuantConfig, explainStructureWithProvider, askQuant } from './quantAgent.js';
import { parseSymbol } from './marketData.js';
import { ANALYSIS_MODES, getAnalysisMode, setAnalysisMode } from './analysisMode.js';
import { fetchFreeQuota, FREE_QUOTA_LIMIT, hasBackend, QUOTA_EXHAUSTED_MESSAGE } from './freeQuota.js';
import { runStructureAnalysis, runStructureExplanation, buildStructureSummary } from './freeAnalysis.js';
import { createTradePlanCalculator } from './tradePlanCalculator.js';
import { clearAiDrawings, getCandles, addPosition, isReplaying, listAiDrawings, refuseDuringReplay } from './aiTools.js';
import { fetchCreditBalance, openPromptPayModal } from './billing.js';
import { createUserIdRow } from './userId.js';
import { fetchLoginConfig, logout, openLoginModal } from './login.js';
import { getSession, onSessionChange } from './session.js';
import { getTopBarLeftSlot } from './topBar.js';
import { isProMode } from './proMode.js';
import { createToolbox } from './quantTools.js';
import { mapSummary } from './mapSummary.js';
import { isOldMap } from './chartMap.js';
import { createQuantChat } from './quantChat.js';

const css = `
.nbq-side, .nbq-side *{box-sizing:border-box}
.nbq-toggle{padding:0 8px}
.nbq-toggle.active{background:#2563eb;border-color:#2563eb;color:#fff}
.nbq-toggle .nbq-dot{width:6px;height:6px;border-radius:50%;background:#64748b}
.nbq-toggle .nbq-dot.ready{background:#22c55e}
.nbq-toggle.active .nbq-dot.ready{background:#bbf7d0}
@media (min-width:960px){
  #app{transition:margin-left .18s ease,width .18s ease}
  body.nbq-open #app{margin-left:340px;width:calc(100% - 340px)}
}

.nbq-side{position:fixed;left:0;top:var(--nbc-topbar-h,0px);bottom:var(--nbc-footer-h,0px);width:340px;max-width:100vw;z-index:64;display:flex;flex-direction:column;background:#0c1018;color:#cbd5e1;border-right:1px solid #1a2232;box-shadow:6px 0 26px rgba(0,0,0,.42);font:12px/1.45 system-ui,-apple-system,sans-serif;transform:translateX(-100%);opacity:0;visibility:hidden;pointer-events:none;transition:transform .18s ease,opacity .18s ease,visibility .18s ease}
.nbq-side.open{transform:translateX(0);opacity:1;visibility:visible;pointer-events:auto}
.nbq-head{display:flex;align-items:center;justify-content:flex-end;gap:8px;min-height:34px;padding:5px 10px;border-bottom:1px solid #151d2b;background:#0a0e15}
.nbq-hbtns{display:flex;gap:4px;flex-shrink:0}
.nbq-icon{width:25px;height:25px;padding:0;display:grid;place-items:center;background:transparent;border:1px solid transparent;border-radius:6px;color:#94a3b8;cursor:pointer;font-size:13px;transition:background .18s ease,color .18s ease,border-color .18s ease}
.nbq-icon:hover{background:#151c2a;color:#fff}
.nbq-icon.active{background:#172554;border-color:#2563eb;color:#fff}

.nbq-welcome{flex:1;min-height:100%;width:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:9px;padding:18px 14px 26px;animation:nbq-fade-in .2s ease both}
@keyframes nbq-fade-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:translateY(0)}}
.nbq-welcome-logo{display:inline-flex;align-items:center;justify-content:center;opacity:.95;margin-bottom:2px}
.nbq-welcome-title{margin:2px 0 0;color:#f8fafc;font-size:15px;font-weight:700;line-height:1.35}
.nbq-watch-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid #1e2536;border-radius:999px;background:#0b0e14;color:#94a3b8;font:10px/1.1 system-ui,sans-serif}
.nbq-watch-pill b{color:#cbd5e1;font-weight:600}
.nbq-watch-dot{width:6px;height:6px;border-radius:50%;background:#22c55e;box-shadow:0 0 6px #22c55e99;flex-shrink:0}
.nbq-mode-pill{display:inline-flex;align-items:center;gap:1px;padding:2px;border:1px solid #242c3e;border-radius:999px;background:#0b0e14}
.nbq-mode-pill-btn{padding:4px 9px;border:0;border-radius:999px;background:transparent;color:#7f8da3;font:10px/1 system-ui,sans-serif;cursor:pointer;transition:background .18s ease,color .18s ease}
.nbq-mode-pill-btn:hover{color:#e2e8f0}
.nbq-mode-pill-btn.active{background:#1d4ed8;color:#fff;cursor:default}

.nbq-composer-wrap{width:100%;display:flex;flex-direction:column;align-items:center;gap:8px;margin-top:8px}
.nbq-plus-wrap{position:relative;display:flex;align-items:center}
.nbq-plus-btn{width:26px;height:26px;padding:0;display:grid;place-items:center;border:1px solid #242d40;border-radius:8px;background:#121824;color:#cbd5e1;font:16px/1 system-ui,sans-serif;cursor:pointer;transition:background .18s ease,border-color .18s ease,color .18s ease}
.nbq-plus-btn:hover,.nbq-plus-btn.active{background:#1a2333;border-color:#3b4b6b;color:#fff}
.nbq-plus-menu{position:absolute;left:0;bottom:34px;min-width:235px;padding:5px;display:flex;flex-direction:column;gap:2px;z-index:30;background:#0e131e;border:1px solid #242e42;border-radius:10px;box-shadow:0 12px 32px #000b;opacity:0;visibility:hidden;pointer-events:none;transform:translateY(5px) scale(.98);transform-origin:left bottom;transition:opacity .16s ease,transform .16s ease,visibility .16s ease}
.nbq-plus-menu.open{opacity:1;visibility:visible;pointer-events:auto;transform:translateY(0) scale(1)}
.nbq-menu-item{width:100%;padding:7px 9px;border:0;border-radius:6px;background:transparent;color:#cbd5e1;font:11px/1.3 system-ui,sans-serif;text-align:left;cursor:pointer;white-space:nowrap;transition:background .18s ease,color .18s ease}
.nbq-menu-item:hover:not(:disabled){background:#182132;color:#fff}
.nbq-menu-item[hidden]{display:none}
.nbq-menu-item:disabled{opacity:.4;cursor:default}
.nbq-menu-item.primary{color:#93c5fd}
.nbq-quick-chip{padding:4px 10px;border:1px solid #1a2232;border-radius:999px;background:transparent;color:#64748b;font:10px/1.2 system-ui,sans-serif;cursor:pointer;transition:border-color .18s ease,color .18s ease,background .18s ease}
.nbq-shortcuts{display:flex;flex-wrap:wrap;gap:6px}
.nbq-quick-chip:hover{border-color:#2b4a78;color:#cbd5e1;background:#101624}
.nbq-composer-dock{flex:none;padding:8px 12px 8px;border-top:1px solid #1e2536;background:#0d111a}
.nbq-composer-dock:empty{display:none}

.nbq-cfg{display:none;flex-direction:column;gap:7px;padding:10px 12px;border-bottom:1px solid #1e2536;background:#121723}
.nbq-cfg.open{display:flex}
.nbq-cfg label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#94a3b8}
.nbq-cfg select,.nbq-cfg input{background:#0b0e14;color:#e2e8f0;border:1px solid #2a3142;border-radius:5px;padding:5px 7px;font:12px system-ui,sans-serif;min-width:0}
.nbq-cfg select:focus,.nbq-cfg input:focus{outline:none;border-color:#2563eb}
.nbq-keyrow{display:flex;gap:5px}
.nbq-keyrow input{flex:1}
.nbq-cfg-actions{display:flex;gap:6px;align-items:center;margin-top:2px}
.nbq-btn{padding:5px 10px;border-radius:5px;border:1px solid #2a3142;background:#1e2536;color:#e2e8f0;cursor:pointer;font:12px system-ui,sans-serif}
.nbq-btn:hover{background:#293349}
.nbq-btn.primary{background:#2563eb;border-color:#2563eb;color:#fff}
.nbq-btn.primary:hover{background:#1d4ed8}
.nbq-note{font-size:10.5px;color:#64748b;line-height:1.35}
.nbq-warn{font-size:10.5px;color:#fbbf24;background:#261f0e;border:1px solid #594414;border-radius:5px;padding:5px 7px;line-height:1.35;display:none}
.nbq-warn.show{display:block}
.nbq-cfg-msg{font-size:11px;color:#4ade80}


.nbq-topup-btn{padding:3px 7px;border:1px solid #2a466f;border-radius:6px;background:#122037;color:#bfdbfe;font:10px/1.2 system-ui,sans-serif;cursor:pointer;white-space:nowrap;transition:background .18s ease,color .18s ease,border-color .18s ease}
.nbq-topup-btn:hover{background:#1b3154;border-color:#3b6aa8;color:#fff}
.nbq-quota-exhausted{display:none;font-size:10px;line-height:1.4;color:#fbbf24;background:#261f0e;border:1px solid #594414;border-radius:6px;padding:5px 7px}
.nbq-quota-progress{height:3px;border-radius:999px;background:#151d2d;overflow:hidden}
.nbq-quota-progress-fill{height:100%;width:100%;border-radius:999px;background:linear-gradient(90deg,#2563eb,#22c55e);transition:width .25s ease}
.nbq-foot{position:sticky;bottom:0;z-index:1;padding:7px 12px 8px;border-top:1px solid #172032;background:#0a0e15;display:flex;flex-direction:column;gap:5px}
.nbq-status-row{display:flex;align-items:center;flex-wrap:wrap;gap:4px 5px;font-size:10px;color:#8b9ab0;line-height:1.3}
.nbq-status-row b{color:#e2e8f0;font-weight:600}
.nbq-status-item{white-space:nowrap}
.nbq-status-sep{color:#334155}
.nbq-account{display:none;align-items:center;gap:6px;font-size:10.5px;color:#8b9ab0;line-height:1.3}
.nbq-account.show{display:flex}
.nbq-account span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nbq-account button{flex-shrink:0;padding:3px 0;border:0;background:none;color:#93c5fd;font:inherit;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.nbq-account button:hover{color:#fff}
.nbq-foot-warning{font-size:9px;color:#526074;line-height:1.35}
`;

function fmtTf(tf) {
  const s = String(tf ?? '');
  if (/^\d+$/.test(s)) return s === '60' ? '1h' : s === '240' ? '4h' : `${s}m`;
  return s || '15m';
}

/** @param {{ signIn?: Promise<object|null> }} options result of finishGoogleLogin(), shown as a message */
export function mountQuantPanel(ws, { signIn = null } = {}) {
  const styleEl = Object.assign(document.createElement('style'), { textContent: css });
  document.head.append(styleEl);

  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  };

  const proMode = isProMode(); // ?pro=1 owner/family mode; normal customers have no BYOK/MT5 UI
  let config = loadQuantConfig();
  let isOpen = false;
  let running = false;
  let abortCtrl = null;
  let analysisMode = proMode ? getAnalysisMode() : 'smc';
  const quota = { remaining: FREE_QUOTA_LIMIT, limit: FREE_QUOTA_LIMIT, resetAt: null };
  let lastStructure = null;
  let chat = []; // owner mode: the conversation so far, as the assistant gets it
  const structureDrawingIds = [];
  let calcDrawingId = null;
  let calcChart = null;
  let calcTimer = null;
  let pickUnsub = null;
  let activePick = null;

  const server = hasBackend(); // no server: no free AI, quota, sign-in or credits, and nothing on screen about them
  const hasKey = () => proMode && Boolean((config.keys?.[config.provider] ?? '').trim());

  const getChartInfo = () => {
    try {
      const m = ws.active.chart.market;
      return { symbol: m.symbol, timeframe: String(m.timeframe) };
    } catch {
      return { symbol: 'binance:BTCUSDT', timeframe: '15' };
    }
  };

  // ---- Toolbar toggle button ("+ Quant")
  const dot = el('span', { className: 'nbq-dot' });
  const toggleBtn = el('button', {
    className: 'nbc-top-btn nbq-toggle',
    type: 'button',
    title: 'เปิด/ปิด NextBrain Quant (Deterministic SMC + Trade Plan Calculator)',
  }, dot, document.createTextNode('+ Quant'));

  // ---- Sidebar shell (thin header: only close / clear — plus BYOK gear in ?pro=1)
  const watchText = el('b', { textContent: '' });
  const cfgBtn = el('button', { className: 'nbq-icon', type: 'button', title: 'ตั้งค่า API Key (BYOK)', textContent: '⚙' });
  const clearBtn = el('button', { className: 'nbq-icon', type: 'button', title: 'ล้างประวัติ / รีเซ็ต', textContent: '🗑' });
  const closeBtn = el('button', { className: 'nbq-icon', type: 'button', title: 'พับแผง Quant', textContent: '×' });
  const header = el('div', { className: 'nbq-head' },
    el('div', { className: 'nbq-hbtns' }, ...(proMode ? [cfgBtn] : []), clearBtn, closeBtn),
  );

  // ---- Pill mode toggle (SMC default; ICT Pro only shown in ?pro=1)
  const modeSmcBtn = el('button', { className: 'nbq-mode-pill-btn', type: 'button', textContent: ANALYSIS_MODES.smc.label });
  const modeIctBtn = el('button', { className: 'nbq-mode-pill-btn', type: 'button', textContent: ANALYSIS_MODES.ict.label });
  const modePill = el('div', { className: 'nbq-mode-pill', role: 'group', 'aria-label': 'โหมดวิเคราะห์' }, modeSmcBtn);
  if (proMode) modePill.append(modeIctBtn);

  // ---- Command items (kept as the same logic buttons; now hidden inside the "+" menu)
  const stepAnalysisBtn = el('button', {
    className: 'nbq-menu-item primary',
    type: 'button',
    role: 'menuitem',
    title: 'Step 1 Structure Analysis — คำนวณด้วย SMC Engine (ฟรี ไม่ใช้ AI/Credit) แล้ววาดโซนบนกราฟ',
  });
  const explainBtn = el('button', {
    className: 'nbq-menu-item',
    type: 'button',
    role: 'menuitem',
    textContent: 'ให้ AI อธิบายโครงสร้าง (1 เครดิต)',
    disabled: true,
  });
  const calcBtn = el('button', {
    className: 'nbq-menu-item',
    type: 'button',
    role: 'menuitem',
    textContent: 'เครื่องคำนวณแผน (Risk/Position)',
    title: 'Step 2: เครื่องคำนวณแผนของคุณ — กรอก/ลาก Entry, SL, TP, Risk (%) เอง ระบบคิด R:R และขนาดไม้ให้',
  });
  let quickChip = null;

  const renderModeUI = () => {
    modeSmcBtn.classList.toggle('active', analysisMode === 'smc');
    modeIctBtn.classList.toggle('active', analysisMode === 'ict');
    modeSmcBtn.title = ANALYSIS_MODES.smc.title;
    modeIctBtn.title = ANALYSIS_MODES.ict.title;
    const modeName = analysisMode === 'ict' ? 'ICT' : 'SMC';
    stepAnalysisBtn.textContent = `วิเคราะห์ ${modeName} ใหม่ (ฟรี)`;
    if (quickChip) quickChip.textContent = `ลอง วิเคราะห์ ${modeName}`;
  };
  const updateExplainState = () => {
    explainBtn.disabled = running || !lastStructure;
    explainBtn.hidden = !server && !hasKey();
    if (!lastStructure) {
      explainBtn.title = 'กด "วิเคราะห์ SMC ใหม่" หรือ "วิเคราะห์ ICT ใหม่" ก่อน';
    } else if (hasKey()) {
      explainBtn.title = `ใช้ API Key ${PROVIDERS[config.provider]?.label ?? 'BYOK'} ของคุณเอง (ไม่หักเครดิตฟรี)`;
    } else {
      explainBtn.title = 'ส่งเฉพาะ JSON จาก SMC Engine ให้ AI สรุปเป็นภาษาไทย (1 เครดิต · ถ้า cache hit ไม่หักเครดิต)';
    }
  };
  const selectMode = (mode) => {
    analysisMode = setAnalysisMode(mode);
    renderModeUI();
    updateExplainState();
  };
  modeSmcBtn.onclick = () => selectMode('smc');
  modeIctBtn.onclick = () => selectMode('ict');

  // ---- BYOK Settings drawer
  const provSel = el('select', {}, ...Object.entries(PROVIDERS).map(([id, p]) => el('option', { value: id, textContent: p.label })));
  const modelListId = 'nbq-model-list';
  const modelList = el('datalist', { id: modelListId });
  const modelIn = el('input', { type: 'text', placeholder: 'ชื่อโมเดล' });
  modelIn.setAttribute('list', modelListId);
  const keyIn = el('input', { type: 'password', autocomplete: 'off', spellcheck: false });
  const eyeBtn = el('button', { className: 'nbq-btn', type: 'button', textContent: 'แสดง' });
  const saveBtn = el('button', { className: 'nbq-btn primary', type: 'button', textContent: 'บันทึก Key' });
  const delKeyBtn = el('button', { className: 'nbq-btn', type: 'button', textContent: 'ลบ Key' });
  const cfgHint = el('div', { className: 'nbq-note' });
  const cfgWarn = el('div', { className: 'nbq-warn' });
  const cfgMsg = el('span', { className: 'nbq-cfg-msg' });
  const cfgBox = el('div', { className: 'nbq-cfg' },
    el('label', {}, 'ผู้ให้บริการ LLM (BYOK)', provSel),
    el('label', {}, 'โมเดล', modelIn, modelList),
    el('label', {}, 'API Key', el('div', { className: 'nbq-keyrow' }, keyIn, eyeBtn)),
    cfgHint,
    cfgWarn,
    el('div', { className: 'nbq-cfg-actions' }, saveBtn, delKeyBtn, cfgMsg),
    el('div', { className: 'nbq-note', textContent: 'API Key ถูกเก็บไว้ในเบราว์เซอร์ของคุณเท่านั้น (localStorage) ไม่มีการส่งไปเก็บที่เซิร์ฟเวอร์' }),
    createUserIdRow({ label: 'รหัสผู้ใช้ (user_id) สำหรับติดต่อ support:' }),
  );

  // ---- Credit balance + top-up button (99 THB / 60 credits / 12 months)
  let creditBalance = 0;
  let creditIsAdmin = false;
  let topUpModal = null;
  const creditBalanceEl = el('b', { textContent: '0' });
  const topUpBtn = el('button', {
    className: 'nbq-topup-btn',
    type: 'button',
    textContent: 'เติม 60 เครดิต (99 บาท)',
    title: 'เติม 60 เครดิต ผ่าน PromptPay — 99 บาท อายุการใช้งาน 12 เดือน',
  });
  const syncCreditUI = () => {
    if (creditIsAdmin) {
      creditBalanceEl.textContent = 'ไม่จำกัด (ADMIN)';
      topUpBtn.style.display = 'none';
    } else {
      creditBalanceEl.textContent = String(creditBalance);
      topUpBtn.style.display = '';
    }
  };
  const applyCreditBalance = (value) => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      creditBalance = Math.max(0, value);
      syncCreditUI();
      syncQuotaUI();
    }
  };
  async function refreshCreditBalance() {
    if (!server) return;
    const asked = getSession()?.token;
    const res = await fetchCreditBalance();
    if (res && getSession()?.token === asked) { // signing in or out meanwhile makes the answer outdated
      creditIsAdmin = Boolean(res.isAdmin);
      applyCreditBalance(res.balance);
    }
  }
  // ---- Account: credits belong to a signed-in customer, everything else works without one
  let loginAvailable = false;
  const accountText = el('span');
  const accountBtn = el('button', { type: 'button' });
  const accountRow = el('div', { className: 'nbq-account' }, accountText, accountBtn);
  const syncAccountUI = () => {
    const user = getSession()?.user;
    accountText.textContent = user ? user.email : 'มีเครดิตอยู่แล้ว?';
    accountText.title = user ? user.email : '';
    accountBtn.textContent = user ? 'ออกจากระบบ' : 'เข้าสู่ระบบ';
    accountRow.classList.toggle('show', Boolean(user) || loginAvailable);
  };
  accountBtn.onclick = async () => {
    if (!getSession()) { openLoginModal(); return; }
    if (!await logout()) {
      addMessage('error', 'ออกจากระบบในเครื่องนี้แล้ว แต่ติดต่อเซิร์ฟเวอร์ไม่ได้ การเข้าสู่ระบบเดิมจะหมดอายุเองภายใน 30 วัน หากกังวลว่ามีคนอื่นใช้บัญชี แจ้ง contact@nextbrainth.com', 'บัญชี');
    }
  };
  const stopSessionUpdates = onSessionChange((_session, { expired }) => {
    creditIsAdmin = false;
    creditBalance = 0;
    syncCreditUI();
    syncAccountUI();
    if (!getSession()) { try { topUpModal?.close(); } catch { /* ignore */ } }
    if (expired) addMessage('error', 'การเข้าสู่ระบบหมดอายุแล้ว กรุณาเข้าสู่ระบบอีกครั้งเพื่อใช้เครดิต', 'บัญชี');
    void refreshCreditBalance();
    if (!hasKey()) void refreshQuota();
  });

  topUpBtn.onclick = () => {
    if (!getSession()) {
      openLoginModal({ reason: 'เข้าสู่ระบบก่อนเติมเครดิต เพื่อให้เครดิตอยู่กับบัญชีของคุณและใช้ได้ทุกเครื่อง' });
      return;
    }
    if (topUpModal) { try { topUpModal.close(); } catch { /* ignore */ } }
    topUpModal = openPromptPayModal({
      onPaid: ({ credits, balance }) => {
        applyCreditBalance(balance);
        addMessage('assistant', `เติมเครดิตสำเร็จ +${credits} เครดิต — เครดิตคงเหลือ ${balance} เครดิต (อายุการใช้งาน 12 เดือน)`, 'Billing · PromptPay');
      },
    });
  };

  // ---- Sticky footer: thin quota progress bar, status line, top-up button, warning
  const quotaText = el('b', { className: 'nbq-quota-text' });
  const quotaProgressFill = el('div', { className: 'nbq-quota-progress-fill' });
  const quotaProgress = el('div', { className: 'nbq-quota-progress' }, quotaProgressFill);
  const quotaExhausted = el('div', { className: 'nbq-quota-exhausted', textContent: QUOTA_EXHAUSTED_MESSAGE });
  const statusRow = el('div', { className: 'nbq-status-row' },
    el('span', { className: 'nbq-status-item' }, document.createTextNode('โควตาฟรีวันนี้: '), quotaText),
    el('span', { className: 'nbq-status-sep', textContent: '·' }),
    el('span', { className: 'nbq-status-item' }, document.createTextNode('เครดิตคงเหลือ: '), creditBalanceEl),
    topUpBtn,
  );
  const footer = el('div', { className: 'nbq-foot' },
    ...(server ? [quotaProgress, statusRow, accountRow, quotaExhausted] : []),
    el('div', { className: 'nbq-foot-warning', textContent: 'ผู้ช่วยอาจผิดพลาดได้ โปรดตรวจสอบโครงสร้างกราฟก่อนตัดสินใจด้วยตนเอง' }),
  );

  const syncDot = () => { dot.classList.toggle('ready', !server || hasKey() || quota.remaining > 0); };
  const syncQuotaUI = () => {
    const byok = hasKey();
    const hasCredits = creditIsAdmin || creditBalance > 0;
    quotaExhausted.style.display = !byok && !hasCredits && quota.remaining <= 0 ? 'block' : 'none';
    quotaText.textContent = `${quota.remaining}/${quota.limit}`;
    const pct = quota.limit > 0 ? Math.max(0, Math.min(100, (quota.remaining / quota.limit) * 100)) : 0;
    quotaProgressFill.style.width = `${pct}%`;
    quotaText.title = byok
      ? 'ใช้ API Key ของคุณเอง (BYOK) — ไม่จำกัดเครดิต'
      : proMode
        ? 'AI อธิบายโครงสร้าง 1 เครดิต/ครั้ง (cache hit ไม่หัก) — ใส่ API Key ของคุณเองเพื่อใช้แบบไม่จำกัด'
        : 'AI อธิบายโครงสร้าง 1 เครดิต/ครั้ง (cache hit ไม่หัก) — เติมเครดิตได้ที่ปุ่มด้านบน';
    syncDot();
    updateExplainState();
  };
  const applyQuota = ({ quotaRemaining, quotaLimit, resetAt, message } = {}) => {
    if (typeof quotaRemaining === 'number' && Number.isFinite(quotaRemaining)) {
      quota.remaining = Math.max(0, quotaRemaining);
    }
    if (typeof quotaLimit === 'number' && Number.isFinite(quotaLimit)) quota.limit = quotaLimit;
    if (resetAt !== undefined) quota.resetAt = resetAt;
    quotaExhausted.textContent = message || QUOTA_EXHAUSTED_MESSAGE;
    syncQuotaUI();
  };
  async function refreshQuota() {
    if (hasKey() || !server) { syncQuotaUI(); return; }
    const res = await fetchFreeQuota();
    if (res) applyQuota(res);
    else syncQuotaUI();
  }

  const syncCfgFields = () => {
    const id = provSel.value;
    const p = PROVIDERS[id];
    modelList.replaceChildren(...(p.suggestedModels ?? [p.defaultModel]).map((m) => el('option', { value: m })));
    modelIn.value = config.models?.[id] || p.defaultModel;
    keyIn.value = config.keys?.[id] || '';
    keyIn.placeholder = p.placeholder;
    cfgHint.textContent = p.keyHint;
    if (id === 'openai') {
      cfgWarn.textContent = 'หากเรียก OpenAI ตรงจากเบราว์เซอร์แล้วติด CORS ให้เปลี่ยนไปใช้ผ่าน OpenRouter แทน';
      cfgWarn.classList.add('show');
    } else {
      cfgWarn.textContent = '';
      cfgWarn.classList.remove('show');
    }
    cfgMsg.textContent = '';
    syncQuotaUI();
  };
  provSel.value = config.provider;
  syncCfgFields();

  provSel.onchange = () => {
    config.provider = provSel.value;
    saveQuantConfig(config);
    syncCfgFields();
    void refreshQuota();
  };
  eyeBtn.onclick = () => {
    const show = keyIn.type === 'password';
    keyIn.type = show ? 'text' : 'password';
    eyeBtn.textContent = show ? 'ซ่อน' : 'แสดง';
  };
  saveBtn.onclick = () => {
    const p = provSel.value;
    config.provider = p;
    config.models[p] = modelIn.value.trim() || PROVIDERS[p].defaultModel;
    config.keys[p] = keyIn.value.trim();
    saveQuantConfig(config);
    modelIn.value = config.models[p];
    syncQuotaUI();
    if (!hasKey()) void refreshQuota();
    cfgMsg.textContent = config.keys[p] ? 'บันทึกแล้ว' : 'ล้าง Key แล้ว';
  };
  delKeyBtn.onclick = () => {
    const p = provSel.value;
    delete config.keys[p];
    keyIn.value = '';
    saveQuantConfig(config);
    syncQuotaUI();
    void refreshQuota();
    cfgMsg.textContent = 'ลบ Key แล้ว';
  };

  // ---- Unified Composer Box (input + "+" command menu + mode pill + send)
  const plusBtn = el('button', {
    className: 'nbq-plus-btn',
    type: 'button',
    textContent: '+',
    title: 'เลือกคำสั่ง',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
  });
  const plusMenu = el('div', { className: 'nbq-plus-menu', id: 'nbq-plus-menu', role: 'menu' },
    stepAnalysisBtn, explainBtn, calcBtn,
  );
  const plusWrap = el('div', { className: 'nbq-plus-wrap' }, plusBtn, plusMenu);
  const closePlusMenu = () => {
    plusMenu.classList.remove('open');
    plusBtn.classList.remove('active');
    plusBtn.setAttribute('aria-expanded', 'false');
  };
  plusBtn.onclick = (e) => {
    e.stopPropagation();
    const open = !plusMenu.classList.contains('open');
    plusMenu.classList.toggle('open', open);
    plusBtn.classList.toggle('active', open);
    plusBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  plusMenu.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('button')) closePlusMenu();
  });
  document.addEventListener('click', (e) => {
    if (!plusMenu.classList.contains('open')) return;
    if (!plusWrap.contains(e.target)) closePlusMenu();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePlusMenu(); });

  quickChip = el('button', { className: 'nbq-quick-chip', type: 'button', textContent: 'ลอง วิเคราะห์ SMC' });
  quickChip.onclick = () => runStepOne();
  const mapChip = el('button', { className: 'nbq-quick-chip', type: 'button', textContent: 'วาดแผนที่', title: 'วาดโซนที่ยังใช้ไม่หมด Breaker, iFVG, สภาพคล่องที่รออยู่ และ Sweep ล่าสุด แทนแผนที่เดิม' });
  mapChip.onclick = () => runMap();
  const shortcuts = el('div', { className: 'nbq-shortcuts' }, mapChip, quickChip);

  // ---- Chat
  const sidebar = el('aside', { className: 'nbq-side', 'aria-label': 'NextBrain Quant' });
  const chatView = createQuantChat({
    host: sidebar, tools: [plusWrap, modePill], watching: watchText, shortcut: shortcuts,
    placeholder: server || proMode ? 'ถามเกี่ยวกับกราฟ หรือกด + เพื่อเลือกคำสั่ง' : 'พิมพ์ "วาดแผนที่" หรือ "วิเคราะห์"',
    onSend: sendTypedMessage, onStop: () => abortCtrl?.abort(),
  });
  const addMessage = chatView.say;

  /** Rejects when the question was not taken, so it stays in the box. */
  async function sendTypedMessage(text) {
    if (running) throw new Error('busy');
    if (refuseInReplay()) throw new Error('replay');
    closePlusMenu();
    addMessage('user', text);
    if (hasKey()) { await runAsk(text); return; } // owner mode with an own key: a real answer to the question
    if (/แผนที่/.test(text)) { await runMap({ asked: true }); return; } // drawn by code, so it needs no AI
    if (!server) {
      if (/วิเคราะห์/.test(text)) await runStepOne();
      else addMessage('assistant', `${proMode ? 'ใส่ API Key ที่ปุ่ม ⚙ ก่อนจึงจะถามคำถามได้' : 'ตอนนี้ยังตอบคำถามที่พิมพ์ไม่ได้'}\nกด **วาดแผนที่** เพื่อดูโซน สภาพคล่อง และ Sweep ล่าสุด หรือกด **วิเคราะห์ SMC** ได้เลยครับ ทั้งสองอย่างฟรีและไม่จำกัดครั้ง`);
      return;
    }
    const info = getChartInfo();
    const chartChanged = !lastStructure
      || lastStructure.symbol !== info.symbol
      || String(lastStructure.timeframe) !== String(info.timeframe);
    const wantsNewAnalysis = /วิเคราะห์\s*(smc|ict)|วิเคราะห์ใหม่/i.test(text);
    if (chartChanged || wantsNewAnalysis) await runStepOne();
    else await runExplain();
  }

  // ---- Step 2: Trade Plan Calculator (user's own Entry / SL / TP / Risk)
  const calculator = createTradePlanCalculator({
    onChange: (plan) => scheduleCalcDraw(plan),
    onRedraw: (plan) => drawCalcPosition(plan, { force: true }),
    onClear: () => removeCalcDrawing(),
    onPickPrice: (field) => startPricePick(field),
    getLastPrice: getLastPrice,
  });

  async function getLastPrice() {
    const info = getChartInfo();
    if (lastStructure && !isReplaying()
      && lastStructure.symbol === info.symbol
      && String(lastStructure.timeframe) === String(info.timeframe)
      && Number.isFinite(lastStructure.structure?.last_close)) {
      return lastStructure.structure.last_close;
    }
    const candles = await getCandles({ limit: 1 });
    const last = candles.at(-1);
    if (!last || !Number.isFinite(last.close)) throw new Error('ไม่พบราคาล่าสุด');
    return last.close;
  }

  function scheduleCalcDraw(plan) {
    clearTimeout(calcTimer);
    if (!plan?.valid || !calculator.isOpen()) return;
    calcTimer = setTimeout(() => drawCalcPosition(plan), 250);
  }

  function drawCalcPosition(plan, { force = false } = {}) {
    if (!plan?.valid) return null;
    if (!force && !calculator.isOpen()) return null;
    let chart;
    try { chart = ws.active.chart; } catch { return null; }
    if (!chart) return null;
    try {
      if (calcDrawingId) {
        if (calcChart === chart) {
          try { clearAiDrawings([calcDrawingId]); } catch { /* ignore */ }
        } else if (calcChart?.drawings?.removeMany) {
          try { calcChart.drawings.removeMany([calcDrawingId]); } catch { /* ignore */ }
        }
      }
      const info = getChartInfo();
      const lastTs = lastStructure && !isReplaying()
        && lastStructure.symbol === info.symbol
        && String(lastStructure.timeframe) === String(info.timeframe)
        ? Number(lastStructure.structure?.last_candle_timestamp)
        : NaN;
      const d = addPosition({
        entry: plan.entry,
        stop: plan.stop,
        target: plan.target,
        riskPercent: plan.riskPercent,
        accountBalance: plan.balance,
        entryTime: Number.isFinite(lastTs) ? lastTs : undefined,
        showOn: [String(info.timeframe)],
      });
      calcDrawingId = d.id;
      calcChart = chart;
      window.dispatchEvent(new CustomEvent('nbc:ai-drawings-changed'));
      return d;
    } catch (err) {
      console.warn('[tradePlan] draw failed', err?.message || err);
      return null;
    }
  }

  function removeCalcDrawing() {
    clearTimeout(calcTimer);
    if (calcDrawingId) {
      try {
        if (calcChart === ws.active.chart) clearAiDrawings([calcDrawingId]);
        else calcChart?.drawings?.removeMany?.([calcDrawingId]);
      } catch { /* ignore */ }
    }
    calcDrawingId = null;
    calcChart = null;
    window.dispatchEvent(new CustomEvent('nbc:ai-drawings-changed'));
  }

  const onAiDrawingsCleared = () => {
    structureDrawingIds.length = 0;
    calcDrawingId = null;
    calcChart = null;
  };
  window.addEventListener('nbc:ai-drawings-cleared', onAiDrawingsCleared);

  function stopPricePick() {
    if (pickUnsub) { try { pickUnsub(); } catch { /* ignore */ } }
    pickUnsub = null;
    activePick = null;
    calculator.setPicking(null);
  }

  function startPricePick(field) {
    const wasActive = activePick === field;
    stopPricePick();
    if (wasActive) return;
    activePick = field;
    calculator.setPicking(field);
    try {
      const chart = ws.active.chart;
      if (typeof chart.onClick !== 'function') throw new Error('unsupported');
      pickUnsub = chart.onClick((e) => {
        if (!activePick) return;
        const price = e?.price;
        if (typeof price !== 'number' || !Number.isFinite(price)) return;
        const targetField = activePick;
        stopPricePick();
        calculator.setField(targetField, price);
      });
      addMessage('assistant', `คลิกบนกราฟเพื่อเลือกราคา ${field.toUpperCase()} (คลิกปุ่ม "ชี้" อีกครั้งเพื่อยกเลิก)`, 'Price picker');
    } catch {
      stopPricePick();
      addMessage('error', 'กราฟนี้ไม่รองรับการเลือกราคาด้วยคลิก — กรุณาพิมพ์ตัวเลขหรือลากกล่องบนกราฟแทน');
    }
  }

  // Sync when the user drags the native Position Box on the chart.
  const wiredCalcCharts = new WeakSet();
  function wireCalcChart(chart) {
    if (!chart || wiredCalcCharts.has(chart)) return;
    wiredCalcCharts.add(chart);
    try {
      chart.on('drawing:edited', ({ id }) => {
        if (!calcDrawingId || id !== calcDrawingId) return;
        try {
          const d = chart.drawings.all().find((x) => x.id === id);
          const prices = (d?.anchors ?? []).map((a) => a.price).filter((p) => typeof p === 'number' && Number.isFinite(p));
          if (prices.length >= 3) {
            calculator.setLevels({ entry: prices[0], stop: prices[1], target: prices[2] }, { notify: false });
          }
        } catch { /* ignore */ }
      });
    } catch { /* chart event unsupported */ }
  }
  try {
    ws.cells().forEach((c) => wireCalcChart(c.chart));
    ws.on('cell:created', ({ id }) => wireCalcChart(ws.cell(id).chart));
  } catch { /* workspace not ready */ }

  // ---- Running actions
  /** `stoppable`: the send button stops the work. Not for an answer paid with a credit, which the server finishes anyway. */
  const setBusy = (busy, stoppable = false) => {
    running = busy;
    chatView.setState(!busy ? 'ready' : stoppable ? 'stoppable' : 'working');
    stepAnalysisBtn.disabled = busy;
    calcBtn.disabled = false;
    updateExplainState();
  };

  function refuseInReplay() {
    try { refuseDuringReplay(); return false; } catch (err) { addMessage('error', err.message); return true; }
  }

  async function runStepOne() {
    if (running || refuseInReplay()) return;
    setBusy(true, true);
    abortCtrl = new AbortController();
    const chartInfo = getChartInfo();
    const modeLabel = analysisMode === 'ict' ? 'ICT (Pro)' : 'SMC';
    const progress = chatView.working(`SMC Engine กำลังวิเคราะห์โครงสร้าง ${modeLabel}...`);
    try {
      const res = await runStructureAnalysis({
        chartInfo,
        mode: analysisMode,
        lookback: 2,
        previousDrawingIds: structureDrawingIds,
        inBrowser: true, // the same engine as on the server, for everyone
        onStage: (_stage, label) => progress.update(label),
        signal: abortCtrl.signal,
      });
      structureDrawingIds.length = 0;
      structureDrawingIds.push(...res.drawingIds);
      // The analysis and the map show the same things: one takes the place of the other.
      clearAiDrawings(listAiDrawings().filter((d) => isOldMap(d, chartInfo.timeframe) && !res.drawingIds.includes(d.id)).map((d) => d.id));
      lastStructure = {
        ...res,
        drawingIds: [...res.drawingIds],
      };
      progress.remove();
      window.dispatchEvent(new CustomEvent('nbc:ai-drawings-changed'));
      addMessage(
        'assistant',
        buildStructureSummary(lastStructure),
        `Step 1 · Structure Analysis · SMC Engine (ฟรี · ไม่ใช้ AI)`,
      );
      updateExplainState();
    } catch (err) {
      progress.remove();
      if (err?.name === 'AbortError') addMessage('error', 'ยกเลิกการวิเคราะห์แล้ว');
      else addMessage('error', err?.message || String(err), 'Step 1 ไม่สำเร็จ');
    } finally {
      abortCtrl = null;
      setBusy(false);
    }
  }

  /** The map, drawn and described by code alone: for everyone, without a key or a quota. */
  async function runMap({ asked = false } = {}) {
    if (running || refuseInReplay()) return;
    if (!asked) addMessage('user', 'วาดแผนที่');
    setBusy(true, true);
    abortCtrl = new AbortController();
    const turn = chatView.turn('กำลังวาดแผนที่...');
    try {
      const { call } = createToolbox({
        getMarket: () => ({ ...getChartInfo(), timeZone: ws.active.chart.renderer.get('timezone') || 'UTC' }),
        onTool: turn.tool, signal: abortCtrl.signal,
      });
      const map = await call('drawMap');
      if (map.error) throw new Error(map.error);
      clearAiDrawings(structureDrawingIds.splice(0)); // the BOS/CHoCH lines of an earlier analysis: see runStepOne
      turn.done(mapSummary(map), {
        onAgain: () => runMap(), againLabel: 'วาดใหม่อีกครั้ง',
        suggestions: hasKey() ? ['ให้ AI อธิบายแผนที่นี้'] : [],
        onSuggestion: (text) => { if (!running) void sendTypedMessage(text).catch(() => {}); },
      });
    } catch (err) {
      if (err?.name === 'AbortError') turn.stopped();
      else turn.fail(`วาดแผนที่ไม่สำเร็จ: ${err?.message || err}`);
    } finally {
      abortCtrl = null;
      setBusy(false);
      window.dispatchEvent(new CustomEvent('nbc:ai-drawings-changed'));
    }
  }

  /** Owner mode: let the assistant read the chart with its tools and answer the question itself. */
  async function runAsk(question) {
    setBusy(true, true);
    abortCtrl = new AbortController();
    const conversation = chat;
    const turn = chatView.turn('กำลังคิด...');
    const again = (text) => { if (!running) void sendTypedMessage(text).catch(() => {}); };
    try {
      const { text, suggestions, removed } = await askQuant({
        question, config, history: chat.slice(),
        getMarket: () => ({ ...getChartInfo(), timeZone: ws.active.chart.renderer.get('timezone') || 'UTC' }),
        onTool: turn.tool, onPhase: turn.phase, signal: abortCtrl.signal,
      });
      if (chat === conversation) chat.push({ role: 'user', text: question }, { role: 'assistant', text }); // not after "clear"
      turn.done(text, {
        suggestions, onSuggestion: again, onAgain: () => again(question),
        warning: removed.length ? `ตัดราคาออก ${removed.length} จุด เพราะไม่พบในข้อมูลที่อ่านมา อย่าใช้ส่วนนั้นตัดสินใจครับ` : '',
      });
    } catch (err) {
      if (err?.name === 'AbortError') turn.stopped();
      else turn.fail(`AI ตอบไม่สำเร็จ: ${err?.message || err}`);
    } finally {
      abortCtrl = null;
      setBusy(false);
      window.dispatchEvent(new CustomEvent('nbc:ai-drawings-changed'));
    }
  }

  async function runExplain() {
    if (running || !lastStructure || refuseInReplay()) return;
    const info = lastStructure;
    const byok = hasKey();
    setBusy(true);
    abortCtrl = new AbortController();
    const progress = chatView.working(
      byok ? `กำลังให้ AI (${PROVIDERS[config.provider]?.label ?? 'BYOK'}) อธิบายโครงสร้าง...` : 'กำลังส่ง JSON จาก SMC Engine ให้ AI อธิบาย (1 เครดิต)...',
    );
    try {
      let res;
      if (byok) {
        res = await explainStructureWithProvider({
          structureInfo: info,
          config,
          mode: info.mode,
          signal: abortCtrl.signal,
        });
      } else {
        res = await runStructureExplanation({
          structureInfo: info,
          onQuota: applyQuota,
          signal: abortCtrl.signal,
        });
      }
      progress.remove();
      if (!byok) {
        if (res.isAdmin) { creditIsAdmin = true; syncCreditUI(); }
        if (typeof res.creditBalance === 'number') applyCreditBalance(res.creditBalance);
        else void refreshCreditBalance();
      }
      const prefix = res.cached ? '⚡ ผลจาก Cache (ไม่หักเครดิต)\n' : '';
      const charged = byok
        ? `BYOK ${PROVIDERS[config.provider]?.label ?? ''} (ไม่หักเครดิต)`
        : (res.isAdmin || res.chargedSource === 'admin')
          ? 'บัญชี ADMIN (ไม่หักเครดิต)'
          : res.chargedSource === 'credit' ? 'ใช้ 1 เครดิตจากกระเป๋า'
            : res.cached || res.chargedSource === 'refunded' ? 'ไม่หักเครดิต' : 'ใช้โควตาฟรีรายวัน 1 ครั้ง';
      const meta = `AI อธิบาย · ${charged}${res.cached ? ' · Cache hit' : ''}`;
      addMessage('assistant', prefix + res.text, meta);
    } catch (err) {
      progress.remove();
      if (err?.name === 'AbortError') {
        addMessage('error', 'ยกเลิกแล้ว');
      } else {
        if (err?.quotaRemaining != null || err?.quotaLimit != null || err?.code === 'quota_exhausted') {
          applyQuota({
            quotaRemaining: err.quotaRemaining ?? 0,
            quotaLimit: err.quotaLimit ?? quota.limit,
            message: err.message,
          });
        }
        void refreshCreditBalance();
        const message = err?.message || String(err);
        if (err?.code !== 'session_expired') addMessage('error', message, 'AI อธิบายไม่สำเร็จ'); // already told above
      }
    } finally {
      abortCtrl = null;
      setBusy(false);
    }
  }

  stepAnalysisBtn.onclick = () => runStepOne();
  explainBtn.onclick = () => runExplain();
  calcBtn.onclick = () => {
    const next = !calculator.isOpen();
    calculator.open(next);
    calcBtn.classList.toggle('active', next);
    if (!next) stopPricePick();
    if (next) {
      calculator.element.scrollIntoView?.({ block: 'nearest' });
      const plan = calculator.compute();
      if (plan.valid) drawCalcPosition(plan, { force: true });
    }
  };

  sidebar.append(header, ...(proMode ? [cfgBox] : []), chatView.el, calculator.element, chatView.dock, footer);

  // ---- Open/close and header actions
  const updateBadge = () => {
    const info = getChartInfo();
    const { ticker } = parseSymbol(info.symbol, 'binance');
    watchText.textContent = `${ticker} · ${fmtTf(info.timeframe)}`;
  };
  const setOpen = (open) => {
    isOpen = Boolean(open);
    sidebar.classList.toggle('open', isOpen);
    toggleBtn.classList.toggle('active', isOpen);
    document.body.classList.toggle('nbq-open', isOpen);
    window.dispatchEvent(new CustomEvent('nbc:quant-state', { detail: { open: isOpen } }));
    if (isOpen) { updateBadge(); if (!hasKey()) void refreshQuota(); void refreshCreditBalance(); }
    setTimeout(() => window.dispatchEvent(new Event('resize')), 40);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
  };
  toggleBtn.onclick = () => setOpen(!isOpen);
  closeBtn.onclick = () => setOpen(false);
  cfgBtn.onclick = () => {
    const show = !cfgBox.classList.contains('open');
    cfgBox.classList.toggle('open', show);
    cfgBtn.classList.toggle('active', show);
  };
  clearBtn.onclick = () => {
    if (running) abortCtrl?.abort();
    chat = [];
    stopPricePick();
    closePlusMenu();
    chatView.clear();
    updateBadge();
  };

  renderModeUI();
  syncQuotaUI();
  syncCreditUI();
  const leftSlot = getTopBarLeftSlot();
  if (leftSlot) leftSlot.append(toggleBtn);
  else document.body.append(toggleBtn);
  document.body.append(sidebar);
  updateBadge();
  if (!hasKey()) void refreshQuota();
  void refreshCreditBalance();
  syncAccountUI();
  if (server) void fetchLoginConfig().then((config) => { loginAvailable = Boolean(config); syncAccountUI(); });
  void signIn?.then((result) => {
    if (!result || result.cancelled) return;
    setOpen(true);
    if (result.email) addMessage('assistant', `เข้าสู่ระบบแล้ว: ${result.email}`, 'บัญชี');
    else addMessage('error', result.error, 'เข้าสู่ระบบไม่สำเร็จ');
  });

  // Keep badge fresh when user switches symbol / timeframe (chart tabs or Vela picker)
  try { ws.active.chart.on('market:changed', () => updateBadge()); } catch { /* chart not ready */ }
  const badgeTimer = setInterval(() => { if (isOpen) updateBadge(); }, 500);

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!isOpen),
    isOpen: () => isOpen,
    destroy() {
      clearInterval(badgeTimer);
      clearTimeout(calcTimer);
      stopPricePick();
      abortCtrl?.abort();
      stopSessionUpdates();
      try { topUpModal?.close(); } catch { /* ignore */ }
      removeCalcDrawing();
      window.removeEventListener('nbc:ai-drawings-cleared', onAiDrawingsCleared);
      document.body.classList.remove('nbq-open');
      toggleBtn.remove();
      chatView.destroy();
      sidebar.remove();
      styleEl.remove();
    },
  };
}
