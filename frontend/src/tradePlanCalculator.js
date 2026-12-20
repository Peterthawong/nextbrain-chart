/**
 * V1.0 Step 2 — "เครื่องคำนวณแผนของคุณ (Trade Plan Calculator)"
 * User enters (or drags the native Vela Position Box / clicks the chart) Entry, SL, TP and Risk (%).
 * The calculator only computes R:R and Position Size from the user's own numbers — no AI signal.
 */
const SETTINGS_KEY = 'nbc.tradePlan.settings';

const toNum = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string' && v.trim()) return Number(v.replace(/,/g, ''));
  return NaN;
};

const fmtMoney = (v) => (Number.isFinite(v)
  ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  : '-');

const fmtNum = (v, digits = 6) => (Number.isFinite(v)
  ? v.toLocaleString('en-US', { maximumFractionDigits: digits })
  : '-');

/**
 * Pure calculator. Returns direction, R:R, risk/reward amounts and position size.
 * Position Size (units) = (Balance × Risk% / 100) / |Entry − SL|
 */
export function computeTradePlan({ entry, stop, target, riskPercent, balance, contractSize = 1 }) {
  const e = toNum(entry);
  const s = toNum(stop);
  const t = toNum(target);
  const riskPct = toNum(riskPercent);
  const bal = toNum(balance);
  const contract = toNum(contractSize);
  const errors = [];

  if (!Number.isFinite(e) || e <= 0) errors.push('Entry ต้องเป็นราคามากกว่า 0');
  if (!Number.isFinite(s) || s <= 0) errors.push('SL ต้องเป็นราคามากกว่า 0');
  if (!Number.isFinite(t) || t <= 0) errors.push('TP ต้องเป็นราคามากกว่า 0');
  if (!Number.isFinite(riskPct) || riskPct <= 0 || riskPct > 100) errors.push('Risk (%) ต้องอยู่ระหว่าง 0–100');
  if (!Number.isFinite(bal) || bal <= 0) errors.push('Balance ต้องมากกว่า 0');
  if (!Number.isFinite(contract) || contract <= 0) errors.push('Contract Size ต้องมากกว่า 0');

  let direction = null;
  if (Number.isFinite(e) && Number.isFinite(s) && Number.isFinite(t)) {
    if (t > e && s < e) direction = 'long';
    else if (t < e && s > e) direction = 'short';
    else errors.push('SL และ TP ต้องอยู่คนละฝั่งของ Entry (LONG: SL < Entry < TP, SHORT: TP < Entry < SL)');
  }

  const riskPerUnit = Math.abs(e - s);
  const rewardPerUnit = Math.abs(t - e);
  if (Number.isFinite(riskPerUnit) && riskPerUnit <= 0 && Number.isFinite(e) && e > 0) {
    errors.push('SL ต้องไม่เท่ากับ Entry');
  }

  const valid = errors.length === 0 && Boolean(direction);
  const rr = valid && riskPerUnit > 0 ? rewardPerUnit / riskPerUnit : NaN;
  const riskAmount = valid ? (bal * riskPct) / 100 : NaN;
  const positionSize = valid && riskPerUnit > 0 ? riskAmount / riskPerUnit : NaN;
  const lots = valid && Number.isFinite(contract) && contract > 0 ? positionSize / contract : NaN;
  const rewardAmount = valid ? positionSize * rewardPerUnit : NaN;
  const notional = valid ? positionSize * e : NaN;
  const stopPercent = valid ? (riskPerUnit / e) * 100 : NaN;
  const targetPercent = valid ? (rewardPerUnit / e) * 100 : NaN;

  return {
    valid,
    errors,
    direction,
    entry: e,
    stop: s,
    target: t,
    riskPercent: riskPct,
    balance: bal,
    contractSize: contract,
    riskPerUnit,
    rewardPerUnit,
    rr,
    riskAmount,
    rewardAmount,
    positionSize,
    lots,
    notional,
    stopPercent,
    targetPercent,
  };
}

function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return {};
    return raw;
  } catch {
    return {};
  }
}

function saveSettings(patch) {
  try {
    const next = { ...loadSettings(), ...patch };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch { /* storage unavailable */ }
}

const CSS = `
.tp-calc{display:none;flex-direction:column;gap:8px;padding:10px 12px;border-bottom:1px solid #1e2536;background:#101624}
.tp-calc.open{display:flex}
.tp-calc-head{display:flex;flex-direction:column;gap:2px}
.tp-calc-head b{font-size:12px;color:#f1f5f9}
.tp-calc-head small{font-size:10px;color:#64748b;line-height:1.35}
.tp-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.tp-field{display:flex;flex-direction:column;gap:2px;font-size:10px;color:#94a3b8}
.tp-field.price{grid-column:span 1}
.tp-inputrow{display:flex;gap:3px}
.tp-calc input{width:100%;min-width:0;background:#0b0e14;color:#e2e8f0;border:1px solid #2a3142;border-radius:5px;padding:4px 6px;font:11px ui-monospace,SFMono-Regular,Consolas,monospace}
.tp-calc input:focus{outline:none;border-color:#2563eb}
.tp-pick{padding:0 6px;border:1px solid #2a3142;border-radius:5px;background:#1e2536;color:#93c5fd;font:10px system-ui,sans-serif;cursor:pointer;flex-shrink:0}
.tp-pick:hover{background:#293349;color:#fff}
.tp-pick.active{background:#2563eb;border-color:#2563eb;color:#fff}
.tp-results{display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;padding:7px 8px;border:1px solid #1e2536;border-radius:6px;background:#0b0e14;font-size:10.5px;color:#94a3b8}
.tp-results div{display:flex;justify-content:space-between;gap:6px}
.tp-results span:last-child{color:#e2e8f0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;text-align:right}
.tp-results .tp-dir{font-weight:700}
.tp-results .tp-dir.long{color:#34d399}
.tp-results .tp-dir.short{color:#f87171}
.tp-results .tp-rr span:last-child{color:#60a5fa;font-weight:700}
.tp-errors{font-size:10px;color:#f87171;line-height:1.35;min-height:0}
.tp-actions{display:flex;gap:5px;flex-wrap:wrap}
.tp-actions button{flex:1;min-width:80px;padding:5px 7px;border:1px solid #2a3142;border-radius:5px;background:#1e2536;color:#e2e8f0;font:10.5px system-ui,sans-serif;cursor:pointer}
.tp-actions button:hover{background:#293349}
.tp-actions button.primary{background:#166534;border-color:#166534;color:#fff}
.tp-actions button.primary:hover{background:#15803d}
.tp-note{font-size:9.5px;color:#64748b;line-height:1.35}
`;

export function createTradePlanCalculator({ onChange, onRedraw, onClear, onPickPrice, getLastPrice } = {}) {
  if (!document.getElementById('tp-calc-css')) {
    document.head.append(Object.assign(document.createElement('style'), { id: 'tp-calc-css', textContent: CSS }));
  }
  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };

  const settings = loadSettings();
  const entryIn = el('input', { type: 'text', inputMode: 'decimal', placeholder: '0.00', value: settings.entry ?? '' });
  const stopIn = el('input', { type: 'text', inputMode: 'decimal', placeholder: '0.00', value: settings.stop ?? '' });
  const targetIn = el('input', { type: 'text', inputMode: 'decimal', placeholder: '0.00', value: settings.target ?? '' });
  const riskIn = el('input', { type: 'text', inputMode: 'decimal', value: settings.riskPercent ?? '1' });
  const balanceIn = el('input', { type: 'text', inputMode: 'decimal', value: settings.balance ?? '1000' });
  const contractIn = el('input', { type: 'text', inputMode: 'decimal', value: settings.contractSize ?? '1' });

  const pickButtons = {};
  const priceField = (label, input, key) => {
    const btn = el('button', {
      className: 'tp-pick',
      type: 'button',
      textContent: 'ชี้',
      title: 'คลิกเพื่อเลือกราคาจากกราฟ (หรือลากกล่องบนกราฟเพื่อปรับราคา)',
    });
    btn.onclick = () => onPickPrice?.(key);
    pickButtons[key] = btn;
    return el('label', { className: 'tp-field price' }, label, el('div', { className: 'tp-inputrow' }, input, btn));
  };

  const dirEl = el('span', { className: 'tp-dir' });
  const rrEl = el('span');
  const riskAmtEl = el('span');
  const rewardAmtEl = el('span');
  const sizeEl = el('span');
  const lotsEl = el('span');
  const notionalEl = el('span');
  const stopPctEl = el('span');
  const targetPctEl = el('span');
  const errorsEl = el('div', { className: 'tp-errors' });

  const results = el('div', { className: 'tp-results' },
    el('div', {}, el('span', { textContent: 'ทิศทาง' }), dirEl),
    el('div', { className: 'tp-rr' }, el('span', { textContent: 'R:R' }), rrEl),
    el('div', {}, el('span', { textContent: 'เสี่ยง (Risk)' }), riskAmtEl),
    el('div', {}, el('span', { textContent: 'เป้า (Reward)' }), rewardAmtEl),
    el('div', {}, el('span', { textContent: 'ขนาดไม้ (Units)' }), sizeEl),
    el('div', {}, el('span', { textContent: 'จำนวน Lots' }), lotsEl),
    el('div', {}, el('span', { textContent: 'มูลค่าโพซิชัน' }), notionalEl),
    el('div', {}, el('span', { textContent: 'ระยะ SL / TP' }), el('span', {}, stopPctEl, document.createTextNode(' / '), targetPctEl)),
  );

  const drawBtn = el('button', { className: 'primary', type: 'button', textContent: 'วาด/อัปเดตกล่องบนกราฟ' });
  const lastBtn = el('button', { type: 'button', textContent: 'ใช้ราคาล่าสุด', title: 'เติม Entry ด้วยราคาล่าสุดของกราฟ' });
  const clearBtn = el('button', { type: 'button', textContent: 'ลบกล่องแผน' });

  const element = el('section', { className: 'tp-calc', 'aria-label': 'เครื่องคำนวณแผน Trade Plan' },
    el('div', { className: 'tp-calc-head' },
      el('b', { textContent: 'เครื่องคำนวณแผนของคุณ (Trade Plan Calculator)' }),
      el('small', { textContent: 'คุณกำหนด Entry / SL / TP / Risk เอง — ระบบคำนวณ R:R และขนาดไม้ให้ ไม่มี AI ฟันธงจุดเข้า-ออก' }),
    ),
    el('div', { className: 'tp-grid' },
      priceField('Entry (ราคาเข้า)', entryIn, 'entry'),
      priceField('SL (จุดตัดขาดทุน)', stopIn, 'stop'),
      priceField('TP (เป้ากำไร)', targetIn, 'target'),
      el('label', { className: 'tp-field' }, 'Risk (%)', riskIn),
      el('label', { className: 'tp-field' }, 'Balance (ทุน)', balanceIn),
      el('label', { className: 'tp-field' }, 'Contract Size', contractIn),
    ),
    results,
    errorsEl,
    el('div', { className: 'tp-actions' }, drawBtn, lastBtn, clearBtn),
    el('div', { className: 'tp-note', textContent: 'กรอกตัวเลขเอง ใช้ปุ่ม "ชี้" คลิกราคาบนกราฟ หรือลากกล่อง LONG/SHORT บนกราฟเพื่อปรับ Entry/SL/TP — ตัวเลขจะอัปเดตกลับมาที่นี่' }),
  );

  const values = () => ({
    entry: entryIn.value,
    stop: stopIn.value,
    target: targetIn.value,
    riskPercent: riskIn.value,
    balance: balanceIn.value,
    contractSize: contractIn.value,
  });

  const compute = () => computeTradePlan(values());

  const render = (plan) => {
    dirEl.textContent = plan.direction ? plan.direction.toUpperCase() : '-';
    dirEl.className = `tp-dir ${plan.direction ?? ''}`;
    rrEl.textContent = plan.valid ? `1:${plan.rr.toFixed(2)}` : '-';
    riskAmtEl.textContent = plan.valid ? `${fmtMoney(plan.riskAmount)}` : '-';
    rewardAmtEl.textContent = plan.valid ? `${fmtMoney(plan.rewardAmount)}` : '-';
    sizeEl.textContent = plan.valid ? fmtNum(plan.positionSize, 6) : '-';
    lotsEl.textContent = plan.valid ? fmtNum(plan.lots, 4) : '-';
    notionalEl.textContent = plan.valid ? fmtMoney(plan.notional) : '-';
    stopPctEl.textContent = plan.valid ? `${plan.stopPercent.toFixed(2)}%` : '-';
    targetPctEl.textContent = plan.valid ? `${plan.targetPercent.toFixed(2)}%` : '-';
    errorsEl.textContent = plan.valid ? '' : (plan.errors[0] ?? '');
  };

  const update = ({ notify = true } = {}) => {
    const plan = compute();
    render(plan);
    if (notify) onChange?.(plan);
    return plan;
  };

  for (const input of [entryIn, stopIn, targetIn, riskIn, balanceIn, contractIn]) {
    input.addEventListener('input', () => update({ notify: true }));
  }
  const persistSettings = () => saveSettings({
    riskPercent: riskIn.value.trim(),
    balance: balanceIn.value.trim(),
    contractSize: contractIn.value.trim(),
  });
  for (const input of [riskIn, balanceIn, contractIn]) input.addEventListener('change', persistSettings);

  drawBtn.onclick = () => onRedraw?.(compute());
  clearBtn.onclick = () => { onClear?.(); update({ notify: false }); };
  lastBtn.onclick = async () => {
    try {
      const price = await getLastPrice?.();
      if (Number.isFinite(price)) {
        entryIn.value = String(price);
        update({ notify: true });
      }
    } catch { /* ignore */ }
  };

  const setLevels = ({ entry, stop, target } = {}, { notify = false } = {}) => {
    if (Number.isFinite(entry)) entryIn.value = String(entry);
    if (Number.isFinite(stop)) stopIn.value = String(stop);
    if (Number.isFinite(target)) targetIn.value = String(target);
    return update({ notify });
  };

  const setField = (field, value) => {
    const map = { entry: entryIn, stop: stopIn, target: targetIn };
    const input = map[field];
    if (!input || !Number.isFinite(Number(value))) return compute();
    input.value = String(value);
    return update({ notify: true });
  };

  const setPicking = (field = null) => {
    for (const [key, btn] of Object.entries(pickButtons)) {
      btn.classList.toggle('active', key === field);
      btn.textContent = key === field ? 'คลิกบนกราฟ' : 'ชี้';
    }
  };

  const open = (show) => element.classList.toggle('open', Boolean(show));
  const isOpen = () => element.classList.contains('open');
  render(compute());

  return {
    element,
    open,
    isOpen,
    compute,
    update,
    setLevels,
    setField,
    setPicking,
    getValues: values,
    destroy() { element.remove(); },
  };
}
