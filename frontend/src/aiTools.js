/**
 * AI Chart Tools (V.2 step 1): the small, typed surface an LLM will call to read the chart and mark it up.
 * No LLM is wired in yet and nothing here talks to a server of ours — everything runs in the browser.
 *
 *   getCandles      read OHLCV for any symbol the app supports
 *   addZone         draw a box / horizontal line, tagged into the 'ai-quant' group
 *   listAiDrawings  read back only the AI's own drawings (for a self-check loop)
 *   clearAiDrawings remove AI drawings only — the user's own drawings are never touched
 *   proposeWatch    PROPOSE an alert (human-in-the-loop): shows a card, the user presses "Start watching"
 */
import { fetchCandles, parseSymbol } from './marketData.js';
import { getMode } from './sourceMode.js';

export const AI_GROUP_ID = 'ai-quant';
export const AI_GROUP_NAME = 'AI Quant';
export const WATCH_EVENT = 'nbc:propose-watch';

let ws = null;
/** Call once with the VelaWorkspace. */
export function initAiTools(workspace) { ws = workspace; }

function chartOf(cell) {
  if (!ws) throw new Error('aiTools: call initAiTools(ws) first');
  return (cell ? ws.cell(cell) : ws.active).chart;
}
const defaultProvider = () => (getMode() === 'mt5' ? 'mt5' : 'binance');
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

/** OHLCV candles -> `[{ time, open, high, low, close, volume }]` (ascending). Defaults to the active chart. */
export async function getCandles({ symbol, timeframe, startTime, endTime, limit = 100, cell } = {}) {
  const chart = chartOf(cell);
  const { provider, ticker } = parseSymbol(symbol ?? chart.market.symbol, defaultProvider());
  return fetchCandles({ provider, ticker, timeframe: timeframe ?? chart.market.timeframe, startTime, endTime, limit });
}

function groupIds(chart) {
  return new Set(chart.drawings.groups().find((g) => g.id === AI_GROUP_ID)?.ids ?? []);
}

const ZONE_TONES = {
  resistance: { lineColor: '#f87171', fillColor: 'rgba(248, 113, 113, 0.12)', textColor: '#fecaca' },
  support: { lineColor: '#34d399', fillColor: 'rgba(52, 211, 153, 0.12)', textColor: '#a7f3d0' },
  breakout: { lineColor: '#fbbf24', fillColor: 'rgba(251, 191, 36, 0.12)', textColor: '#fde68a' },
  neutral: { lineColor: '#60a5fa', fillColor: 'rgba(96, 165, 250, 0.12)', textColor: '#dbeafe' },
  // ICT/SMC preset tones (one distinct color per setup)
  bsl: { lineColor: '#f472b6', fillColor: 'rgba(244, 114, 182, 0.12)', textColor: '#fbcfe8' },
  ssl: { lineColor: '#22d3ee', fillColor: 'rgba(34, 211, 238, 0.12)', textColor: '#a5f3fc' },
  eqh: { lineColor: '#fb923c', fillColor: 'rgba(251, 146, 60, 0.12)', textColor: '#fed7aa' },
  eql: { lineColor: '#a3e635', fillColor: 'rgba(163, 230, 53, 0.12)', textColor: '#d9f99d' },
  fvg: { lineColor: '#c084fc', fillColor: 'rgba(192, 132, 252, 0.12)', textColor: '#e9d5ff' },
  fvgBull: { lineColor: '#2dd4bf', fillColor: 'rgba(45, 212, 191, 0.14)', textColor: '#ccfbf1' },
  fvgBear: { lineColor: '#e879f9', fillColor: 'rgba(232, 121, 249, 0.12)', textColor: '#f5d0fe' },
  ob: { lineColor: '#f59e0b', fillColor: 'rgba(245, 158, 11, 0.12)', textColor: '#fde68a' },
  obBull: { lineColor: '#818cf8', fillColor: 'rgba(129, 140, 248, 0.14)', textColor: '#e0e7ff' },
  obBear: { lineColor: '#fb7185', fillColor: 'rgba(251, 113, 133, 0.12)', textColor: '#fecdd3' },
  openingRange: { lineColor: '#facc15', fillColor: 'rgba(250, 204, 21, 0.10)', textColor: '#fef08a' },
};

const BAND_ALIAS = { '1D': 'D', '1W': 'W', '1M': 'M' };
const normalizeBands = (list) => list.map((k) => BAND_ALIAS[String(k)] ?? String(k));

/** Pick a crisp dark-theme color tone from the drawing label (Thai or English). */
export function inferZoneTone(label = '') {
  const s = String(label).toLowerCase();
  const bull = /bull|บูล|\bbuy\b|long|รับ|ขึ้น/.test(s);
  const bear = /bear|แบร์|\bsell\b|short|ขาย|ลง/.test(s);

  // ICT/SMC labels are checked first so their exact setup colors are not swallowed by generic S/R keywords.
  if (/\bor\b|\borb\b|opening.?range|กรอบเปิด|ช่วงเปิด/.test(s)) return ZONE_TONES.openingRange;
  if (/\beqh\b|equal.?high|ไฮเท่ากัน/.test(s)) return ZONE_TONES.eqh;
  if (/\beql\b|equal.?low|โลว์เท่ากัน/.test(s)) return ZONE_TONES.eql;
  if (/\bssl\b|sell.?side|sweep.*(low|ล่าง|โลว์)|liq.*(low|ล่าง|โลว์)|สวีป.*(low|ล่าง|โลว์)/.test(s)) return ZONE_TONES.ssl;
  if (/\bbsl\b|buy.?side|sweep.*(high|บน|ไฮ)|liq.*(high|บน|ไฮ)|สวีป.*(high|บน|ไฮ)/.test(s)) return ZONE_TONES.bsl;
  if (/\bfvg\b|fair.?value|imbalance|ช่องว่างราคา|อิมบาลานซ์/.test(s)) {
    return bull ? ZONE_TONES.fvgBull : bear ? ZONE_TONES.fvgBear : ZONE_TONES.fvg;
  }
  if (/\bob\b|order.?block|ออเดอร์บล็อก|โซนคำสั่ง/.test(s)) {
    return bull ? ZONE_TONES.obBull : bear ? ZONE_TONES.obBear : ZONE_TONES.ob;
  }
  if (/ต้าน|resist|supply|sell|short|\bres\b/.test(s)) return ZONE_TONES.resistance;
  if (/รับ|support|demand|buy|long|\bsup\b/.test(s)) return ZONE_TONES.support;
  if (/เบรก|break|trigger|pivot|เฝ้า|watch|target|\btp\b|จุดตัด/.test(s)) return ZONE_TONES.breakout;
  return ZONE_TONES.neutral;
}

/**
 * Draw a zone or horizontal level matching Vela 0.11.4's exact DrawingText & DrawingController spec:
 * - Native `d.text` with required `value`, `size` ('small' = 12px), `hAlign`, `vAlign` (+ `color`, `bold`, `place`, `side`).
 * - `showOn` is applied via `chart.drawings.update()` because Vela 0.11.4's `DrawingController.add()` drops `init.showOn`.
 * - `bringToFront()` lifts the drawing above the candlestick layer (`startZ` defaults to `price - 0.5`, which buries
 *   box/hline text behind candles since `box` labels have no background halo stroke).
 * - Groups passed to `drawings.add()` are ignored by Vela, so the drawing is added to 'ai-quant' via `setGroups()`.
 */
export function addZone({ type = 'box', label, anchors, style, showOn, cell } = {}) {
  const chart = chartOf(cell);
  if (type !== 'box' && type !== 'hline') throw new Error(`addZone: type must be 'box' or 'hline', got '${type}'`);
  const need = type === 'box' ? 2 : 1;
  if (!Array.isArray(anchors) || anchors.length < need || !anchors.slice(0, need).every((a) => isNum(a?.price))) {
    throw new Error(`addZone: '${type}' needs ${need} anchor(s) with a numeric price${type === 'box' ? ' and time' : ''}`);
  }
  const lastTime = chart.getVisibleRange()?.to ?? Date.now();
  const pts = anchors.slice(0, need).map((a) => ({ time: isNum(a.time) ? a.time : lastTime, price: a.price }));
  if (type === 'box' && !anchors.slice(0, 2).every((a) => isNum(a.time))) throw new Error("addZone: 'box' anchors need a numeric time");

  const cleanLabel = label != null ? String(label).replace(/\s+/g, ' ').trim() : '';
  const tone = inferZoneTone(cleanLabel);
  const resolvedStyle = type === 'box'
    ? { lineColor: tone.lineColor, lineWidth: 1, lineStyle: 'solid', fillColor: tone.fillColor, ...(style ?? {}) }
    : { lineColor: tone.lineColor, lineWidth: 1, lineStyle: 'dashed', priceLabels: true, ...(style ?? {}) };
  const text = cleanLabel
    ? {
        value: cleanLabel,
        color: tone.textColor,
        size: 'small',
        hAlign: type === 'hline' ? 'right' : 'center',
        vAlign: type === 'hline' ? 'top' : 'center',
        bold: true,
        ...(type === 'hline' ? { place: 'end', side: 'above' } : {}),
      }
    : undefined;

  const d = chart.drawings.add(type, {
    paneId: 'price',
    anchors: pts,
    style: resolvedStyle,
    ...(text ? { text } : {}),
  });
  if (!d) throw new Error('addZone: the renderer could not create the drawing');
  if (Array.isArray(showOn) && showOn.length && typeof chart.drawings.update === 'function') {
    chart.drawings.update(d.id, { showOn: normalizeBands(showOn) });
  }
  if (typeof chart.drawings.bringToFront === 'function') {
    chart.drawings.bringToFront(d.id);
  }
  const groups = chart.drawings.groups();
  const ai = groups.find((g) => g.id === AI_GROUP_ID);
  const others = groups.filter((g) => g.id !== AI_GROUP_ID);
  chart.drawings.setGroups([...others, { id: AI_GROUP_ID, name: AI_GROUP_NAME, ids: [...(ai?.ids ?? []), d.id] }]);
  return chart.drawings.all().find((x) => x.id === d.id) ?? d;
}

/** The AI's drawings on a chart: `[{ id, type, label, anchors, prices, showOn, color }]`. */
export function listAiDrawings({ cell } = {}) {
  const chart = chartOf(cell);
  const ids = groupIds(chart);
  return chart.drawings.all().filter((d) => ids.has(d.id)).map((d) => {
    const ps = (d.anchors ?? []).map((a) => a.price);
    return {
      id: d.id, type: d.type, label: d.text?.value ?? '', anchors: d.anchors, showOn: d.showOn ?? null,
      color: d.style?.lineColor ?? null,
      prices: ps.length > 1 ? { low: Math.min(...ps), high: Math.max(...ps) } : { price: ps[0] },
    };
  });
}

/** Remove the given AI drawing ids (or every AI drawing when omitted). Ids outside the AI group are ignored. */
export function clearAiDrawings(ids, { cell } = {}) {
  const chart = chartOf(cell);
  const mine = groupIds(chart);
  const target = (ids == null ? [...mine] : [].concat(ids)).filter((id) => mine.has(id));
  if (target.length) chart.drawings.removeMany(target);
  return { removed: target, skipped: ids == null ? [] : [].concat(ids).filter((id) => !mine.has(id)) };
}

const CONDITIONS = ['crosses_above', 'crosses_below', 'enters_zone', 'price_zone', 'close_above', 'close_below'];

/**
 * Propose (never start) a watch. `price` is a number, or `[low, high]` / `{ low, high }` for a zone condition.
 * Returns the proposal and announces it to the card (watchProposalCard.js) via a window event.
 */
export function proposeWatch({ symbol, timeframe, condition, price, label = '', note = '', cell } = {}) {
  if (!CONDITIONS.includes(condition)) throw new Error(`proposeWatch: condition must be one of ${CONDITIONS.join(', ')}`);
  const chart = chartOf(cell);
  const { provider, ticker } = parseSymbol(symbol ?? chart.market.symbol, defaultProvider());
  const tf = String(timeframe ?? chart.market.timeframe);
  const zone = condition === 'enters_zone' || condition === 'price_zone';
  const proposal = {
    id: `watch_${Math.random().toString(36).slice(2, 10)}`, provider, ticker, symbol: `${provider}:${ticker}`, timeframe: tf,
    condition: zone ? 'enters_zone' : condition, label: String(label), note: String(note),
  };
  if (zone) {
    const [lo, hi] = Array.isArray(price) ? price : [price?.low, price?.high];
    if (!isNum(lo) || !isNum(hi) || lo > hi) throw new Error('proposeWatch: a zone condition needs price = [low, high] with low <= high');
    Object.assign(proposal, { zone_low: lo, zone_high: hi });
  } else {
    if (!isNum(price)) throw new Error('proposeWatch: price must be a number');
    proposal.price = price;
  }
  window.dispatchEvent(new CustomEvent(WATCH_EVENT, { detail: proposal }));
  return proposal;
}

/** Proposal -> body for POST /api/alerts (local engine; the panel strips provider/timeframe for the backend). */
export function proposalToAlert(p) {
  const note = [p.label, p.note].filter(Boolean).join(' — ');
  return {
    symbol: p.ticker, provider: p.provider, timeframe: p.timeframe, condition: p.condition, note,
    ...(p.condition === 'enters_zone' ? { zone_low: p.zone_low, zone_high: p.zone_high } : { price: p.price }),
  };
}
