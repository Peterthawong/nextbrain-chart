/**
 * Transparency / support badge + modal.
 * Small link on the top bar; modal explains free data, BYOK privacy, cTrader read-only status,
 * and conditionally shows the IC Markets IB link only when VITE_IC_PARTNERS_URL is configured.
 */
import { getIcPartnersUrl } from './partnerLink.js';
import { getTopBarSlot } from './topBar.js';
import { isProMode } from './proMode.js';
import { hasBackend } from './freeQuota.js';

const css = `
.nbc-trans-badge{height:28px;padding:0 9px;display:inline-flex;align-items:center;justify-content:center;font:11px/1 system-ui,sans-serif;color:#93c5fd;background:rgba(15,19,28,.92);border:1px solid #2b4a78;border-radius:6px;cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s,color .15s}
.nbc-trans-badge:hover{background:#172554;border-color:#60a5fa;color:#fff}
.nbc-trans-overlay{position:fixed;inset:0;z-index:120;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(2,6,16,.72);backdrop-filter:blur(2px)}
.nbc-trans-overlay.open{display:flex}
.nbc-trans-modal{width:min(520px,100%);max-height:min(82vh,640px);overflow-y:auto;background:#0f131c;color:#cbd5e1;border:1px solid #2a3142;border-radius:10px;box-shadow:0 16px 48px #000c;font:12.5px/1.55 system-ui,sans-serif;padding:16px 18px}
.nbc-trans-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:10px}
.nbc-trans-head h3{margin:0;font-size:15px;color:#f1f5f9}
.nbc-trans-close{width:26px;height:26px;flex-shrink:0;display:grid;place-items:center;background:#161c2b;border:1px solid #2a3142;border-radius:6px;color:#cbd5e1;cursor:pointer;font-size:15px;line-height:1}
.nbc-trans-close:hover{background:#1f283d;color:#fff}
.nbc-trans-item{padding:9px 0;border-top:1px solid #1e2536}
.nbc-trans-item:first-of-type{border-top:0}
.nbc-trans-item b{display:block;color:#e2e8f0;margin-bottom:2px}
.nbc-trans-item p{margin:0;color:#94a3b8}
.nbc-trans-status{display:inline-block;margin-left:4px;padding:1px 6px;font-size:11px;color:#fde68a;background:#261f0e;border:1px solid #594414;border-radius:999px;white-space:nowrap}
.nbc-trans-ib{margin-top:8px;padding:8px 10px;border:1px dashed #2b4a78;border-radius:7px;background:#0b1322}
.nbc-trans-ib p{margin:0 0 6px;color:#bfdbfe}
.nbc-trans-ib a{display:inline-block;padding:4px 10px;font-size:12px;color:#fff;background:#2563eb;border-radius:5px;text-decoration:none}
.nbc-trans-ib a:hover{background:#1d4ed8}
@media (max-width:720px){.nbc-trans-badge{height:26px;font-size:10px;padding:0 7px}}
`;

const SECTIONS = [
  {
    title: 'ใช้ฟรีจริง ไม่หมกเม็ด',
    body: hasBackend()
      ? 'ข้อมูลสาธารณะ (Binance/Hyperliquid) ฟรี 100% พร้อมโควตา AI ฟรี 15 ครั้ง/วัน'
      : 'ข้อมูลสาธารณะ (Binance/Hyperliquid) วิเคราะห์ SMC และวาดแผนที่ ฟรีทั้งหมด ไม่จำกัดครั้ง คำนวณในเบราว์เซอร์ของคุณ ไม่ใช้ AI',
  },
  {
    title: 'คีย์ของคุณ อยู่ในเครื่องคุณ (BYOK)',
    body: 'API Key ที่คุณใส่เองจะถูกเก็บไว้เฉพาะใน Browser (localStorage) เราไม่เก็บและไม่แอบดู',
    proOnly: true,
  },
  {
    title: 'cTrader Read-only',
    body: 'เชื่อมต่อเพื่อดึงกราฟและดูข้อมูลเท่านั้น ไม่มีสิทธิ์กดเปิด/ปิดออเดอร์แทนคุณ',
    status: 'สถานะ: กำลังรอ Spotware อนุมัติ',
    proOnly: true,
  },
];

export function mountTransparencyBadge() {
  if (document.getElementById('nbc-trans-badge')) return null;

  if (!document.getElementById('nbc-trans-css')) {
    document.head.append(Object.assign(document.createElement('style'), {
      id: 'nbc-trans-css',
      textContent: css,
    }));
  }

  const badge = Object.assign(document.createElement('button'), {
    id: 'nbc-trans-badge',
    className: 'nbc-trans-badge',
    type: 'button',
    textContent: 'ความโปร่งใส / สนับสนุนเรา',
    title: 'อ่านนโยบายความโปร่งใสและช่องทางสนับสนุนโครงการ',
  });
  badge.setAttribute('aria-haspopup', 'dialog');

  const overlay = Object.assign(document.createElement('div'), {
    className: 'nbc-trans-overlay',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'ความโปร่งใส / สนับสนุนเรา',
  });

  const modal = Object.assign(document.createElement('div'), { className: 'nbc-trans-modal' });
  const head = Object.assign(document.createElement('div'), { className: 'nbc-trans-head' });
  const title = Object.assign(document.createElement('h3'), { textContent: 'ความโปร่งใส / สนับสนุนเรา' });
  const closeBtn = Object.assign(document.createElement('button'), {
    className: 'nbc-trans-close',
    type: 'button',
    textContent: '×',
    title: 'ปิด',
    'aria-label': 'ปิดหน้าต่างความโปร่งใส',
  });
  head.append(title, closeBtn);
  modal.append(head);

  const proMode = isProMode();
  for (const section of SECTIONS) {
    if (section.proOnly && !proMode) continue; // hide BYOK / cTrader from normal customer UI
    const item = Object.assign(document.createElement('div'), { className: 'nbc-trans-item' });
    const b = Object.assign(document.createElement('b'), { textContent: section.title });
    if (section.status) {
      const status = Object.assign(document.createElement('span'), {
        className: 'nbc-trans-status',
        textContent: section.status,
      });
      b.append(status);
    }
    const p = Object.assign(document.createElement('p'), { textContent: section.body });
    item.append(b, p);
    modal.append(item);
  }

  // IB/support link is rendered ONLY when VITE_IC_PARTNERS_URL is configured and valid.
  const partnersUrl = getIcPartnersUrl();
  if (partnersUrl) {
    const ib = Object.assign(document.createElement('div'), { className: 'nbc-trans-item nbc-trans-ib' });
    const ibTitle = Object.assign(document.createElement('b'), { textContent: 'เรื่องลิงก์สนับสนุน (IB)' });
    const ibText = Object.assign(document.createElement('p'), {
      textContent: 'หากคุณใช้แล้วชอบและกำลังจะเปิดบัญชี IC Markets อยู่แล้ว สามารถเปิดผ่านลิงก์นี้เพื่อช่วยค่าเซิร์ฟเวอร์ได้ครับ คุณไม่เสียสเปรดเพิ่ม และไม่มีการบังคับใดๆ',
    });
    const ibLink = Object.assign(document.createElement('a'), {
      href: partnersUrl,
      target: '_blank',
      rel: 'noopener noreferrer sponsored',
      textContent: 'เปิดบัญชี IC Markets ผ่านลิงก์พาร์ทเนอร์',
    });
    ib.append(ibTitle, ibText, ibLink);
    modal.append(ib);
  }

  overlay.append(modal);

  const open = () => {
    overlay.classList.add('open');
    closeBtn.focus();
  };
  const close = () => overlay.classList.remove('open');

  badge.onclick = open;
  closeBtn.onclick = close;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  const onKey = (e) => { if (e.key === 'Escape' && overlay.classList.contains('open')) close(); };
  document.addEventListener('keydown', onKey);

  getTopBarSlot().append(badge);
  document.body.append(overlay);

  return {
    open,
    close,
    destroy() {
      document.removeEventListener('keydown', onKey);
      badge.remove();
      overlay.remove();
    },
  };
}
