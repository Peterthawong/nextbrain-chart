/**
 * Browser-side alerts for backend-free (Binance) mode. Implements the same request/response shapes
 * as the backend's /api/alerts so alertsPanel can use it as a drop-in `api()`. Alerts are stored in
 * localStorage and checked every 2 s against public prices of the alert's provider (Binance by default,
 * Hyperliquid via `provider: 'hyperliquid'`) - only while the page is open (no Telegram here; that
 * needs the backend). Crossing semantics match backend/alerts.py: the first sample is only a baseline.
 * Conditions: crosses_above / crosses_below / enters_zone (alias price_zone, fires once) and
 * close_above / close_below (judged on the CLOSED candle of the alert's `timeframe`, checked every 15 s).
 */
import { fetchCandles, priceFor, binancePrice, tfToMs, tfToInterval } from './marketData.js';
const KEY = 'vela.localAlerts';

const load = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v : []; } catch { return []; } };
const save = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* quota */ } };

// Kept for alertsPanel.js; the fetchers themselves live in marketData.js (Binance / Hyperliquid / MT5).
export { binancePrice, priceFor };

const CLOSE = new Set(['close_above', 'close_below']);
export const CONDITIONS = ['crosses_above', 'crosses_below', 'enters_zone', 'price_zone', 'close_above', 'close_below'];
const CLOSE_POLL_MS = 15_000; // candle-close checks do not need the 2 s price cadence

const hit = (a, prev, now) => {
  if (a.condition === 'crosses_above') return prev < a.price && a.price <= now;
  if (a.condition === 'crosses_below') return prev > a.price && a.price >= now;
  return !(a.zone_low <= prev && prev <= a.zone_high) && a.zone_low <= now && now <= a.zone_high;
};

/** Candles whose period has fully ended at `now` (the last one is still forming otherwise). */
export function closedCandles(candles, timeframe, now = Date.now()) {
  const ms = tfToMs(timeframe);
  return candles.filter((c) => c.time + ms <= now);
}

/** close_above / close_below test on one CLOSED candle. */
export const closeHit = (a, candle) => (a.condition === 'close_above' ? candle.close > a.price : candle.close < a.price);

export function describe(a) {
  const c = { crosses_above: 'ราคาตัดขึ้นเหนือ', crosses_below: 'ราคาตัดลงต่ำกว่า', enters_zone: 'ราคาเข้าโซน', close_above: 'แท่งปิดเหนือ', close_below: 'แท่งปิดต่ำกว่า' }[a.condition];
  const lv = a.condition === 'enters_zone' ? `${a.zone_low}-${a.zone_high}` : a.price;
  const tf = CLOSE.has(a.condition) ? ` [${a.timeframe}]` : '';
  return `${a.symbol} ${c} ${lv}${tf} (ราคา ${a.trigger_price})${a.note ? ' - ' + a.note : ''}`;
}

function validate(a) {
  if (!['crosses_above', 'crosses_below', 'enters_zone', 'close_above', 'close_below'].includes(a.condition)) throw new Error('invalid condition');
  if (!['active', 'triggered', 'disabled'].includes(a.status)) throw new Error('invalid status');
  if (!a.symbol) throw new Error('symbol is required');
  if (a.condition === 'enters_zone') {
    if (!Number.isFinite(a.zone_low) || !Number.isFinite(a.zone_high)) throw new Error('zone_low and zone_high are required');
    if (a.zone_low > a.zone_high) throw new Error('zone_low must be <= zone_high');
  } else if (!Number.isFinite(a.price)) throw new Error('price is required');
  if (CLOSE.has(a.condition)) {
    try { tfToMs(a.timeframe); tfToInterval(a.timeframe); } catch { throw new Error('timeframe is required for close_above / close_below'); }
  }
}

export function createLocalAlerts({ onTrigger, intervalMs = 2000 } = {}) {
  const prev = new Map();
  const lastClosed = new Map(); // alert id -> open time of the last closed candle already examined
  let lastCloseCheck = 0;
  let busy = false;
  const providerOf = (a) => a.provider ?? 'binance'; // alerts saved before providers existed are Binance's

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const items = load();
      const active = items.filter((a) => a.status === 'active');
      const priceAlerts = active.filter((a) => !CLOSE.has(a.condition));
      const closeAlerts = active.filter((a) => CLOSE.has(a.condition));
      const pk = (a) => `${providerOf(a)}|${a.symbol}`;
      const prices = Object.fromEntries(await Promise.all([...new Set(priceAlerts.map(pk))].map(async (k) => {
        const [p, ...t] = k.split('|');
        return [k, await priceFor(p, t.join('|'))];
      })));
      const closes = new Map(); // alert id -> latest closed candle
      if (closeAlerts.length && Date.now() - lastCloseCheck >= CLOSE_POLL_MS) {
        lastCloseCheck = Date.now();
        const groups = new Map();
        for (const a of closeAlerts) { const k = `${pk(a)}|${a.timeframe}`; (groups.get(k) ?? groups.set(k, []).get(k)).push(a); }
        await Promise.all([...groups.values()].map(async ([a0, ...rest]) => {
          try {
            const c = await fetchCandles({ provider: providerOf(a0), ticker: a0.symbol, timeframe: a0.timeframe, limit: 3 });
            const last = closedCandles(c, a0.timeframe).at(-1);
            if (last) for (const a of [a0, ...rest]) closes.set(a.id, last);
          } catch { /* offline / rate limit: try again next round */ }
        }));
      }
      const fresh = load(); // re-read: the user may have edited alerts while we were fetching
      const fired = [];
      const trigger = (a, price) => { Object.assign(a, { status: 'triggered', triggered_at: Date.now(), trigger_price: price }); fired.push({ ...a }); };
      for (const a of fresh) {
        if (a.status !== 'active') continue;
        if (CLOSE.has(a.condition)) {
          const c = closes.get(a.id);
          if (!c || c.time <= (lastClosed.get(a.id) ?? 0)) continue;
          const first = !lastClosed.has(a.id);
          lastClosed.set(a.id, c.time);
          const closedAt = c.time + tfToMs(a.timeframe);
          // Only a candle that closed after the watch started, and (right after a page load) still recent.
          if (closedAt <= a.created_at || (first && Date.now() - closedAt > 2 * tfToMs(a.timeframe))) continue;
          if (closeHit(a, c)) trigger(a, c.close);
          continue;
        }
        const now = prices[pk(a)];
        if (now == null) continue;
        const p = prev.get(a.id);
        prev.set(a.id, now);
        if (p != null && hit(a, p, now)) trigger(a, now);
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
      const condition = body.condition === 'price_zone' ? 'enters_zone' : body.condition;
      const z = condition === 'enters_zone';
      const a = {
        id: `alert_${crypto.randomUUID().replace(/-/g, '')}`, symbol: body.symbol, condition,
        provider: body.provider ?? 'binance',
        ...(CLOSE.has(condition) ? { timeframe: body.timeframe == null ? undefined : String(body.timeframe) } : {}),
        ...(z ? { zone_low: body.zone_low, zone_high: body.zone_high } : { price: body.price }),
        note: body.note || '', drawing_id: body.drawing_id ?? null, drawing_type: body.drawing_type ?? null,
        status: 'active', created_at: Date.now(), triggered_at: null,
      };
      validate(a); items.push(a); save(items); return a;
    }
    const i = items.findIndex((a) => a.id === id);
    if (i < 0) throw new Error('alert not found');
    if (method === 'DELETE') { items.splice(i, 1); save(items); prev.delete(id); lastClosed.delete(id); return { deleted: id }; }
    if (method === 'PATCH') {
      const old = items[i];
      const next = { ...old, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v != null)) };
      validate(next);
      if (next.status === 'active' && (old.status !== 'active' || ['price', 'zone_low', 'zone_high', 'condition', 'timeframe'].some((k) => k in body))) {
        next.triggered_at = null; delete next.trigger_price; prev.delete(id); lastClosed.delete(id);
      }
      items[i] = next; save(items); return next;
    }
    throw new Error(`unsupported ${method}`);
  }
  return { api, destroy: () => clearInterval(timer) };
}
