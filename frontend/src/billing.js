/**
 * Billing & credit ledger frontend helpers (single plan: 99 THB / 60 credits / 12 months).
 * - GET  /api/billing/balance
 * - POST /api/billing/create-promptpay
 * Modal shows PromptPay QR and polls balance every 4 seconds until credits increase.
 */
import { getBackendUrl, getClientId } from './freeQuota.js';
import { createUserIdRow } from './userId.js';

export const TOPUP_PLAN_TEXT = '99 บาท / 60 เครดิต · อายุการใช้งาน 12 เดือน · ไม่หักเครดิตหากระบบขัดข้อง';
export const BILLING_POLL_MS = 4000;

async function readJson(res) {
  const text = await res.text();
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

function billingError(status, payload) {
  const detail = payload?.detail;
  const msg = typeof detail === 'string'
    ? detail
    : (detail?.message || payload?.message || `เซิร์ฟเวอร์ตอบกลับ HTTP ${status}`);
  const err = new Error(msg);
  err.status = status;
  return err;
}

export async function fetchCreditBalance({ signal, fetchImpl = fetch } = {}) {
  try {
    const q = new URLSearchParams({ client_id: getClientId() });
    const res = await fetchImpl(`${getBackendUrl()}/api/billing/balance?${q}`, {
      headers: { Accept: 'application/json', 'X-Client-Id': getClientId() },
      signal,
    });
    if (!res.ok) return null;
    const data = await readJson(res);
    const raw = data?.balance ?? data?.credit_balance ?? data?.credits;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
    return {
      balance: Math.max(0, raw),
      userId: data?.user_id ?? getClientId(),
      isAdmin: Boolean(data?.is_admin),
    };
  } catch {
    return null;
  }
}

export async function createPromptPayOrder({ signal, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${getBackendUrl()}/api/billing/create-promptpay`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Client-Id': getClientId(),
    },
    body: JSON.stringify({ client_id: getClientId() }),
    signal,
  });
  const payload = await readJson(res);
  if (!res.ok) throw billingError(res.status, payload);
  if (!payload || typeof payload !== 'object') throw new Error('เซิร์ฟเวอร์ส่งข้อมูล PromptPay ไม่ถูกต้อง');
  return payload;
}

const CSS = `
.nbc-credit-overlay{position:fixed;inset:0;z-index:130;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(2,6,16,.76);backdrop-filter:blur(2px)}
.nbc-credit-overlay.open{display:flex}
.nbc-credit-modal{width:min(380px,100%);max-height:86vh;overflow-y:auto;background:#0f131c;color:#cbd5e1;border:1px solid #2a3142;border-radius:12px;box-shadow:0 18px 56px #000d;font:12.5px/1.55 system-ui,sans-serif;padding:16px 18px}
.nbc-credit-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:8px}
.nbc-credit-head h3{margin:0;font-size:15px;color:#f1f5f9}
.nbc-credit-close{width:26px;height:26px;flex-shrink:0;display:grid;place-items:center;background:#161c2b;border:1px solid #2a3142;border-radius:6px;color:#cbd5e1;cursor:pointer;font-size:15px;line-height:1}
.nbc-credit-close:hover{background:#1f283d;color:#fff}
.nbc-credit-plan{padding:8px 10px;border:1px solid #2b4a78;border-radius:7px;background:#0b1322;color:#bfdbfe;font-size:12px;line-height:1.45;margin-bottom:10px}
.nbc-credit-qrwrap{display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px;border:1px solid #1e2536;border-radius:8px;background:#fff;min-height:180px;justify-content:center}
.nbc-credit-qr{width:220px;height:220px;max-width:100%;object-fit:contain;display:none;border-radius:4px;background:#fff}
.nbc-credit-qr.show{display:block}
.nbc-credit-loading{color:#334155;font-size:12px;text-align:center}
.nbc-credit-meta{margin-top:9px;display:flex;flex-direction:column;gap:3px;font-size:10.5px;color:#94a3b8;word-break:break-all}
.nbc-credit-status{margin-top:9px;font-size:11px;color:#93c5fd;min-height:16px}
.nbc-credit-status.err{color:#fca5a5}
.nbc-credit-status.ok{color:#4ade80}
.nbc-credit-btns{display:flex;gap:6px;margin-top:10px}
.nbc-credit-btns button{flex:1;padding:6px 10px;border:1px solid #2a3142;border-radius:6px;background:#1e2536;color:#e2e8f0;cursor:pointer;font:12px system-ui,sans-serif}
.nbc-credit-btns button:hover{background:#293349}
.nbc-credit-legal{margin-top:9px;padding-top:8px;border-top:1px solid #1e2536;display:flex;flex-wrap:wrap;gap:6px 12px;font-size:10.5px}
.nbc-credit-legal a{color:#93c5fd;text-decoration:none}
.nbc-credit-legal a:hover{color:#fff;text-decoration:underline}
.nbc-credit-uid{margin:0 0 9px}
`;

/**
 * Open the PromptPay top-up modal.
 * @param {{ currentBalance?: number, onBalanceChange?: (balance:number)=>void, onPaid?: (balance:number)=>void }} opts
 */
export function openPromptPayModal({ currentBalance = 0, onBalanceChange, onPaid } = {}) {
  if (!document.getElementById('nbc-credit-css')) {
    document.head.append(Object.assign(document.createElement('style'), { id: 'nbc-credit-css', textContent: CSS }));
  }

  const make = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };

  const overlay = make('div', { className: 'nbc-credit-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'เติมเครดิต PromptPay' });
  const modal = make('div', { className: 'nbc-credit-modal' });
  const title = make('h3', { textContent: 'เติมเครดิต PromptPay' });
  const closeBtn = make('button', { className: 'nbc-credit-close', type: 'button', textContent: '×', title: 'ปิด', 'aria-label': 'ปิดหน้าต่างเติมเครดิต' });
  const head = make('div', { className: 'nbc-credit-head' }, title, closeBtn);
  const plan = make('div', { className: 'nbc-credit-plan', textContent: TOPUP_PLAN_TEXT });
  const uidWrap = make('div', { className: 'nbc-credit-uid' }, createUserIdRow({ label: 'รหัสผู้ใช้ (user_id):' }));
  const loading = make('div', { className: 'nbc-credit-loading', textContent: 'กำลังสร้าง QR Code PromptPay...' });
  const qrImg = make('img', { className: 'nbc-credit-qr', alt: 'PromptPay QR Code' });
  const qrWrap = make('div', { className: 'nbc-credit-qrwrap' }, loading, qrImg);
  const meta = make('div', { className: 'nbc-credit-meta' });
  const status = make('div', { className: 'nbc-credit-status', textContent: 'รอการชำระเงิน — ระบบตรวจสอบเครดิตอัตโนมัติทุก 4 วินาที' });
  const legal = make('div', { className: 'nbc-credit-legal' },
    make('a', { href: '/terms', target: '_blank', rel: 'noopener', textContent: 'ข้อตกลงการใช้บริการ' }),
    make('span', { textContent: '·' }),
    make('a', { href: '/privacy', target: '_blank', rel: 'noopener', textContent: 'นโยบายความเป็นส่วนตัว' }),
    make('span', { textContent: '·' }),
    make('a', { href: 'mailto:contact@nextbrainth.com', textContent: 'ติดต่อ support' }),
  );
  const closeFooterBtn = make('button', { type: 'button', textContent: 'ปิด' });
  const btns = make('div', { className: 'nbc-credit-btns' }, closeFooterBtn);
  modal.append(head, plan, uidWrap, qrWrap, meta, status, legal, btns);
  overlay.append(modal);

  let closed = false;
  let pollTimer = null;
  let polling = false;
  let baseline = Number.isFinite(Number(currentBalance)) ? Number(currentBalance) : 0;
  const ctrl = new AbortController();

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function close() {
    if (closed) return;
    closed = true;
    stopPolling();
    try { ctrl.abort(); } catch { /* ignore */ }
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  }

  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  function setStatus(text, cls = '') {
    status.textContent = text;
    status.className = `nbc-credit-status ${cls}`.trim();
  }

  async function checkBalance() {
    if (closed || polling) return;
    polling = true;
    try {
      const res = await fetchCreditBalance();
      if (closed || !res) return;
      if (typeof res.balance === 'number') onBalanceChange?.(res.balance);
      if (res.balance > baseline) {
        stopPolling();
        setStatus(`ชำระเงินสำเร็จ! เครดิตคงเหลือ ${res.balance} เครดิต`, 'ok');
        onPaid?.(res.balance);
        close();
      }
    } finally {
      polling = false;
    }
  }

  closeBtn.onclick = close;
  closeFooterBtn.onclick = close;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  overlay.classList.add('open');

  (async () => {
    try {
      // Refresh baseline first so an already existing balance is not mistaken for a new payment.
      const initial = await fetchCreditBalance({ signal: ctrl.signal });
      if (closed) return;
      if (initial) {
        baseline = initial.balance;
        onBalanceChange?.(initial.balance);
      }
      const order = await createPromptPayOrder({ signal: ctrl.signal });
      if (closed) return;
      const qrUrl = order.qr_image_url
        || order.scannable_code?.image?.download_uri
        || order.scannable_code?.image?.uri
        || '';
      loading.style.display = qrUrl ? 'none' : '';
      if (qrUrl) {
        qrImg.src = qrUrl;
        qrImg.classList.add('show');
      } else {
        loading.textContent = 'ไม่ได้รับ QR Code จาก Omise — กรุณาลองใหม่';
        setStatus('สร้าง QR Code ไม่สำเร็จ', 'err');
        return;
      }
      const expires = order.expires_at ? new Date(order.expires_at) : null;
      const expiryText = expires && Number.isFinite(expires.getTime()) ? expires.toLocaleString('th-TH') : '-';
      meta.replaceChildren(
        make('div', { textContent: `รายการ: ${order.order_id || '-'}` }),
        make('div', { textContent: `ยอดชำระ: ${order.amount_thb ?? 99} บาท · รับ ${order.credits ?? 60} เครดิต` }),
        make('div', { textContent: `หมดอายุ QR: ${expiryText}` }),
      );
      setStatus('รอการชำระเงิน — สแกน QR ด้วยแอปธนาคาร ระบบตรวจสอบเครดิตอัตโนมัติทุก 4 วินาที');
      pollTimer = setInterval(checkBalance, BILLING_POLL_MS);
      // Check once shortly after creating the order in case of very fast confirmation.
      setTimeout(checkBalance, 1500);
    } catch (err) {
      if (closed) return;
      if (err?.name === 'AbortError') return;
      loading.textContent = err?.message || 'สร้าง QR Code ไม่สำเร็จ';
      setStatus(err?.message || 'สร้าง QR Code ไม่สำเร็จ', 'err');
    }
  })();

  return { close };
}
