/**
 * Browser-side alerts for backend-free (Binance) mode. Implements the same request/response shapes
 * as the backend's /api/alerts so alertsPanel can use it as a drop-in `api()`. Alerts are stored in
 * localStorage and checked every 2 s against Binance public prices - only while the page is open
 * (no Telegram here; that needs the backend). Crossing semantics match backend/alerts.py: the first
 * sample is only a baseline.
 */
const KEY = 'vela.localAlerts';
const HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api.binance.us'];

const load = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v : []; } catch { return []; } };
const save = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* quota */ } };

let host = 0;
export async function binancePrice(symbol) {
  for (let i = 0; i < HOSTS.length; i++) {
    const h = (host + i) % HOSTS.length;
    try {
      const r = await fetch(`${HOSTS[h]}/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`);
      if (!r.ok) continue;
      host = h;
      const p = parseFloat((await r.json()).price);
      if (p > 0) return p;
    } catch { /* geo-block / offline: try the next host, stay silent */ }
  }
  return null;
}

const hit = (a, prev, now) => {
  if (a.condition === 'crosses_above') return prev < a.price && a.price <= now;
  if (a.condition === 'crosses_below') return prev > a.price && a.price >= now;
  return !(a.zone_low <= prev && prev <= a.zone_high) && a.zone_low <= now && now <= a.zone_high;
};

export function describe(a) {
  const c = { crosses_above: 'crossed above', crosses_below: 'crossed below', enters_zone: 'entered zone' }[a.condition];
  const lv = a.condition === 'enters_zone' ? `${a.zone_low}-${a.zone_high}` : a.price;
  return `${a.symbol} ${c} ${lv} (price ${a.trigger_price})${a.note ? ' - ' + a.note : ''}`;
}

function validate(a) {
  if (!['crosses_above', 'crosses_below', 'enters_zone'].includes(a.condition)) throw new Error('invalid condition');
  if (!['active', 'triggered', 'disabled'].includes(a.status)) throw new Error('invalid status');
  if (!a.symbol) throw new Error('symbol is required');
  if (a.condition === 'enters_zone') {
    if (!Number.isFinite(a.zone_low) || !Number.isFinite(a.zone_high)) throw new Error('zone_low and zone_high are required');
    if (a.zone_low > a.zone_high) throw new Error('zone_low must be <= zone_high');
  } else if (!Number.isFinite(a.price)) throw new Error('price is required');
}

export function createLocalAlerts({ onTrigger, intervalMs = 2000 } = {}) {
  const prev = new Map();
  let busy = false;

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const items = load();
      const active = items.filter((a) => a.status === 'active');
      const syms = [...new Set(active.map((a) => a.symbol))];
      const prices = Object.fromEntries(await Promise.all(syms.map(async (s) => [s, await binancePrice(s)])));
      const fresh = load(); // re-read: the user may have edited alerts while we were fetching
      const fired = [];
      for (const a of fresh) {
        const now = prices[a.symbol];
        if (a.status !== 'active' || now == null) continue;
        const p = prev.get(a.id);
        prev.set(a.id, now);
        if (p != null && hit(a, p, now)) { Object.assign(a, { status: 'triggered', triggered_at: Date.now(), trigger_price: now }); fired.push({ ...a }); }
      }
      if (fired.length) { save(fresh); fired.forEach((a) => onTrigger?.(a, describe(a))); }
    } finally { busy = false; }
  }
  const timer = setInterval(tick, intervalMs);

  /** Drop-in for alertsPanel's api(path, opts): same paths, same JSON shapes. */
  async function api(path, opts = {}) {
    const method = opts.method ?? 'GET';
    const [, id] = path.split('?')[0].match(/^\/api\/alerts\/?(.*)$/) ?? [];
    const body = opts.body ? JSON.parse(opts.body) : {};
    const items = load();
    if (method === 'GET') return items;
    if (method === 'POST') {
      const z = body.condition === 'enters_zone';
      const a = {
        id: `alert_${crypto.randomUUID().replace(/-/g, '')}`, symbol: body.symbol, condition: body.condition,
        ...(z ? { zone_low: body.zone_low, zone_high: body.zone_high } : { price: body.price }),
        note: body.note || '', drawing_id: body.drawing_id ?? null, drawing_type: body.drawing_type ?? null,
        status: 'active', created_at: Date.now(), triggered_at: null,
      };
      validate(a); items.push(a); save(items); return a;
    }
    const i = items.findIndex((a) => a.id === id);
    if (i < 0) throw new Error('alert not found');
    if (method === 'DELETE') { items.splice(i, 1); save(items); prev.delete(id); return { deleted: id }; }
    if (method === 'PATCH') {
      const old = items[i];
      const next = { ...old, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v != null)) };
      validate(next);
      if (next.status === 'active' && (old.status !== 'active' || ['price', 'zone_low', 'zone_high', 'condition'].some((k) => k in body))) {
        next.triggered_at = null; delete next.trigger_price; prev.delete(id);
      }
      items[i] = next; save(items); return next;
    }
    throw new Error(`unsupported ${method}`);
  }
  return { api, destroy: () => clearInterval(timer) };
}
