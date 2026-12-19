/**
 * AI Chart Tools (V.2 step 1): the small, typed surface an LLM will call to read the chart and mark it up.
 * No LLM is wired in yet and nothing here talks to a server of ours — everything runs in the browser.
 *
 *   getCandles      read OHLCV for any symbol the app supports
 *   addZone         draw a zone/level/annotation (box, hline, trendline, callout, native fairvaluegap/orderblock/liquidity) in 'ai-quant'
 *   addPosition     draw a native Long/Short risk-reward plan (entry, stop, target, R:R) in 'ai-quant'
 *   listAiDrawings  read back only the AI's own drawings (for a self-check loop)
 *   clearAiDrawings remove AI drawings only — the user's own drawings are never touched
 *   proposeWatch    PROPOSE an alert (human-in-the-loop): shows a card, the user presses "Start watching"
 */
import { fetchCandles, parseSymbol, tfToMs } from './marketData.js';
import { getMode } from './sourceMode.js';

export const AI_GROUP_ID = 'ai-quant';
export const AI_GROUP_NAME = 'AI Quant';
export const WATCH_EVENT = 'nbc:propose-watch';
/** Built-in Vela drawing types the AI is allowed to create through addZone. */
export const AI_ZONE_TYPES = ['box', 'hline', 'trendline', 'callout', 'fairvaluegap', 'orderblock', 'liquidity'];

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

const ZONE_SPECS = {
  box: { anchors: 2, requireTime: true, requirePrice: true },
  hline: { anchors: 1, requireTime: false, requirePrice: true },
  trendline: { anchors: 2, requireTime: true, requirePrice: true },
  callout: { anchors: 2, requireTime: true, requirePrice: true },
  fairvaluegap: { anchors: 1, requireTime: true, requirePrice: false },
  orderblock: { anchors: 1, requireTime: true, requirePrice: false },
  liquidity: { anchors: 1, requireTime: true, requirePrice: true },
};
/** Apply the shared AI metadata: showOn (add() drops it in 0.11.4), front z-order, and the ai-quant group. */
function tagAiDrawing(chart, d, showOn) {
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
}

function buildZoneText(type, label, tone) {
  if (!label) return undefined;
  const base = { value: label, color: tone.textColor, size: 'small', bold: true };
  if (type === 'hline') return { ...base, hAlign: 'right', vAlign: 'top', place: 'end', side: 'above' };
  if (type === 'box') return { ...base, hAlign: 'center', vAlign: 'center' };
  if (type === 'callout') return { ...base, hAlign: 'center', vAlign: 'center' };
  if (type === 'trendline') return { ...base, hAlign: 'center', vAlign: 'bottom', place: 'middle', side: 'above' };
  // Native price-action tools paint d.text through paintLabel() at their zone/line handle.
  return { ...base, hAlign: 'left', vAlign: 'top' };
}

function buildZoneStyle(type, tone, style, opt) {
  const custom = style && typeof style === 'object' ? style : {};
  if (type === 'box') return { lineColor: tone.lineColor, lineWidth: 1, lineStyle: 'solid', fillColor: tone.fillColor, ...custom };
  if (type === 'hline') return { lineColor: tone.lineColor, lineWidth: 1, lineStyle: 'dashed', priceLabels: true, ...custom };
  if (type === 'callout') return { lineColor: tone.lineColor, lineWidth: 1, lineStyle: 'solid', fillColor: '#172033', ...custom };
  if (type === 'trendline') {
    const s = { lineColor: tone.lineColor, lineWidth: 2, lineStyle: 'solid', ...custom };
    if (typeof opt.extendLeft === 'boolean') s.extendLeft = opt.extendLeft;
    if (typeof opt.extendRight === 'boolean') s.extendRight = opt.extendRight;
    if (typeof opt.arrow === 'boolean') s.arrowRight = opt.arrow;
    return s;
  }
  if (type === 'liquidity') return { lineColor: tone.lineColor, lineWidth: 1, lineStyle: 'dashed', priceLabels: true, ...custom };
  return { lineColor: tone.lineColor, lineWidth: 1, lineStyle: 'solid', ...custom };
}

function buildNativeProps(type, opt, tone) {
  const props = {};
  if (type === 'fairvaluegap') {
    if (['tested', 'half', 'filled', 'always'].includes(opt.extend)) props.extend = opt.extend;
    for (const k of ['midline', 'border', 'fade', 'inverse']) if (typeof opt[k] === 'boolean') props[k] = opt[k];
    if (typeof opt.upColor === 'string') props.upColor = opt.upColor;
    if (typeof opt.downColor === 'string') props.downColor = opt.downColor;
    if (!props.upColor && tone === ZONE_TONES.fvgBull) props.upColor = tone.fillColor;
    if (!props.downColor && tone === ZONE_TONES.fvgBear) props.downColor = tone.fillColor;
  } else if (type === 'orderblock') {
    if (['body', 'wick'].includes(opt.range)) props.range = opt.range;
    if (['tested', 'half', 'broken', 'always'].includes(opt.extend)) props.extend = opt.extend;
    for (const k of ['midline', 'border', 'fade', 'breaker']) if (typeof opt[k] === 'boolean') props[k] = opt[k];
    if (typeof opt.upColor === 'string') props.upColor = opt.upColor;
    if (typeof opt.downColor === 'string') props.downColor = opt.downColor;
    if (!props.upColor && tone === ZONE_TONES.obBull) props.upColor = tone.fillColor;
    if (!props.downColor && tone === ZONE_TONES.obBear) props.downColor = tone.fillColor;
  } else if (type === 'liquidity') {
    if (['swept', 'broken', 'always'].includes(opt.extend)) props.extend = opt.extend;
    if (typeof opt.markSweep === 'boolean') props.markSweep = opt.markSweep;
  }
  return props;
}

/**
 * Draw a zone, level, annotation, or native price-action drawing matching Vela 0.11.4's controller:
 * - `box`/`trendline`/`callout` take 2 anchors { time, price }; `hline`/`liquidity` take 1 { time?, price };
 *   native `fairvaluegap`/`orderblock` take 1 candle anchor { time } (price is optional/unused by their geometry).
 * - Native `d.text` with required `value`, `size` ('small' = 12px), `hAlign`, `vAlign` (+ `color`, `bold`, `place`, `side`).
 * - `showOn` is applied via `chart.drawings.update()` because Vela 0.11.4's `DrawingController.add()` drops `init.showOn`.
 * - `bringToFront()` lifts the drawing above the candlestick layer (`startZ` defaults to `price - 0.5`, which buries
 *   box/hline text behind candles since `box` labels have no background halo stroke).
 * - Groups passed to `drawings.add()` are ignored by Vela, so the drawing is added to 'ai-quant' via `setGroups()`.
 */
export function addZone({ type = 'box', label, anchors, style, options, props, showOn, cell } = {}) {
  const chart = chartOf(cell);
  const typeKey = String(type || 'box');
  const spec = ZONE_SPECS[typeKey];
  if (!spec) throw new Error(`addZone: type must be one of ${AI_ZONE_TYPES.join(', ')}, got '${type}'`);
  if (!Array.isArray(anchors) || anchors.length < spec.anchors) {
    throw new Error(`addZone: '${typeKey}' needs ${spec.anchors} anchor(s)`);
  }
  const source = anchors.slice(0, spec.anchors);
  if (spec.requireTime && !source.every((a) => isNum(a?.time))) {
    throw new Error(`addZone: '${typeKey}' anchors need a numeric time (epoch ms from getCandles())`);
  }
  if (spec.requirePrice && !source.every((a) => isNum(a?.price))) {
    throw new Error(`addZone: '${typeKey}' anchors need a numeric price`);
  }

  const lastTime = chart.getVisibleRange()?.to ?? Date.now();
  const pts = source.map((a) => ({
    time: isNum(a?.time) ? a.time : lastTime,
    price: isNum(a?.price) ? a.price : 0,
  }));
  const cleanLabel = label != null ? String(label).replace(/\s+/g, ' ').trim() : '';
  if (typeKey === 'callout' && !cleanLabel) throw new Error("addZone: 'callout' needs a short text label");
  const opt = {
    ...(props && typeof props === 'object' ? props : {}),
    ...(options && typeof options === 'object' ? options : {}),
  };

  const tone = inferZoneTone(cleanLabel);
  const resolvedStyle = buildZoneStyle(typeKey, tone, style, opt);
  const text = buildZoneText(typeKey, cleanLabel, tone);
  const nativeProps = buildNativeProps(typeKey, opt, tone);
  const d = chart.drawings.add(typeKey, {
    paneId: 'price',
    anchors: pts,
    style: resolvedStyle,
    ...(text ? { text } : {}),
    ...(Object.keys(nativeProps).length ? { props: nativeProps } : {}),
  });
  if (!d) throw new Error(`addZone: the renderer could not create '${typeKey}'`);
  tagAiDrawing(chart, d, showOn);
  return chart.drawings.all().find((x) => x.id === d.id) ?? d;
}

/**
 * Draw a native Vela Long/Short Position tool (Entry, Stop Loss, Take Profit, automatic R:R,
 * % levels and live trade-progress tracking) in the ai-quant group.
 * `entryTime` is the entry candle's open time; `endTime` is the box's right edge (defaults to the
 * latest visible candle or 10 bars after entry).
 */
export function addPosition({
  entry, stop, target, entryTime, endTime, style, showOn, cell, riskPercent, accountBalance,
} = {}) {
  const chart = chartOf(cell);
  if (![entry, stop, target].every(isNum)) throw new Error('addPosition: entry, stop and target must be numeric prices');
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  if (risk < 1e-12 || reward < 1e-12) throw new Error('addPosition: stop and target must differ from entry');
  if ((target - entry) * (entry - stop) <= 0) {
    throw new Error('addPosition: stop and target must be on opposite sides of entry');
  }
  const long = target > entry;
  const rr = reward / risk;
  const lastTime = chart.getVisibleRange()?.to ?? Date.now();
  let barMs = 15 * 60_000;
  try { barMs = tfToMs(chart.market?.timeframe ?? '15') || barMs; } catch { /* fallback 15m */ }
  const tEntry = isNum(entryTime) ? entryTime : lastTime;
  let tEnd = isNum(endTime) ? endTime : Math.max(lastTime, tEntry);
  if (tEnd <= tEntry) tEnd = tEntry + Math.max(barMs * 10, 60_000);

  const anchors = [
    { time: tEntry, price: entry },
    { time: tEnd, price: stop },
    { time: tEnd, price: target },
  ];
  const nativeProps = {
    showText: true,
    showHeader: true,
    showPrices: true,
    showLossSize: true,
    showTargetLabel: true,
    showStopLabel: true,
    showProgress: true,
    profitColor: '#10b981',
    lossColor: '#ef4444',
    ...(isNum(riskPercent) ? { riskPercent } : {}),
    ...(isNum(accountBalance) ? { accountBalance } : {}),
  };
  const d = chart.drawings.add('position', {
    paneId: 'price',
    anchors,
    style: {
      lineColor: '#e2e8f0', lineWidth: 1, lineStyle: 'solid', priceLabels: true,
      ...(style && typeof style === 'object' ? style : {}),
    },
    text: { color: '#e2e8f0', size: 'small' },
    props: nativeProps,
  });
  if (!d) throw new Error("addPosition: the renderer could not create 'position'");
  tagAiDrawing(chart, d, showOn);
  const doc = chart.drawings.all().find((x) => x.id === d.id) ?? d;
  return {
    ...(doc || {}),
    rr: Number(rr.toFixed(2)),
    direction: long ? 'long' : 'short',
    levels: { entry, stop, target },
  };
}

/** The AI's drawings on a chart: `[{ id, type, label, anchors, prices, showOn, color, props }]`. */
export function listAiDrawings({ cell } = {}) {
  const chart = chartOf(cell);
  const ids = groupIds(chart);
  return chart.drawings.all().filter((d) => ids.has(d.id)).map((d) => {
    const ps = (d.anchors ?? []).map((a) => a.price).filter(isNum);
    const isPA = d.type === 'fairvaluegap' || d.type === 'orderblock';
    const item = {
      id: d.id, type: d.type, label: d.text?.value ?? '', anchors: d.anchors, showOn: d.showOn ?? null,
      color: d.style?.lineColor ?? null,
      prices: isPA ? null : (ps.length > 1 ? { low: Math.min(...ps), high: Math.max(...ps) } : { price: ps[0] }),
      props: d.props ?? null,
    };
    if (d.type === 'position' && ps.length >= 3) {
      const [entry, stop, target] = ps;
      const risk = Math.abs(entry - stop);
      item.levels = {
        entry, stop, target,
        direction: target > entry ? 'long' : 'short',
        rr: risk > 0 ? Number((Math.abs(target - entry) / risk).toFixed(2)) : 0,
      };
    }
    return item;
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
