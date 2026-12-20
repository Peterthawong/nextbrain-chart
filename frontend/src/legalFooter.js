/**
 * Homepage footer with legal links required for the storefront (Omise review).
 * Links point to the static /terms, /privacy and /licenses pages in frontend/public/.
 */
const CSS = `
body.nbc-has-legal-footer #app{height:calc(100% - var(--nbc-footer-h,26px))}
body.nbc-has-legal-footer.nbc-has-topbar #app{height:calc(100% - var(--nbc-topbar-h,36px) - var(--nbc-footer-h,26px))}
.nbc-legal-footer{position:fixed;left:0;right:0;bottom:0;height:26px;z-index:59;display:flex;align-items:center;gap:10px;flex-wrap:nowrap;justify-content:center;padding:0 12px;overflow:hidden;font:10.5px system-ui,-apple-system,sans-serif;color:#64748b;background:#0b0e14;border-top:1px solid #1e2536}
.nbc-legal-footer a{color:#94a3b8;text-decoration:none;white-space:nowrap}
.nbc-legal-footer a:hover{color:#e2e8f0;text-decoration:underline}
.nbc-legal-footer .nbc-legal-sep{color:#334155}
.nbc-legal-footer .nbc-legal-copy{white-space:nowrap}
@media (max-width:720px){.nbc-legal-footer{gap:7px;padding:0 8px;font-size:9.5px}}
@media (max-width:480px){.nbc-legal-footer .nbc-legal-copy{display:none}}
`;

export function mountLegalFooter() {
  if (document.getElementById('nbc-legal-footer')) return null;
  if (!document.getElementById('nbc-legal-footer-css')) {
    document.head.append(Object.assign(document.createElement('style'), {
      id: 'nbc-legal-footer-css',
      textContent: CSS,
    }));
  }
  const footer = Object.assign(document.createElement('footer'), {
    id: 'nbc-legal-footer',
    className: 'nbc-legal-footer',
  });
  const home = Object.assign(document.createElement('a'), { href: '/', textContent: 'หน้าแรก' });
  const sep1 = Object.assign(document.createElement('span'), { className: 'nbc-legal-sep', textContent: '·' });
  const terms = Object.assign(document.createElement('a'), { href: '/terms', textContent: 'ข้อตกลงการใช้บริการ' });
  const sep2 = Object.assign(document.createElement('span'), { className: 'nbc-legal-sep', textContent: '·' });
  const privacy = Object.assign(document.createElement('a'), { href: '/privacy', textContent: 'นโยบายความเป็นส่วนตัว' });
  const sep3 = Object.assign(document.createElement('span'), { className: 'nbc-legal-sep', textContent: '·' });
  const licenses = Object.assign(document.createElement('a'), { href: '/licenses', textContent: 'ใบอนุญาต' });
  const copy = Object.assign(document.createElement('span'), { className: 'nbc-legal-copy', textContent: '© 2569 Next Brain Chart' });
  footer.append(home, sep1, terms, sep2, privacy, sep3, licenses, copy);
  document.body.classList.add('nbc-has-legal-footer');
  document.body.append(footer);
  setTimeout(() => window.dispatchEvent(new Event('resize')), 40);
  return footer;
}
