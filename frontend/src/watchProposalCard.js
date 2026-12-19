/**
 * "Propose Watch" card: a small card in the bottom-right corner (never over the chart plot) shown when
 * aiTools.proposeWatch() proposes an alert. Nothing is created until the user presses "Start watching".
 */
import { WATCH_EVENT, proposalToAlert } from './aiTools.js';

const COND = {
  crosses_above: 'ราคาตัดขึ้นเหนือ', crosses_below: 'ราคาตัดลงต่ำกว่า', enters_zone: 'ราคาเข้าโซน',
  close_above: 'แท่งปิดเหนือ', close_below: 'แท่งปิดต่ำกว่า',
};
const css = `
.wp-stack{position:fixed;left:56px;bottom:80px;z-index:65;display:flex;flex-direction:column;gap:8px;width:280px;font:12px system-ui,sans-serif;transition:left .18s ease}
body.nbq-open .wp-stack{left:356px}
@media (max-width:720px){.wp-stack,body.nbq-open .wp-stack{left:12px;right:12px;bottom:84px;width:auto}}
.wp-card{padding:10px;color:#cbd5e1;background:#0f131c;border:1px solid #2a3142;border-left:3px solid #2563eb;border-radius:8px;box-shadow:0 4px 16px #0008}
.wp-card h5{margin:0 0 4px;font-size:12px;color:#e2e8f0}
.wp-card .wp-line{margin:2px 0}
.wp-card small{display:block;margin-top:6px;color:#64748b;line-height:1.35}
.wp-card .wp-err{color:#f87171}
.wp-card .wp-btns{display:flex;gap:6px;margin-top:8px}
.wp-card button{flex:1;padding:4px 8px;font:inherit;color:inherit;background:#1e2536;border:1px solid #2a3142;border-radius:4px;cursor:pointer}
.wp-card button.go{background:#2563eb;border-color:#2563eb;color:#fff}
.wp-card button:disabled{opacity:.6;cursor:default}
`;

/** @param {{ create: (body: object) => Promise<unknown> }} opts  create = attachAlertsPanel(...).create */
export function mountWatchProposalCard({ create }) {
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
  const stack = Object.assign(document.createElement('div'), { className: 'wp-stack' });
  document.body.append(stack);

  const div = (cls, text) => Object.assign(document.createElement('div'), { className: cls, textContent: text ?? '' });

  function show(p) {
    const card = div('wp-card');
    const level = p.condition === 'enters_zone' ? `${p.zone_low} – ${p.zone_high}` : p.price;
    const title = document.createElement('h5');
    title.textContent = `เสนอเฝ้าราคา${p.label ? ` · ${p.label}` : ''}`;
    const err = div('wp-line wp-err');
    const go = Object.assign(document.createElement('button'), { className: 'go', textContent: 'Start watching' });
    const no = Object.assign(document.createElement('button'), { textContent: 'ยกเลิก' });
    const warn = document.createElement('small');
    warn.textContent = 'watch ทำงานขณะกราฟเปิดอยู่ในแท็บเบราว์เซอร์';
    no.onclick = () => card.remove();
    go.onclick = async () => {
      go.disabled = no.disabled = true;
      try { await create(proposalToAlert(p)); card.remove(); }
      catch (e) { err.textContent = e.message || String(e); go.disabled = no.disabled = false; }
    };
    const btns = div('wp-btns');
    btns.append(go, no);
    const note = p.note ? div('wp-line', p.note) : '';
    card.append(title, div('wp-line', `${p.ticker} · ${p.timeframe} · ${p.provider}`), div('wp-line', `${COND[p.condition]} ${level}`), note, err, btns, warn);
    stack.append(card);
  }

  const onProposal = (e) => show(e.detail);
  window.addEventListener(WATCH_EVENT, onProposal);
  return { destroy() { window.removeEventListener(WATCH_EVENT, onProposal); stack.remove(); } };
}
