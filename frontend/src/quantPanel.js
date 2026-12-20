/**
 * NextBrain Quant Sidebar — V1.0 (Deterministic SMC + Credit-ready + Clean UI)
 *
 * Step 1 (free): "วิเคราะห์ SMC ใหม่" / "วิเคราะห์ ICT ใหม่" -> backend smc_engine.py computes
 *   structure + exact zones deterministically and draws them on Vela. No LLM, no credits.
 * AI explain (optional, 1 credit or BYOK): sends ONLY the engine JSON to the LLM for a Thai explanation.
 * Step 2 (free): "เครื่องคำนวณแผน" -> user enters/drags Entry/SL/TP/Risk themselves; computes R:R
 *   and Position Size. AI never picks entries/exits.
 */
import { PROVIDERS, loadQuantConfig, saveQuantConfig, explainStructureWithProvider } from './quantAgent.js';
import { parseSymbol } from './marketData.js';
import { ANALYSIS_MODES, getAnalysisMode, setAnalysisMode } from './analysisMode.js';
import { fetchFreeQuota, FREE_QUOTA_LIMIT, QUOTA_EXHAUSTED_MESSAGE } from './freeQuota.js';
import { runStructureAnalysis, runStructureExplanation, buildStructureSummary } from './freeAnalysis.js';
import { createTradePlanCalculator } from './tradePlanCalculator.js';
import { clearAiDrawings, getCandles, addPosition } from './aiTools.js';
import { fetchCreditBalance, openPromptPayModal } from './billing.js';
import { createUserIdRow } from './userId.js';
import { getTopBarSlot } from './topBar.js';
import { isProMode } from './proMode.js';

const css = `
.nbq-toggle{padding:0 8px}
.nbq-toggle.active{background:#2563eb;border-color:#2563eb;color:#fff}
.nbq-toggle .nbq-dot{width:6px;height:6px;border-radius:50%;background:#64748b}
.nbq-toggle .nbq-dot.ready{background:#22c55e}
.nbq-toggle.active .nbq-dot.ready{background:#bbf7d0}
@media (min-width:960px){body.nbq-open #app{margin-left:340px;width:calc(100% - 340px)}}

.nbq-side{position:fixed;left:0;top:0;bottom:0;width:340px;max-width:100vw;z-index:64;display:none;flex-direction:column;background:#0f131c;color:#cbd5e1;border-right:1px solid #2a3142;box-shadow:6px 0 24px #0009;font:12px/1.45 system-ui,-apple-system,sans-serif}
.nbq-side.open{display:flex}
.nbq-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid #1e2536;background:#0b0e14}
.nbq-title{display:flex;flex-direction:column;min-width:0}
.nbq-title b{font-size:13px;color:#f1f5f9;display:flex;align-items:center;gap:5px}
.nbq-badge{font-size:11px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
.nbq-hbtns{display:flex;gap:4px;flex-shrink:0}
.nbq-icon{width:26px;height:26px;padding:0;display:grid;place-items:center;background:#161c2b;border:1px solid #2a3142;border-radius:6px;color:#cbd5e1;cursor:pointer;font-size:13px}
.nbq-icon:hover{background:#1f283d;color:#fff}
.nbq-icon.active{background:#1e3a8a;border-color:#2563eb;color:#fff}

.nbq-modebar{display:flex;flex-direction:column;gap:4px;padding:7px 12px;border-bottom:1px solid #1e2536;background:#0d111a}
.nbq-mode-row{display:flex;align-items:center;gap:8px}
.nbq-mode-label{font-size:10px;font-weight:700;letter-spacing:.04em;color:#94a3b8;text-transform:uppercase}
.nbq-mode-switch{display:inline-flex;border:1px solid #2a3142;border-radius:6px;overflow:hidden;background:#0b0e14}
.nbq-mode-btn{padding:3px 10px;border:0;background:transparent;color:#94a3b8;font:11px system-ui,sans-serif;cursor:pointer;transition:background .15s,color .15s}
.nbq-mode-btn:hover{color:#e2e8f0}
.nbq-mode-btn.active{background:#2563eb;color:#fff;cursor:default}
.nbq-mode-info{font-size:10px;color:#64748b;line-height:1.35}

.nbq-step-actions{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:8px 12px;border-bottom:1px solid #1e2536;background:#101624}
.nbq-step-btn{padding:6px 8px;border-radius:6px;border:1px solid #2b4a78;background:#101c31;color:#bfdbfe;font:11.5px system-ui,sans-serif;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.nbq-step-btn:hover:not(:disabled){background:#172554;border-color:#60a5fa;color:#fff}
.nbq-step-btn:disabled{opacity:.45;cursor:default}
.nbq-step-btn.primary{background:#2563eb;border-color:#2563eb;color:#fff}
.nbq-step-btn.primary:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}
.nbq-step-btn.plan{background:#14532d;border-color:#166534;color:#bbf7d0}
.nbq-step-btn.plan:hover:not(:disabled){background:#166534;border-color:#22c55e;color:#fff}
.nbq-step-btn.plan.active{outline:2px solid #22c55e;outline-offset:1px}
.nbq-step-btn.wide{grid-column:1/-1}
.nbq-step-btn.explain{background:#1e293b;border-color:#475569;color:#e2e8f0}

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

.nbq-msgs{flex:1;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:10px}
.nbq-empty{color:#94a3b8;font-size:11.5px;background:#131824;border:1px dashed #2a3142;border-radius:8px;padding:10px;line-height:1.55}
.nbq-empty b{color:#e2e8f0}
.nbq-msg{display:flex;flex-direction:column;gap:4px}
.nbq-msg.user{align-items:flex-end}
.nbq-meta{font-size:9.5px;color:#64748b;padding:0 2px}
.nbq-bubble{max-width:100%;padding:8px 10px;border-radius:8px;word-break:break-word;white-space:pre-wrap;font-size:11.5px}
.nbq-msg.assistant .nbq-bubble{background:#151b28;color:#e2e8f0;border:1px solid #242c3e;border-bottom-left-radius:2px}
.nbq-msg.error .nbq-bubble{background:#2d1518;color:#fca5a5;border:1px solid #7f1d1d}
.nbq-progress{display:flex;align-items:center;gap:6px;padding:8px 10px;border-radius:8px;background:#0b0e14;border:1px solid #1e2536;color:#93c5fd;font-size:11px}
.nbq-spin{width:12px;height:12px;border:2px solid #334155;border-top-color:#60a5fa;border-radius:50%;animation:nbq-spin .8s linear infinite;flex-shrink:0}
@keyframes nbq-spin{to{transform:rotate(360deg)}}

.nbq-credit{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 7px;border:1px solid #1e3a5f;border-radius:6px;background:#0b1322;font-size:10.5px;color:#bfdbfe}
.nbq-credit b{color:#fff;font-size:11px}
.nbq-topup-btn{padding:3px 8px;border:1px solid #2563eb;border-radius:5px;background:#1d4ed8;color:#fff;font:10.5px system-ui,sans-serif;cursor:pointer;white-space:nowrap}
.nbq-topup-btn:hover{background:#2563eb}
.nbq-quota{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.5px;color:#93c5fd}
.nbq-quota-text{white-space:nowrap}
.nbq-quota-exhausted{display:none;font-size:10.5px;line-height:1.4;color:#fbbf24;background:#261f0e;border:1px solid #594414;border-radius:5px;padding:6px 8px}
.nbq-foot{padding:8px 12px 10px;border-top:1px solid #1e2536;background:#0b0e14;display:flex;flex-direction:column;gap:6px}
.nbq-foot-note{font-size:9.5px;color:#64748b;line-height:1.35}
`;

function fmtTf(tf) {
  const s = String(tf ?? '');
  if (/^\d+$/.test(s)) return s === '60' ? '1h' : s === '240' ? '4h' : `${s}m`;
  return s || '15m';
}

/** Safe inline text renderer supporting `**bold**` without raw innerHTML. */
function appendRichText(el, text) {
  const parts = String(text ?? '').split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      const b = document.createElement('strong');
      b.textContent = part.slice(2, -2);
      el.append(b);
    } else if (part) {
      el.append(document.createTextNode(part));
    }
  }
}

export function mountQuantPanel(ws) {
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
  let analysisMode = getAnalysisMode();
  const quota = { remaining: FREE_QUOTA_LIMIT, limit: FREE_QUOTA_LIMIT, resetAt: null };
  let lastStructure = null;
  const structureDrawingIds = [];
  let calcDrawingId = null;
  let calcChart = null;
  let calcTimer = null;
  let pickUnsub = null;
  let activePick = null;

  const hasKey = () => proMode && Boolean((config.keys?.[config.provider] ?? '').trim());

  const getChartInfo = () => {
    try {
      const m = ws.active.chart.market;
      return { symbol: m.symbol, timeframe: String(m.timeframe) };
    } catch {
      return { symbol: 'binance:PAXGUSDT', timeframe: '15' };
    }
  };

  // ---- Toggle button ("✨ Quant")
  const dot = el('span', { className: 'nbq-dot' });
  const toggleBtn = el('button', {
    className: 'nbc-top-btn nbq-toggle',
    type: 'button',
    title: 'เปิด/ปิด NextBrain Quant V1.0 (Deterministic SMC + Trade Plan Calculator)',
  }, dot, document.createTextNode('✨ Quant'));

  // ---- Sidebar shell
  const badge = el('div', { className: 'nbq-badge' });
  const cfgBtn = el('button', { className: 'nbq-icon', type: 'button', title: 'ตั้งค่า API Key (BYOK)', textContent: '⚙' });
  if (!proMode) cfgBtn.style.display = 'none'; // BYOK settings hidden for normal customers
  const clearBtn = el('button', { className: 'nbq-icon', type: 'button', title: 'ล้างข้อความ', textContent: '🗑' });
  const closeBtn = el('button', { className: 'nbq-icon', type: 'button', title: 'พับแผง Quant', textContent: '×' });
  const header = el('div', { className: 'nbq-head' },
    el('div', { className: 'nbq-title' }, el('b', { textContent: '✨ NextBrain Quant' }), badge),
    el('div', { className: 'nbq-hbtns' }, ...(proMode ? [cfgBtn] : []), clearBtn, closeBtn),
  );

  // ---- Analysis mode toggle (SMC default / ICT Pro), persisted in localStorage
  const modeSmcBtn = el('button', { className: 'nbq-mode-btn', type: 'button', textContent: ANALYSIS_MODES.smc.label });
  const modeIctBtn = el('button', { className: 'nbq-mode-btn', type: 'button', textContent: ANALYSIS_MODES.ict.label });
  const modeInfo = el('div', { className: 'nbq-mode-info' });
  const modeBar = el('div', { className: 'nbq-modebar' },
    el('div', { className: 'nbq-mode-row' },
      el('span', { className: 'nbq-mode-label', textContent: 'โหมดวิเคราะห์' }),
      el('div', { className: 'nbq-mode-switch' }, modeSmcBtn, modeIctBtn),
    ),
    modeInfo,
  );

  // ---- V1.0 actions: Step 1 deterministic analysis, Step 2 calculator, optional AI explain
  const stepAnalysisBtn = el('button', {
    className: 'nbq-step-btn primary',
    type: 'button',
    title: 'Step 1 Structure Analysis — คำนวณด้วย SMC Engine (ฟรี ไม่ใช้ AI/Credit) แล้ววาดโซนบนกราฟ',
  });
  const calcBtn = el('button', {
    className: 'nbq-step-btn plan',
    type: 'button',
    textContent: 'เครื่องคำนวณแผน',
    title: 'Step 2: เครื่องคำนวณแผนของคุณ — กรอก/ลาก Entry, SL, TP, Risk (%) เอง ระบบคิด R:R และขนาดไม้ให้',
  });
  const explainBtn = el('button', {
    className: 'nbq-step-btn explain wide',
    type: 'button',
    textContent: 'ให้ AI อธิบาย (1 เครดิต)',
    disabled: true,
  });
  const stepActions = el('div', { className: 'nbq-step-actions' }, stepAnalysisBtn, calcBtn, explainBtn);

  const renderModeUI = () => {
    const m = ANALYSIS_MODES[analysisMode] ?? ANALYSIS_MODES.smc;
    modeSmcBtn.classList.toggle('active', analysisMode === 'smc');
    modeIctBtn.classList.toggle('active', analysisMode === 'ict');
    modeSmcBtn.title = ANALYSIS_MODES.smc.title;
    modeIctBtn.title = ANALYSIS_MODES.ict.title;
    modeInfo.textContent = m.description;
    modeInfo.title = m.glossary.map(([en, th]) => `${en} — ${th}`).join('\n');
    stepAnalysisBtn.textContent = `วิเคราะห์ ${analysisMode === 'ict' ? 'ICT' : 'SMC'} ใหม่`;
  };
  const updateExplainState = () => {
    explainBtn.disabled = running || !lastStructure;
    if (!lastStructure) {
      explainBtn.title = 'กด "วิเคราะห์ SMC ใหม่" หรือ "วิเคราะห์ ICT ใหม่" ก่อน';
    } else if (hasKey()) {
      explainBtn.title = `ใช้ API Key ${PROVIDERS[config.provider]?.label ?? 'BYOK'} ของคุณเอง (ไม่หักเครดิตฟรี)`;
    } else {
      explainBtn.title = proMode
        ? 'ส่งเฉพาะ JSON จาก SMC Engine ให้ AI สรุปเป็นภาษาไทย (1 เครดิต · ถ้า cache hit ไม่หักเครดิต)'
        : 'ส่งเฉพาะ JSON จาก SMC Engine ให้ AI สรุปเป็นภาษาไทย (1 เครดิต · ถ้า cache hit ไม่หักเครดิต)';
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
  const creditBar = el('div', { className: 'nbq-credit' },
    el('span', {}, document.createTextNode('เครดิตคงเหลือ: '), creditBalanceEl),
    topUpBtn,
  );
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
    }
  };
  async function refreshCreditBalance() {
    const res = await fetchCreditBalance();
    if (res) {
      creditIsAdmin = Boolean(res.isAdmin);
      applyCreditBalance(res.balance);
    }
  }
  topUpBtn.onclick = () => {
    if (topUpModal) { try { topUpModal.close(); } catch { /* ignore */ } }
    topUpModal = openPromptPayModal({
      currentBalance: creditBalance,
      onBalanceChange: (balance) => applyCreditBalance(balance),
      onPaid: (balance) => {
        applyCreditBalance(balance);
        addMessage('assistant', `เติมเครดิตสำเร็จ +60 เครดิต — เครดิตคงเหลือ ${balance} เครดิต (อายุการใช้งาน 12 เดือน)`, 'Billing · PromptPay');
      },
    });
  };

  // ---- Free quota UI
  const quotaText = el('span', { className: 'nbq-quota-text' });
  const quotaBar = el('div', { className: 'nbq-quota' }, quotaText);
  const quotaExhausted = el('div', { className: 'nbq-quota-exhausted', textContent: QUOTA_EXHAUSTED_MESSAGE });
  const footer = el('div', { className: 'nbq-foot' },
    creditBar,
    quotaBar,
    quotaExhausted,
    el('div', {
      className: 'nbq-foot-note',
      textContent: proMode
        ? 'โซนจาก SMC Engine ฟรี 100% · AI อธิบายเป็นทางเลือก 1 เครดิต/ครั้ง (cache hit ไม่หัก) · BYOK ไม่จำกัด'
        : 'โซนจาก SMC Engine ฟรี 100% · AI อธิบายเป็นทางเลือก 1 เครดิต/ครั้ง (cache hit ไม่หัก)',
    }),
  );

  const syncDot = () => { dot.classList.toggle('ready', hasKey() || quota.remaining > 0); };
  const syncQuotaUI = () => {
    const byok = hasKey();
    quotaBar.style.display = byok ? 'none' : 'flex';
    quotaExhausted.style.display = !byok && quota.remaining <= 0 ? 'block' : 'none';
    quotaText.textContent = `โควตาฟรีวันนี้: ${quota.remaining}/${quota.limit}`;
    quotaBar.title = byok
      ? 'ใช้ API Key ของคุณเอง (BYOK) — ไม่จำกัดเครดิต'
      : proMode
        ? 'AI อธิบายโครงสร้าง 1 เครดิต/ครั้ง (cache hit ไม่หัก) — ใส่ API Key ของคุณเองเพื่อใช้แบบไม่จำกัด'
        : 'AI อธิบายโครงสร้าง 1 เครดิต/ครั้ง (cache hit ไม่หัก) — เติมเครดิตได้ที่ปุ่มด้านบน';
    syncDot();
    updateExplainState();
  };
  const applyQuota = ({ quotaRemaining, quotaLimit, resetAt } = {}) => {
    if (typeof quotaRemaining === 'number' && Number.isFinite(quotaRemaining)) {
      quota.remaining = Math.max(0, quotaRemaining);
    }
    if (typeof quotaLimit === 'number' && Number.isFinite(quotaLimit)) quota.limit = quotaLimit;
    if (resetAt !== undefined) quota.resetAt = resetAt;
    syncQuotaUI();
  };
  async function refreshQuota() {
    if (hasKey()) { syncQuotaUI(); return; }
    const res = await fetchFreeQuota();
    if (res) {
      quota.remaining = res.quotaRemaining;
      quota.limit = res.quotaLimit;
      quota.resetAt = res.resetAt;
    }
    syncQuotaUI();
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

  // ---- Messages (clean: no OHLC table, no raw step/debug log)
  const msgs = el('div', { className: 'nbq-msgs' });
  const scrollBottom = () => { msgs.scrollTop = msgs.scrollHeight; };
  const renderWelcome = () => {
    const box = el('div', { className: 'nbq-empty' });
    box.append(
      el('b', { textContent: 'NextBrain Quant V1.0 — Deterministic SMC' }),
      document.createTextNode(
        '\n• โซนจาก SMC Engine คำนวณด้วยโค้ดล้วน (ฟรี ไม่ใช้เครดิต)\n' +
        '• Step 1: กดวิเคราะห์เพื่อวาดโครงสร้าง/โซนบนกราฟ\n' +
        '• AI อธิบายภาษาไทยเป็นทางเลือก (1 เครดิต/ครั้ง) — ไม่มี Signal Bot\n' +
        '• Step 2: เครื่องคำนวณแผนของคุณ กรอก/ลาก Entry, SL, TP, Risk เอง',
      ),
    );
    if (!hasKey()) {
      box.append(el('div', {
        style: 'margin-top:6px;color:#fbbf24',
        textContent: proMode
          ? `${PROVIDERS[config.provider]?.label ?? 'AI'} ยังไม่มี API Key — ใช้ SMC Engine ฟรี และ AI อธิบายได้ 15 เครดิต/วัน หรือกด ⚙ เพื่อใส่คีย์ของคุณเอง`
          : 'ใช้ SMC Engine ฟรี และ AI อธิบายได้ 15 เครดิต/วัน (หรือเติม 60 เครดิต 99 บาท)',
      }));
    }
    msgs.replaceChildren(box);
  };
  renderWelcome();

  function addMessage(kind, text, meta = '') {
    if (msgs.querySelector('.nbq-empty')) msgs.replaceChildren();
    const wrap = el('div', { className: `nbq-msg ${kind}` });
    if (meta) wrap.append(el('div', { className: 'nbq-meta', textContent: meta }));
    const bubble = el('div', { className: 'nbq-bubble' });
    appendRichText(bubble, text || '');
    wrap.append(bubble);
    msgs.append(wrap);
    scrollBottom();
    return wrap;
  }

  function createProgress(label) {
    const text = el('span', { textContent: label });
    const row = el('div', { className: 'nbq-progress' }, el('span', { className: 'nbq-spin' }), text);
    if (msgs.querySelector('.nbq-empty')) msgs.replaceChildren();
    msgs.append(row);
    scrollBottom();
    return {
      update(next) { text.textContent = next; scrollBottom(); },
      remove() { row.remove(); },
    };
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
    if (lastStructure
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
      const lastTs = lastStructure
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
  const setBusy = (busy) => {
    running = busy;
    stepAnalysisBtn.disabled = busy;
    calcBtn.disabled = false;
    updateExplainState();
  };

  async function runStepOne() {
    if (running) return;
    setBusy(true);
    abortCtrl = new AbortController();
    const chartInfo = getChartInfo();
    const modeLabel = analysisMode === 'ict' ? 'ICT (Pro)' : 'SMC';
    const progress = createProgress(`SMC Engine กำลังวิเคราะห์โครงสร้าง ${modeLabel}...`);
    try {
      const res = await runStructureAnalysis({
        chartInfo,
        mode: analysisMode,
        lookback: 2,
        previousDrawingIds: structureDrawingIds,
        onStage: (_stage, label) => progress.update(label),
        signal: abortCtrl.signal,
      });
      structureDrawingIds.length = 0;
      structureDrawingIds.push(...res.drawingIds);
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

  async function runExplain() {
    if (running || !lastStructure) return;
    const info = lastStructure;
    const byok = hasKey();
    setBusy(true);
    abortCtrl = new AbortController();
    const progress = createProgress(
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
          : res.chargedSource === 'credit' ? 'ใช้ 1 เครดิตจากกระเป๋า' : 'ใช้โควตาฟรีรายวัน 1 ครั้ง';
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
          });
        }
        void refreshCreditBalance();
        const message = err?.code === 'quota_exhausted' ? QUOTA_EXHAUSTED_MESSAGE : (err?.message || String(err));
        addMessage('error', message, 'AI อธิบายไม่สำเร็จ');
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

  const sidebar = el('aside', { className: 'nbq-side', 'aria-label': 'NextBrain Quant' },
    header, modeBar, stepActions, calculator.element, ...(proMode ? [cfgBox] : []), msgs, footer,
  );

  // ---- Open/close and header actions
  const updateBadge = () => {
    const info = getChartInfo();
    const { provider, ticker } = parseSymbol(info.symbol, 'binance');
    badge.textContent = `${ticker} · ${fmtTf(info.timeframe)} · ${provider}`;
  };
  const setOpen = (open) => {
    isOpen = Boolean(open);
    sidebar.classList.toggle('open', isOpen);
    toggleBtn.classList.toggle('active', isOpen);
    document.body.classList.toggle('nbq-open', isOpen);
    if (isOpen) { updateBadge(); if (!hasKey()) void refreshQuota(); void refreshCreditBalance(); }
    setTimeout(() => window.dispatchEvent(new Event('resize')), 40);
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
    stopPricePick();
    renderWelcome();
  };

  renderModeUI();
  syncQuotaUI();
  syncCreditUI();
  getTopBarSlot().append(toggleBtn);
  document.body.append(sidebar);
  updateBadge();
  if (!hasKey()) void refreshQuota();
  void refreshCreditBalance();

  // Keep badge fresh when user switches cell / symbol / timeframe
  const badgeTimer = setInterval(() => { if (isOpen) updateBadge(); }, 1500);

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    destroy() {
      clearInterval(badgeTimer);
      clearTimeout(calcTimer);
      stopPricePick();
      abortCtrl?.abort();
      try { topUpModal?.close(); } catch { /* ignore */ }
      removeCalcDrawing();
      window.removeEventListener('nbc:ai-drawings-cleared', onAiDrawingsCleared);
      document.body.classList.remove('nbq-open');
      toggleBtn.remove();
      sidebar.remove();
      styleEl.remove();
    },
  };
}
