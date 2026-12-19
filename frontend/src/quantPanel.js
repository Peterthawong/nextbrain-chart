/**
 * NextBrain Quant Sidebar (V.2 Step 2): collapsible left AI chat panel (BYOK, browser-only).
 * Includes:
 *   - Provider & API Key settings (Gemini, DeepSeek, OpenRouter, Groq) stored strictly in localStorage
 *   - Transparent step-by-step execution log (Labor Illusion) with compact OHLCV table & total time
 *   - "✨ Quant" toggle button matching existing bottom-right controls
 */
import { PROVIDERS, loadQuantConfig, saveQuantConfig, runQuantAgent } from './quantAgent.js';
import { listAiDrawings } from './aiTools.js';
import { parseSymbol } from './marketData.js';

const css = `
.nbq-toggle{position:fixed;right:278px;bottom:80px;z-index:60;padding:4px 11px;font:12px system-ui,sans-serif;color:#e2e8f0;background:rgba(15,19,28,.92);border:1px solid #3b4b6b;border-radius:6px;cursor:pointer;display:flex;align-items:center;gap:5px;transition:background .15s,border-color .15s}
.nbq-toggle:hover{background:#1a2234;border-color:#60a5fa}
.nbq-toggle.active{background:#2563eb;border-color:#2563eb;color:#fff}
.nbq-toggle .nbq-dot{width:6px;height:6px;border-radius:50%;background:#64748b}
.nbq-toggle .nbq-dot.ready{background:#22c55e}
.nbq-toggle.active .nbq-dot.ready{background:#bbf7d0}

@media (max-width:720px){
  .nbq-toggle{right:12px;bottom:114px}
}
@media (min-width:960px){
  body.nbq-open #app{margin-left:340px;width:calc(100% - 340px)}
}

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

.nbq-cfg{display:none;flex-direction:column;gap:7px;padding:10px 12px;border-bottom:1px solid #1e2536;background:#121723}
.nbq-cfg.open{display:flex}
.nbq-cfg label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#94a3b8}
.nbq-cfg select,.nbq-cfg input{background:#0b0e14;color:#e2e8f0;border:1px solid #2a3142;border-radius:5px;padding:5px 7px;font:12px system-ui,sans-serif;min-width:0}
.nbq-cfg select:focus,.nbq-cfg input:focus,.nbq-input:focus{outline:none;border-color:#2563eb}
.nbq-keyrow{display:flex;gap:5px}
.nbq-keyrow input{flex:1}
.nbq-cfg-actions{display:flex;gap:6px;align-items:center;margin-top:2px}
.nbq-btn{padding:5px 10px;border-radius:5px;border:1px solid #2a3142;background:#1e2536;color:#e2e8f0;cursor:pointer;font:12px system-ui,sans-serif}
.nbq-btn:hover{background:#293349}
.nbq-btn.primary{background:#2563eb;border-color:#2563eb;color:#fff}
.nbq-btn.primary:hover{background:#1d4ed8}
.nbq-btn:disabled{opacity:.55;cursor:default}
.nbq-note{font-size:10.5px;color:#64748b;line-height:1.35}
.nbq-warn{font-size:10.5px;color:#fbbf24;background:#261f0e;border:1px solid #594414;border-radius:5px;padding:5px 7px;line-height:1.35;display:none}
.nbq-warn.show{display:block}
.nbq-cfg-msg{font-size:11px;color:#4ade80}

.nbq-msgs{flex:1;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:10px}
.nbq-empty{color:#94a3b8;font-size:12px;background:#131824;border:1px dashed #2a3142;border-radius:8px;padding:10px;line-height:1.5}
.nbq-empty b{color:#e2e8f0}
.nbq-chips{display:flex;flex-wrap:wrap;gap:6px;padding:0 12px 8px}
.nbq-chip{padding:4px 8px;border-radius:999px;font:11px system-ui,sans-serif;background:#151c2c;border:1px solid #2a3142;color:#cbd5e1;cursor:pointer}
.nbq-chip:hover{border-color:#3b82f6;color:#fff}
.nbq-presets{display:flex;flex-wrap:wrap;align-items:center;gap:5px;padding:7px 12px;border-top:1px solid #1e2536;background:#0d111a}
.nbq-presets-label{font-size:10px;font-weight:700;letter-spacing:.04em;color:#60a5fa;text-transform:uppercase;margin-right:1px}
.nbq-preset{padding:3px 8px;border-radius:5px;font:10.5px system-ui,sans-serif;background:#101c31;border:1px solid #2b4a78;color:#bfdbfe;cursor:pointer}
.nbq-preset:hover{border-color:#60a5fa;background:#172554;color:#fff}

.nbq-msg{display:flex;flex-direction:column;gap:5px}
.nbq-msg.user{align-items:flex-end}
.nbq-bubble{max-width:92%;padding:8px 10px;border-radius:8px;word-break:break-word;white-space:pre-wrap}
.nbq-msg.user .nbq-bubble{background:#1d4ed8;color:#fff;border-bottom-right-radius:2px}
.nbq-msg.assistant .nbq-bubble{background:#151b28;color:#e2e8f0;border:1px solid #242c3e;border-bottom-left-radius:2px;max-width:100%}
.nbq-msg.error .nbq-bubble{background:#2d1518;color:#fca5a5;border:1px solid #7f1d1d;max-width:100%}

.nbq-steps{background:#0b0e14;border:1px solid #1e2536;border-radius:7px;padding:7px 8px;display:flex;flex-direction:column;gap:5px}
.nbq-step{display:flex;flex-direction:column;gap:4px;font-size:11px;color:#cbd5e1}
.nbq-step-line{display:flex;align-items:flex-start;gap:6px}
.nbq-st{width:12px;height:12px;flex-shrink:0;margin-top:2px;display:grid;place-items:center;font-size:10px}
.nbq-st.run{border:2px solid #334155;border-top-color:#60a5fa;border-radius:50%;animation:nbq-spin .8s linear infinite}
.nbq-st.done{color:#4ade80}
.nbq-st.err{color:#f87171}
.nbq-step-sum{font-size:10.5px;color:#64748b;border-top:1px solid #182032;padding-top:4px;margin-top:2px;display:flex;justify-content:space-between;gap:6px}
.nbq-live{display:flex;align-items:flex-start;gap:6px;font-size:11px;color:#93c5fd;padding:2px 0}
.nbq-live-txt{display:flex;flex-direction:column;gap:1px;min-width:0}
.nbq-live-sub{font-size:10px;color:#64748b;animation:nbq-pulse 1.6s ease-in-out infinite}
@keyframes nbq-pulse{0%,100%{opacity:.65}50%{opacity:1}}

.nbq-ohlc{width:100%;border-collapse:collapse;font:10px/1.35 ui-monospace,SFMono-Regular,Consolas,monospace;color:#94a3b8;margin-left:18px;max-width:calc(100% - 18px);background:#0f131c;border:1px solid #1e2536;border-radius:4px;overflow:hidden}
.nbq-ohlc th,.nbq-ohlc td{padding:2px 4px;text-align:right;border-bottom:1px solid #161d2c}
.nbq-ohlc th:first-child,.nbq-ohlc td:first-child{text-align:left}
.nbq-ohlc th{color:#64748b;font-weight:500;background:#111723}
.nbq-ohlc tr:last-child td{border-bottom:0;color:#e2e8f0}

.nbq-foot{padding:8px 12px 10px;border-top:1px solid #1e2536;background:#0b0e14;display:flex;flex-direction:column;gap:6px}
.nbq-compose{display:flex;gap:6px;align-items:flex-end}
.nbq-input{flex:1;resize:none;min-height:34px;max-height:110px;background:#111622;color:#f1f5f9;border:1px solid #2a3142;border-radius:6px;padding:7px 8px;font:12px/1.35 system-ui,sans-serif}
.nbq-send{height:34px;padding:0 12px;border-radius:6px;border:0;background:#2563eb;color:#fff;font:12px system-ui,sans-serif;cursor:pointer;flex-shrink:0}
.nbq-send:hover{background:#1d4ed8}
.nbq-send.stop{background:#b91c1c}
.nbq-send:disabled{opacity:.5;cursor:default}

@keyframes nbq-spin{to{transform:rotate(360deg)}}
`;

function fmtNum(n) {
  if (!Number.isFinite(n)) return '-';
  const abs = Math.abs(n);
  if (abs >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (abs >= 1) return n.toFixed(abs >= 100 ? 2 : 3);
  return n.toPrecision(4);
}

function fmtVol(v) {
  if (!Number.isFinite(v)) return '-';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return v.toFixed(v >= 10 ? 0 : 2);
}

function fmtTime(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtTf(tf) {
  const s = String(tf ?? '');
  if (/^\d+$/.test(s)) return s === '60' ? '1h' : s === '240' ? '4h' : `${s}m`;
  return s || '15m';
}

function fmtElapsed(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  return `${s}วิ`;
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

function buildOhlcTable(candles) {
  const tbl = document.createElement('table');
  tbl.className = 'nbq-ohlc';
  const thead = document.createElement('thead');
  const hrow = document.createElement('tr');
  for (const h of ['เวลา', 'O', 'H', 'L', 'C', 'V']) {
    const th = document.createElement('th');
    th.textContent = h;
    hrow.append(th);
  }
  thead.append(hrow);
  tbl.append(thead);
  const tbody = document.createElement('tbody');
  for (const c of candles) {
    const tr = document.createElement('tr');
    for (const val of [fmtTime(c.time), fmtNum(c.open), fmtNum(c.high), fmtNum(c.low), fmtNum(c.close), fmtVol(c.volume)]) {
      const td = document.createElement('td');
      td.textContent = val;
      tr.append(td);
    }
    tbody.append(tr);
  }
  tbl.append(tbody);
  return tbl;
}

const CLEAR_CHIP = 'ล้างโซน AI ทั้งหมดบนกราฟนี้';
const QUICK_PROMPTS = [
  'หาแนวรับ-แนวต้านแล้ววาดโซน พร้อมเสนอเฝ้าดู',
  'วิเคราะห์แท่งเทียนล่าสุด 15m สั้นๆ',
  CLEAR_CHIP,
];
const ICT_PRESETS = [
  {
    label: 'Liquidity Sweep',
    prompt: 'สแกน Liquidity Sweep (BSL/SSL) ล่าสุดจากแท่งเทียนจริง แล้ววาดด้วย addZone พร้อมป้ายสั้นๆ',
  },
  {
    label: 'EQH/EQL',
    prompt: 'สแกนหา EQH/EQL ล่าสุดจากแท่งเทียนจริง แล้ววาดด้วย addZone พร้อมป้ายสั้นๆ',
  },
  {
    label: 'FVG',
    prompt: 'สแกนหา Fair Value Gap (FVG) ล่าสุดจากแท่งเทียนจริง แล้ววาดโซนด้วย addZone พร้อมป้ายสั้นๆ',
  },
  {
    label: 'OB',
    prompt: 'สแกนหา Order Block (OB) ล่าสุดจากแท่งเทียนจริง แล้ววาดโซนด้วย addZone พร้อมป้ายสั้นๆ',
  },
  {
    label: 'Opening Range',
    prompt: 'วาดกรอบ Opening Range 09:30–09:45 ET (21:30–21:45 น. เวลาไทย) จากแท่งเทียนจริงด้วย addZone พร้อมป้ายสั้นๆ',
  },
];

export function mountQuantPanel(ws) {
  const styleEl = Object.assign(document.createElement('style'), { textContent: css });
  document.head.append(styleEl);

  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  };

  let config = loadQuantConfig();
  let isOpen = false;
  let running = false;
  let abortCtrl = null;
  const history = []; // [{ role, text }]

  const hasKey = () => Boolean((config.keys?.[config.provider] ?? '').trim());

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
    className: 'nbq-toggle',
    type: 'button',
    title: 'เปิด/ปิดผู้ช่วย AI NextBrain Quant (BYOK)',
  }, dot, document.createTextNode('✨ Quant'));

  // ---- Sidebar shell
  const badge = el('div', { className: 'nbq-badge' });
  const cfgBtn = el('button', { className: 'nbq-icon', type: 'button', title: 'ตั้งค่า API Key (BYOK)', textContent: '⚙' });
  const clearBtn = el('button', { className: 'nbq-icon', type: 'button', title: 'ล้างบทสนทนา', textContent: '🗑' });
  const closeBtn = el('button', { className: 'nbq-icon', type: 'button', title: 'พับแผง Quant', textContent: '×' });

  const header = el('div', { className: 'nbq-head' },
    el('div', { className: 'nbq-title' }, el('b', { textContent: '✨ NextBrain Quant' }), badge),
    el('div', { className: 'nbq-hbtns' }, cfgBtn, clearBtn, closeBtn),
  );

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
    el('div', { className: 'nbq-note', textContent: 'Key แต่ละค่ายเก็บแยกกันใน localStorage ของเบราว์เซอร์นี้เท่านั้น ไม่ส่งผ่านเซิร์ฟเวอร์เรา' }),
  );

  const syncDot = () => { dot.classList.toggle('ready', hasKey()); };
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
    syncDot();
  };
  provSel.value = config.provider;
  syncCfgFields();

  provSel.onchange = () => {
    config.provider = provSel.value;
    saveQuantConfig(config);
    syncCfgFields();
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
    syncDot();
    cfgMsg.textContent = config.keys[p] ? 'บันทึกแล้ว' : 'ล้าง Key แล้ว';
  };
  delKeyBtn.onclick = () => {
    const p = provSel.value;
    delete config.keys[p];
    keyIn.value = '';
    saveQuantConfig(config);
    syncDot();
    cfgMsg.textContent = 'ลบ Key แล้ว';
  };

  // ---- Chat messages + empty state
  const msgs = el('div', { className: 'nbq-msgs' });
  const renderEmpty = () => {
    const pLabel = PROVIDERS[config.provider]?.label ?? 'LLM';
    const box = el('div', { className: 'nbq-empty' });
    box.append(
      el('b', { textContent: 'ผู้ช่วยวิเคราะห์กราฟในเบราว์เซอร์ (0฿)' }),
      document.createTextNode('\n• ดึง OHLCV จริงก่อนวาดโซนทุกครั้ง\n• ตรวจเช็กป้ายชื่อ/ราคาอัตโนมัติ (Self-Check)\n• เสนอการ์ดให้คุณกด Start watching เอง'),
    );
    if (!hasKey()) {
      box.append(el('div', { style: 'margin-top:6px;color:#fbbf24', textContent: `ยังไม่มี API Key ของ ${pLabel} — กดปุ่ม ⚙ ด้านบนเพื่อตั้งค่า` }));
    }
    msgs.replaceChildren(box);
  };
  renderEmpty();

  // ---- Quick prompts (dynamic after each reply; defaults before chat starts)
  const chips = el('div', { className: 'nbq-chips' });
  let lastSuggestions = null;

  const hasAiDrawings = () => {
    try { return listAiDrawings().length > 0; } catch { return false; }
  };

  function renderChips(dynamicList = null, drawingCount = null) {
    lastSuggestions = Array.isArray(dynamicList) && dynamicList.length ? dynamicList : null;
    const base = lastSuggestions ? [...lastSuggestions] : [...QUICK_PROMPTS];
    const hasZones = drawingCount != null ? drawingCount > 0 : hasAiDrawings();
    if (lastSuggestions && hasZones && !base.some((q) => q.includes('ล้างโซน'))) {
      base.push(CLEAR_CHIP);
    }
    chips.replaceChildren(
      ...base.map((q) => el('button', {
        className: 'nbq-chip',
        type: 'button',
        textContent: q,
        onclick: () => { input.value = q; autoResize(); sendMessage(); },
      })),
    );
  }
  renderChips();

  // ---- Composer
  const input = el('textarea', { className: 'nbq-input', rows: 1, placeholder: 'สั่งวิเคราะห์กราฟ เช่น ตีโซนรับ 15m...' });
  const sendBtn = el('button', { className: 'nbq-send', type: 'button', textContent: 'ส่ง' });
  const footer = el('div', { className: 'nbq-foot' }, el('div', { className: 'nbq-compose' }, input, sendBtn));

  // ---- ICT/SMC preset shortcuts (one-click prompts, always available above quick replies)
  const presets = el('div', { className: 'nbq-presets' });
  const renderPresets = () => {
    presets.replaceChildren(
      el('span', { className: 'nbq-presets-label', textContent: 'ICT/SMC' }),
      ...ICT_PRESETS.map((p) => el('button', {
        className: 'nbq-preset',
        type: 'button',
        textContent: p.label,
        title: p.prompt,
        onclick: () => { input.value = p.prompt; autoResize(); sendMessage(); },
      })),
    );
  };
  renderPresets();

  const sidebar = el('aside', { className: 'nbq-side', 'aria-label': 'NextBrain Quant' }, header, cfgBox, msgs, presets, chips, footer);

  const autoResize = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(110, input.scrollHeight)}px`;
  };
  input.addEventListener('input', autoResize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });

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
    if (isOpen) { updateBadge(); input.focus(); }
    // Give CSS transition / layout a tick so Vela charts resize cleanly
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
    history.length = 0;
    renderChips(null);
    renderEmpty();
  };

  const scrollBottom = () => { msgs.scrollTop = msgs.scrollHeight; };

  function addUserBubble(text) {
    if (msgs.querySelector('.nbq-empty')) msgs.replaceChildren();
    const bubble = el('div', { className: 'nbq-bubble', textContent: text });
    const wrap = el('div', { className: 'nbq-msg user' }, bubble);
    msgs.append(wrap);
    scrollBottom();
  }

  const WAIT_SUB_MSGS = [
    'โมเดลกำลังประมวลผลข้อมูลเพิ่มเติม...',
    'ยังรอการตอบกลับจากผู้ให้บริการอยู่...',
    'กำลังวิเคราะห์โครงสร้างราคาอย่างละเอียด...',
    'ระบบยังทำงานปกติ โปรดรอสักครู่...',
  ];

  function createAssistantTurn() {
    const stepsBox = el('div', { className: 'nbq-steps' });
    const liveRow = el('div', { className: 'nbq-live' });
    const liveSpin = el('span', { className: 'nbq-st run' });
    const liveMain = el('span', { textContent: 'กำลังวางแผนการวิเคราะห์...' });
    const liveSub = el('span', { className: 'nbq-live-sub' });
    liveRow.append(liveSpin, el('div', { className: 'nbq-live-txt' }, liveMain, liveSub));

    const sumLine = el('div', { className: 'nbq-step-sum' });
    const sumLeft = el('span', { textContent: 'กำลังทำงาน 0วิ...' });
    const sumRight = el('span', { textContent: PROVIDERS[config.provider]?.label ?? '' });
    sumLine.append(sumLeft, sumRight);
    stepsBox.append(liveRow, sumLine);

    const wrap = el('div', { className: 'nbq-msg assistant' }, stepsBox);
    msgs.append(wrap);
    scrollBottom();

    const stepNodes = new Map();
    const startedAt = performance.now();
    let phaseStartedAt = startedAt;
    let currentPhaseLabel = 'กำลังวางแผนการวิเคราะห์...';

    const setLivePhase = (label) => {
      if (label === currentPhaseLabel) return;
      currentPhaseLabel = label;
      phaseStartedAt = performance.now();
      liveMain.textContent = label;
      liveSub.textContent = '';
      liveRow.style.display = 'flex';
      scrollBottom();
    };

    const timer = setInterval(() => {
      const now = performance.now();
      sumLeft.textContent = `กำลังทำงาน ${fmtElapsed(now - startedAt)}...`;
      const phaseElapsed = now - phaseStartedAt;
      if (phaseElapsed >= 8_000) {
        const idx = Math.floor((phaseElapsed - 8_000) / 4_000) % WAIT_SUB_MSGS.length;
        liveSub.textContent = `${WAIT_SUB_MSGS[idx]} (${fmtElapsed(phaseElapsed)} ในขั้นนี้)`;
      }
    }, 500);

    return {
      updatePhase(phase) {
        if (phase?.label) setLivePhase(phase.label);
      },
      updateStep(step) {
        let entry = stepNodes.get(step.id);
        if (!entry) {
          const icon = el('span', { className: 'nbq-st run' });
          const text = el('span');
          const row = el('div', { className: 'nbq-step' }, el('div', { className: 'nbq-step-line' }, icon, text));
          stepsBox.insertBefore(row, liveRow);
          entry = { row, icon, text, table: null };
          stepNodes.set(step.id, entry);
        }
        entry.text.textContent = step.label;
        entry.icon.className = `nbq-st ${step.status === 'done' ? 'done' : step.status === 'error' ? 'err' : 'run'}`;
        entry.icon.textContent = step.status === 'done' ? '✓' : step.status === 'error' ? '!' : '';

        if (step.status === 'running') {
          setLivePhase(step.label);
        } else if (step.status === 'done' || step.status === 'error') {
          setLivePhase('กำลังเตรียมขั้นตอนถัดไป...');
        }

        if (step.tool === 'getCandles' && step.status === 'done' && Array.isArray(step.meta?.candles) && step.meta.candles.length && !entry.table) {
          entry.table = buildOhlcTable(step.meta.candles);
          entry.row.append(entry.table);
        }
        scrollBottom();
      },
      finish({ text, elapsedMs, zonesAdded, watchesProposed }) {
        clearInterval(timer);
        liveRow.remove();
        const parts = [`ใช้เวลาทำงาน ${fmtElapsed(elapsedMs)}`];
        if (zonesAdded > 0) parts.push(`วาดโซน/แผนเทรดแล้ว ${zonesAdded} รายการ`);
        if (watchesProposed > 0) parts.push(`เสนอเฝ้าดู ${watchesProposed} รายการ`);
        sumLeft.textContent = parts.join(' · ');
        if (stepNodes.size === 0) stepsBox.remove();
        const bubble = el('div', { className: 'nbq-bubble' });
        appendRichText(bubble, text || 'ดำเนินการเสร็จแล้ว');
        wrap.append(bubble);
        scrollBottom();
      },
      fail(message, aborted = false) {
        clearInterval(timer);
        liveRow.remove();
        sumLeft.textContent = aborted ? 'ยกเลิกการทำงานแล้ว' : `หยุดทำงาน (${fmtElapsed(performance.now() - startedAt)})`;
        wrap.className = 'nbq-msg error';
        const bubble = el('div', { className: 'nbq-bubble', textContent: message });
        wrap.append(bubble);
        scrollBottom();
      },
    };
  }

  async function sendMessage() {
    if (running) {
      abortCtrl?.abort();
      return;
    }
    const text = input.value.trim();
    if (!text) return;

    if (!hasKey()) {
      cfgBox.classList.add('open');
      cfgBtn.classList.add('active');
      cfgMsg.textContent = '';
      keyIn.focus();
      return;
    }

    input.value = '';
    autoResize();
    updateBadge();
    addUserBubble(text);

    running = true;
    sendBtn.textContent = 'หยุด';
    sendBtn.classList.add('stop');
    abortCtrl = new AbortController();

    const ui = createAssistantTurn();
    const chartInfo = getChartInfo();
    const priorHistory = [...history];
    history.push({ role: 'user', text });

    try {
      const res = await runQuantAgent({
        userMessage: text,
        history: priorHistory,
        chartInfo,
        config,
        onStep: (s) => ui.updateStep(s),
        onPhase: (p) => ui.updatePhase(p),
        signal: abortCtrl.signal,
      });
      history.push({ role: 'assistant', text: res.text });
      ui.finish(res);
      renderChips(res.suggestions, res.aiDrawingCount);
    } catch (err) {
      const aborted = err?.name === 'AbortError';
      if (!aborted) history.pop(); // don't keep failed turn as completed history
      ui.fail(aborted ? 'ยกเลิกคำขอแล้ว' : (err?.message || String(err)), aborted);
    } finally {
      running = false;
      abortCtrl = null;
      sendBtn.textContent = 'ส่ง';
      sendBtn.classList.remove('stop');
    }
  }

  sendBtn.onclick = sendMessage;

  // Keep active chart badge fresh when user switches cell / symbol / timeframe
  const badgeTimer = setInterval(() => { if (isOpen) updateBadge(); }, 1500);
  updateBadge();

  document.body.append(toggleBtn, sidebar);

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    destroy() {
      clearInterval(badgeTimer);
      abortCtrl?.abort();
      document.body.classList.remove('nbq-open');
      toggleBtn.remove();
      sidebar.remove();
      styleEl.remove();
    },
  };
}
