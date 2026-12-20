/**
 * Optional IC Markets cTrader partner link.
 * Controlled by build-time env `VITE_IC_PARTNERS_URL` (default "" = hidden).
 * Nothing is rendered or injected when the value is empty/invalid, so personal builds and
 * screen recordings stay free of broker promotions until the partners link is approved.
 */

/** Validate and normalize the partner URL; returns '' unless it is an http(s) URL. */
export function normalizeIcPartnersUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return url.toString();
  } catch {
    return '';
  }
}

export function getIcPartnersUrl() {
  return normalizeIcPartnersUrl(import.meta.env?.VITE_IC_PARTNERS_URL);
}

export function mountIcPartnersLink() {
  const url = getIcPartnersUrl();
  if (!url) return null;

  if (!document.getElementById('nbc-partner-css')) {
    document.head.append(Object.assign(document.createElement('style'), {
      id: 'nbc-partner-css',
      textContent: `
.nbc-partner{position:fixed;right:12px;bottom:112px;z-index:59;display:inline-flex;align-items:center;gap:5px;padding:4px 10px;font:12px system-ui,sans-serif;color:#bfdbfe;text-decoration:none;background:rgba(15,19,28,.9);border:1px solid #2b4a78;border-radius:6px;transition:background .15s,border-color .15s,color .15s}
.nbc-partner:hover{background:#172554;border-color:#60a5fa;color:#fff}
@media (max-width:720px){.nbc-partner{right:12px;bottom:148px}}
`,
    }));
  }

  const a = document.createElement('a');
  a.className = 'nbc-partner';
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer sponsored';
  a.textContent = 'เทรด cTrader กับ IC Markets';
  a.title = 'เปิดบัญชี IC Markets cTrader ผ่านลิงก์พาร์ทเนอร์';
  a.setAttribute('aria-label', a.title);
  document.body.append(a);
  return a;
}
