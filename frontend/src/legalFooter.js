/**
 * Homepage footer with legal links required for the storefront (Omise review).
 * Links point to the static /terms and /privacy pages in frontend/public/.
 */
const CSS = `
.nbc-legal-footer{position:fixed;left:50%;bottom:6px;transform:translateX(-50%);z-index:59;display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:center;max-width:calc(100vw - 24px);padding:4px 12px;font:10.5px system-ui,-apple-system,sans-serif;color:#64748b;background:rgba(11,14,20,.88);border:1px solid rgba(42,49,66,.55);border-radius:999px;box-shadow:0 2px 10px #0005;backdrop-filter:blur(4px)}
.nbc-legal-footer a{color:#94a3b8;text-decoration:none;white-space:nowrap}
.nbc-legal-footer a:hover{color:#e2e8f0;text-decoration:underline}
.nbc-legal-footer .nbc-legal-sep{color:#334155}
@media (min-width:960px){body.nbq-open .nbc-legal-footer{left:calc(50% + 170px)}}
@media (max-width:720px){.nbc-legal-footer{bottom:4px;gap:7px;padding:3px 9px;font-size:9.5px}}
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
  const copy = Object.assign(document.createElement('span'), { textContent: '© 2569 Next Brain Chart' });
  footer.append(home, sep1, terms, sep2, privacy, copy);
  document.body.append(footer);
  return footer;
}
