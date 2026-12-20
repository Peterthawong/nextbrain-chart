/**
 * Displays the id to quote to support, with a small copy button: the account id of a signed-in
 * customer, otherwise the random id of this browser.
 * Shown in Quant Panel Settings and the PromptPay top-up modal for support reference.
 */
import { getClientId } from './freeQuota.js';
import { getSession, onSessionChange } from './session.js';

const currentId = () => getSession()?.user.id ?? getClientId();

const CSS = `
.nbc-uid-row{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:10.5px;color:#94a3b8;line-height:1.4}
.nbc-uid-code{font:10px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;color:#cbd5e1;background:#0b0e14;border:1px solid #2a3142;border-radius:4px;padding:2px 5px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:all}
.nbc-uid-copy{padding:2px 6px;border:1px solid #2a3142;border-radius:4px;background:#1e2536;color:#93c5fd;font:10px system-ui,sans-serif;cursor:pointer;white-space:nowrap}
.nbc-uid-copy:hover{background:#293349;color:#fff}
.nbc-uid-copy.copied{border-color:#166534;background:#14532d;color:#bbf7d0}
`;

export async function copyToClipboard(text) {
  const value = String(text ?? '');
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function createUserIdRow({ label = 'รหัสผู้ใช้ (user_id):' } = {}) {
  if (!document.getElementById('nbc-uid-css')) {
    document.head.append(Object.assign(document.createElement('style'), { id: 'nbc-uid-css', textContent: CSS }));
  }
  const uid = currentId();
  const row = Object.assign(document.createElement('div'), { className: 'nbc-uid-row' });
  const text = Object.assign(document.createElement('span'), { textContent: label });
  const code = Object.assign(document.createElement('code'), {
    className: 'nbc-uid-code',
    textContent: uid,
    title: uid,
  });
  const btn = Object.assign(document.createElement('button'), {
    className: 'nbc-uid-copy',
    type: 'button',
    textContent: 'คัดลอก',
    title: 'คัดลอกรหัสผู้ใช้สำหรับติดต่อ support',
  });
  btn.onclick = async () => {
    const ok = await copyToClipboard(currentId());
    btn.textContent = ok ? 'คัดลอกแล้ว ✓' : 'คัดลอกไม่สำเร็จ';
    btn.classList.toggle('copied', ok);
    setTimeout(() => {
      btn.textContent = 'คัดลอก';
      btn.classList.remove('copied');
    }, 1600);
  };
  row.append(text, code, btn);
  const stop = onSessionChange(() => {
    if (!row.isConnected) { stop(); return; } // its window was closed
    code.textContent = currentId();
    code.title = currentId();
  });
  return row;
}
