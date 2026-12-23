/**
 * AI Chart Tools (V.2 step 1): the small, typed surface an LLM will call to read the chart and mark it up.
 * No LLM is wired in yet and nothing here talks to a server of ours — everything runs in the browser.
 *
 *   getCandles      read OHLCV for any symbol the app supports
 *   addZone         draw a zone/level/annotation (box, hline, hray, trendline, callout, native fairvaluegap/orderblock/liquidity) in 'ai-quant'
 *   addPosition     draw a native Long/Short risk-reward plan (entry, stop, target, R:R) in 'ai-quant'
 *   addIndicator    open/reuse a Vela native indicator (EMA, RSI, ATR, volume, VPVR) on the active chart
 *   getIndicators   read real EMA/RSI/ATR/volume/VPVR values computed with Vela's native study formulas
 *   clearAiIndicators remove only native indicators opened by the AI
 *   listAiDrawings  read back only the AI's own drawings (for a self-check loop)
 *   clearAiDrawings remove AI drawings only — the user's own drawings are never touched
 *   proposeWatch    PROPOSE an alert (human-in-the-loop): shows a card, the user presses "Start watching"
 */
import { animateDrawing } from './drawAnimation.js';
import { fetchCandles, parseSymbol, tfToMs } from './marketData.js';
import { getMode } from './sourceMode.js';

export const AI_GROUP_ID = 'ai-quant';
export const AI_GROUP_NAME = 'AI Quant';
export const WATCH_EVENT = 'nbc:propose-watch';
/** Built-in Vela drawing types the AI is allowed to create through addZone. */
export const AI_ZONE_TYPES = ['box', 'hline', 'hray', 'trendline', 'callout', 'fairvaluegap', 'orderblock', 'liquidity'];

/** Native Vela studies exposed to the AI (canonical tool names). */
export const AI_INDICATOR_TYPES = ['ema', 'rsi', 'atr', 'volume', 'vpvr'];
export const AI_INDICATOR_DEFAULTS = { emaLength: 20, rsiLength: 14, atrLength: 14, vpvrRows: 24, vpvrValueAreaPct: 70 };

let ws = null;
/** Call once with the VelaWorkspace. */
export function initAiTools(workspace) { ws = workspace; }

function chartOf(cell) {
  if (!ws) throw new Error('aiTools: call initAiTools(ws) first');
  return (cell ? ws.cell(cell) : ws.active).chart;
}
const defaultProvider = () => (getMode() === 'mt5' ? 'mt5' : 'binance');
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

/** The active chart's cell id ('main' on a single chart), to keep working on that chart when the user clicks another. */
export function activeCell() {
  return ws?.active?.id ?? null;
}

/** Whether a cell is still on screen: a layout change closes cells. */
export function cellOpen(cell) {
  return cell == null || Boolean(ws?.cell?.(cell));
}

/** Whether a chart is replaying the past. */
export function isReplaying(cell) {
  return Boolean(ws && chartOf(cell).replay?.state.active);
}

/** The engine and the AI do not know about a replay yet: their zones would show the future on a chart of the past. */
export function refuseDuringReplay() {
  if (isReplaying()) throw new Error('ระหว่าง Replay ยังวิเคราะห์ไม่ได้ กดออกจาก Replay ก่อนครับ');
}

/**
 * OHLCV candles -> `[{ time, open, high, low, close, volume }]` (ascending). Defaults to the active chart.
 * While that chart replays the past, candles after the replay's bar are left out.
 */
export async function getCandles({ symbol, timeframe, startTime, endTime, limit = 100, cell } = {}) {
  const chart = chartOf(cell);
  const { provider, ticker } = parseSymbol(symbol ?? chart.market.symbol, defaultProvider());
  const tf = timeframe ?? chart.market.timeframe;
  if (!isReplaying(cell)) return fetchCandles({ provider, ticker, timeframe: tf, startTime, endTime, limit });
  const { cursorTime } = chart.replay.state;
  if (cursorTime == null) throw new Error('กราฟ Replay ยังโหลดไม่เสร็จ');
  // The replay stands at the close of its newest bar; a candle of any timeframe counts once it closed by then.
  const last = cursorTime + tfToMs(chart.market.timeframe) - tfToMs(tf);
  const candles = await fetchCandles({ provider, ticker, timeframe: tf, startTime, endTime: Math.min(endTime ?? last, last), limit });
  return candles.filter((c) => c.time <= last);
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
  killzone: { lineColor: '#ff9800', fillColor: 'rgba(255, 152, 0, 0.12)', textColor: '#ffd8a8' },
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
  if (/\bkz\b|kill.?zone/.test(s)) return ZONE_TONES.killzone;
  if (/\bor\b|\borb\b|opening.?range|กรอบเปิด|ช่วงเปิด/.test(s)) return ZONE_TONES.openingRange;
  if (/\beqh\b|equal.?high|ไฮเท่ากัน/.test(s)) return ZONE_TONES.eqh;
  if (/\beql\b|equal.?low|โลว์เท่ากัน/.test(s)) return ZONE_TONES.eql;
  if (/\bssl\b|sell.?side|sweep.*(low|ล่าง|โลว์)|liq.*(low|ล่าง|โลว์)|สวีป.*(low|ล่าง|โลว์)/.test(s)) return ZONE_TONES.ssl;
  if (/\bbsl\b|buy.?side|sweep.*(high|บน|ไฮ)|liq.*(high|บน|ไฮ)|สวีป.*(high|บน|ไฮ)/.test(s)) return ZONE_TONES.bsl;
  if (/\bi?fvg\b|fair.?value|imbalance|ช่องว่างราคา|อิมบาลานซ์/.test(s)) {
    return bull ? ZONE_TONES.fvgBull : bear ? ZONE_TONES.fvgBear : ZONE_TONES.fvg;
  }
  if (/\bob\b|order.?block|ออเดอร์บล็อก|โซนคำสั่ง/.test(s)) {
    return bull ? ZONE_TONES.obBull : bear ? ZONE_TONES.obBear : ZONE_TONES.ob;
  }
  if (/\bmss\b|market.?structure/.test(s)) return bull ? ZONE_TONES.support : bear ? ZONE_TONES.resistance : ZONE_TONES.neutral;
  if (/ต้าน|resist|supply|sell|short|\bres\b/.test(s)) return ZONE_TONES.resistance;
  if (/รับ|support|demand|buy|long|\bsup\b/.test(s)) return ZONE_TONES.support;
  if (/เบรก|break|trigger|pivot|เฝ้า|watch|target|\btp\b|จุดตัด/.test(s)) return ZONE_TONES.breakout;
  return ZONE_TONES.neutral;
}

const ZONE_SPECS = {
  box: { anchors: 2, requireTime: true, requirePrice: true },
  hline: { anchors: 1, requireTime: false, requirePrice: true },
  hray: { anchors: 1, requireTime: true, requirePrice: true }, // from the candle it starts at, to the right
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
  if (type === 'hline' || type === 'hray') return { ...base, hAlign: 'right', vAlign: 'top', place: 'end', side: 'above' };
  if (type === 'box') return { ...base, hAlign: 'center', vAlign: 'center' };
  if (type === 'callout') return { ...base, hAlign: 'center', vAlign: 'center' };
  if (type === 'trendline') return { ...base, hAlign: 'center', vAlign: 'bottom', place: 'middle', side: 'above' };
  // Native price-action tools paint d.text through paintLabel() at their zone/line handle.
  return { ...base, hAlign: 'left', vAlign: 'top' };
}

function buildZoneStyle(type, tone, style, opt) {
  const custom = style && typeof style === 'object' ? style : {};
  if (type === 'box') return { lineColor: tone.lineColor, lineWidth: 1, lineStyle: 'solid', fillColor: tone.fillColor, ...custom };
  if (type === 'hline' || type === 'hray') return { lineColor: tone.lineColor, lineWidth: 1, lineStyle: 'dashed', priceLabels: true, ...custom };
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
 * - `box`/`trendline`/`callout` take 2 anchors { time, price }; `hline`/`liquidity` take 1 { time?, price }; `hray` takes 1 { time, price };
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

/**
 * Hide the zones on one chart, on screen only: no edit, no undo step, nothing saved. Plan boxes stay.
 * Vela drops the stand-ins when the chart's drawings change, so call it again after each change.
 */
export function hideAiZones(cell) {
  hideZonesOn(chartOf(cell));
}
function hideZonesOn(chart) {
  const mine = groupIds(chart);
  const docs = chart.drawings.all().filter((d) => mine.has(d.id) && d.type !== 'position').map((d) => ({ ...d, visible: false }));
  if (docs.length) chart.drawings.setExternalDrag(docs);
}
export function showAiZones(cell) {
  chartOf(cell).drawings.setExternalDrag(null);
}

/**
 * Show an AI drawing being drawn, as Vela Quant does (see drawAnimation.js). Only where the browser paints frames:
 * elsewhere, and on a chart without the seams, the drawing simply shows. Resolves to the point the crosshair ended at,
 * for the next drawing to start from.
 */
export async function animateAiDrawing(id, { from, stop, cell } = {}) {
  if (typeof requestAnimationFrame !== 'function' || globalThis.document?.hidden) return null; // nobody would see it
  const chart = chartOf(cell); // this chart throughout, even if another one becomes active meanwhile
  const doc = chart.drawings.all().find((d) => d.id === id);
  try {
    await animateDrawing({ chart, id, from, stop, replaying: () => Boolean(chart.replay?.state.active), rehide: () => hideZonesOn(chart) });
  } catch (err) {
    console.warn('animateAiDrawing:', err); // only the show failed: the drawing itself is on the chart
  }
  const last = doc?.anchors?.at(TWO_POINT_TYPES.has(doc.type) ? 1 : 0);
  return last && Number.isFinite(last.time) ? { time: last.time, price: last.price > 0 ? last.price : null } : null;
}
const TWO_POINT_TYPES = new Set(['box', 'trendline', 'callout']);

/** Remove the given AI drawing ids (or every AI drawing when omitted). Ids outside the AI group are ignored. */
export function clearAiDrawings(ids, { cell } = {}) {
  const chart = chartOf(cell);
  const mine = groupIds(chart);
  const target = (ids == null ? [...mine] : [].concat(ids)).filter((id) => mine.has(id));
  if (target.length) chart.drawings.removeMany(target);
  return { removed: target, skipped: ids == null ? [] : [].concat(ids).filter((id) => !mine.has(id)) };
}

// ── Native indicators (EMA / RSI / ATR / volume / VPVR) ──────────────────────────────────────
const INDICATOR_SPECS = {
  ema: { nativeType: 'moving-average', defaultLength: AI_INDICATOR_DEFAULTS.emaLength },
  rsi: { nativeType: 'rsi', defaultLength: AI_INDICATOR_DEFAULTS.rsiLength },
  atr: { nativeType: 'average-true-range', defaultLength: AI_INDICATOR_DEFAULTS.atrLength },
  volume: { nativeType: 'volume', defaultLength: null },
  vpvr: { nativeType: 'vpvr', defaultLength: null },
};
const INDICATOR_ALIASES = {
  ema: 'ema', 'moving-average': 'ema', ma: 'ema',
  rsi: 'rsi',
  atr: 'atr', 'average-true-range': 'atr',
  volume: 'volume', vol: 'volume',
  vpvr: 'vpvr', 'visible-range-volume-profile': 'vpvr',
};
/** Native indicator ids created by the AI, per chart (never includes handles the user added manually). */
const aiIndicatorIds = new WeakMap();

const tidyNum = (n) => (Number.isFinite(n) ? Number(n.toPrecision(10)) : null);
const inputValuesOf = (h) => {
  try { return typeof h?.inputValues === 'function' ? h.inputValues() : {}; } catch { return {}; }
};
function chartNativeHandles(chart) {
  try { return (chart.indicators?.() ?? []).filter((h) => h && h.nativeType); } catch { return []; }
}
function handleInfo(h) {
  return {
    id: h.id,
    title: h.title,
    nativeType: h.nativeType ?? null,
    visible: h.visible !== false,
    inputs: inputValuesOf(h),
  };
}
function normalizeIndicatorRequest(item) {
  let rawType = '';
  let length;
  let rows;
  if (typeof item === 'string') {
    const s = item.trim().toLowerCase();
    if (INDICATOR_ALIASES[s]) rawType = INDICATOR_ALIASES[s];
    else {
      const m = /^([a-z]+)[\s:_-]*(\d+)?$/.exec(s);
      if (m) {
        rawType = INDICATOR_ALIASES[m[1]] ?? m[1];
        if (m[2]) length = Number(m[2]);
      } else rawType = s;
    }
  } else if (item && typeof item === 'object') {
    const key = String(item.type ?? item.name ?? item.indicator ?? '').trim().toLowerCase();
    rawType = INDICATOR_ALIASES[key] ?? key;
    const len = Number(item.length ?? item.period);
    if (Number.isFinite(len) && len > 0) length = len;
    const r = Number(item.rows);
    if (Number.isFinite(r) && r > 0) rows = r;
  }
  const spec = INDICATOR_SPECS[rawType];
  if (!spec) throw new Error(`indicators: unsupported '${String(item?.type ?? item ?? '')}'. Use ${AI_INDICATOR_TYPES.join(', ')}`);
  if (spec.defaultLength) {
    length = Number.isFinite(length) ? Math.round(length) : spec.defaultLength;
    if (length < 2 || length > 1000) throw new Error(`indicators: length for ${rawType} must be between 2 and 1000`);
  } else {
    length = undefined;
  }
  if (rawType === 'vpvr') {
    rows = Number.isFinite(rows) ? Math.round(rows) : AI_INDICATOR_DEFAULTS.vpvrRows;
    rows = Math.max(4, Math.min(200, rows));
  } else {
    rows = undefined;
  }
  return { type: rawType, length, rows };
}
function normalizeIndicatorRequests(list) {
  let src = list;
  if (src == null || (Array.isArray(src) && src.length === 0)) {
    src = [
      { type: 'ema', length: AI_INDICATOR_DEFAULTS.emaLength },
      { type: 'rsi', length: AI_INDICATOR_DEFAULTS.rsiLength },
      { type: 'atr', length: AI_INDICATOR_DEFAULTS.atrLength },
      { type: 'volume' },
    ];
  }
  if (!Array.isArray(src)) src = [src];
  const out = [];
  const seen = new Set();
  for (const item of src) {
    const req = normalizeIndicatorRequest(item);
    const key = `${req.type}:${req.length ?? ''}:${req.rows ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(req);
  }
  return out;
}

// Same smoothing/recursion/study formulas as Vela 0.11.4's built-in native studies.
function recursiveSmooth(values, len, alpha) {
  const out = new Array(values.length).fill(Number.NaN);
  let run = 0;
  let prev = Number.NaN;
  for (let i = 0; i < values.length; i += 1) {
    const x = values[i];
    if (!Number.isFinite(x)) { run = 0; prev = Number.NaN; continue; }
    run += 1;
    if (Number.isFinite(prev)) {
      prev = alpha * x + (1 - alpha) * prev;
      out[i] = prev;
    } else if (run >= len) {
      let s = 0;
      for (let k = i - len + 1; k <= i; k += 1) s += values[k];
      prev = s / len;
      out[i] = prev;
    }
  }
  return out;
}
const emaValues = (values, len) => recursiveSmooth(values, len, 2 / (len + 1));
const rmaValues = (values, len) => recursiveSmooth(values, len, 1 / len);
function rsiValues(values, len) {
  const up = values.map((v, i) => (i === 0 || !Number.isFinite(v) || !Number.isFinite(values[i - 1]) ? Number.NaN : Math.max(v - values[i - 1], 0)));
  const dn = values.map((v, i) => (i === 0 || !Number.isFinite(v) || !Number.isFinite(values[i - 1]) ? Number.NaN : Math.max(values[i - 1] - v, 0)));
  const u = rmaValues(up, len);
  const d = rmaValues(dn, len);
  return u.map((a, i) => {
    const b = d[i];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
    return b === 0 ? 100 : 100 - 100 / (1 + a / b);
  });
}
function trueRangeValues(candles) {
  return candles.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = candles[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
}
const atrValues = (candles, len) => rmaValues(trueRangeValues(candles), len);
function buildVpvrProfile(bars, rowCount, valueAreaFrac) {
  const clampIdx = (k, n) => (k < 0 ? 0 : k >= n ? n - 1 : k);
  let min = Infinity;
  let max = -Infinity;
  for (const b of bars) {
    if (!(isNum(b.volume) && b.volume > 0)) continue;
    if (b.low < min) min = b.low;
    if (b.high > max) max = b.high;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  const n = max > min ? Math.max(1, Math.round(rowCount)) : 1;
  const rowH = max > min ? (max - min) / n : 1;
  const rows = Array.from({ length: n }, (_, k) => ({ price: min + k * rowH, up: 0, down: 0 }));
  for (const b of bars) {
    if (!(isNum(b.volume) && b.volume > 0)) continue;
    const side = b.close >= b.open ? 'up' : 'down';
    const span = b.high - b.low;
    if (span <= 0) {
      rows[clampIdx(Math.floor((b.low - min) / rowH), n)][side] += b.volume;
      continue;
    }
    const kFirst = clampIdx(Math.floor((b.low - min) / rowH), n);
    const kLast = clampIdx(Math.floor((b.high - min) / rowH - 1e-9), n);
    for (let k = kFirst; k <= kLast; k += 1) {
      const rowBot = min + k * rowH;
      const overlap = Math.min(b.high, rowBot + rowH) - Math.max(b.low, rowBot);
      if (overlap > 0) rows[k][side] += b.volume * overlap / span;
    }
  }
  let total = 0;
  let maxTotal = 0;
  let poc = 0;
  for (let k = 0; k < n; k += 1) {
    const t = rows[k].up + rows[k].down;
    total += t;
    if (t > maxTotal) { maxTotal = t; poc = k; }
  }
  if (maxTotal <= 0) return null;
  const target = total * Math.min(1, Math.max(0, valueAreaFrac));
  let vaFrom = poc;
  let vaTo = poc;
  let acc = maxTotal;
  while (acc < target && (vaFrom > 0 || vaTo < n - 1)) {
    const below = vaFrom > 0 ? rows[vaFrom - 1].up + rows[vaFrom - 1].down : -1;
    const above = vaTo < n - 1 ? rows[vaTo + 1].up + rows[vaTo + 1].down : -1;
    if (above > below) { vaTo += 1; acc += above; } else { vaFrom -= 1; acc += below; }
  }
  return { rows, rowH, min, max, maxTotal, poc, vaFrom, vaTo };
}

/**
 * Open (or reuse) a built-in Vela native indicator on the active chart.
 * - EMA -> native `moving-average` with `{ maType: 'EMA', length }`
 * - RSI -> native `rsi` with `{ length }`
 * - ATR -> native `average-true-range` with `{ length, smoothing: 'RMA' }`
 * - volume / vpvr -> single-instance native layers
 * Returns `{ ok, reused, managedByAI, indicator }`.
 */
export function addIndicator({ type, name, length, rows, cell } = {}) {
  const chart = chartOf(cell);
  const req = normalizeIndicatorRequest({ type: type ?? name ?? 'ema', length, rows });
  const spec = INDICATOR_SPECS[req.type];
  if (typeof chart.addNativeIndicator !== 'function') throw new Error('addIndicator: this chart does not support native indicators');
  const nativeHandles = chartNativeHandles(chart);
  const existing = nativeHandles.find((h) => {
    if (h.nativeType !== spec.nativeType) return false;
    const inp = inputValuesOf(h);
    if (req.type === 'ema') return String(inp.maType ?? '').toUpperCase() === 'EMA' && Number(inp.length) === req.length;
    if (req.type === 'rsi' || req.type === 'atr') return Number(inp.length) === req.length;
    if (req.type === 'vpvr') return Number(inp.rows ?? AI_INDICATOR_DEFAULTS.vpvrRows) === req.rows;
    return true;
  });
  if (existing) {
    const managed = aiIndicatorIds.get(chart);
    return {
      ok: true, reused: true, managedByAI: Boolean(managed?.has(existing.id)),
      indicator: handleInfo(existing),
    };
  }
  let inputs = {};
  if (req.type === 'ema') inputs = { maType: 'EMA', length: req.length };
  else if (req.type === 'rsi') inputs = { length: req.length };
  else if (req.type === 'atr') inputs = { length: req.length, smoothing: 'RMA' };
  else if (req.type === 'vpvr') inputs = { rows: req.rows };
  const h = chart.addNativeIndicator(spec.nativeType, { inputs });
  if (!h) throw new Error(`addIndicator: could not create native '${spec.nativeType}'`);
  let managed = aiIndicatorIds.get(chart);
  if (!managed) { managed = new Set(); aiIndicatorIds.set(chart, managed); }
  managed.add(h.id);
  return { ok: true, reused: false, managedByAI: true, indicator: handleInfo(h) };
}

/**
 * Read real indicator values for the active (or requested) market.
 * EMA/RSI/ATR/volume/VPVR are computed from real fetched OHLCV using the exact formulas of
 * Vela 0.11.4's built-in native studies (EMA/RSI/ATR RMA; VPVR uses Vela's profile bucketing).
 */
export async function getIndicators({ symbol, timeframe, limit = 150, indicators, cell } = {}) {
  const chart = chartOf(cell);
  const requests = normalizeIndicatorRequests(indicators);
  const lim = Math.max(50, Math.min(500, Math.round(Number(limit) || 150)));
  const tf = String(timeframe ?? chart.market?.timeframe ?? '15');
  const candles = await getCandles({
    symbol,
    timeframe: timeframe != null ? String(timeframe) : undefined,
    limit: lim,
    cell,
  });
  if (!candles.length) throw new Error('getIndicators: no candles returned');
  const closes = candles.map((c) => c.close);
  const last = candles.at(-1);
  const results = [];
  const warnings = [];
  for (const req of requests) {
    if (req.type === 'ema') {
      const vals = emaValues(closes, req.length);
      const value = vals.at(-1);
      const prev = vals.at(-2);
      if (!isNum(value)) {
        results.push({ type: 'ema', nativeType: 'moving-average', length: req.length, value: null, insufficientData: true });
        warnings.push(`ema${req.length}: not enough candles (${candles.length})`);
        continue;
      }
      results.push({
        type: 'ema', nativeType: 'moving-average', length: req.length,
        value: tidyNum(value), prev: tidyNum(prev),
        slope: isNum(prev) ? (value > prev ? 'up' : value < prev ? 'down' : 'flat') : null,
        priceAbove: last.close > value,
        distancePct: tidyNum((last.close - value) / value * 100),
      });
    } else if (req.type === 'rsi') {
      const vals = rsiValues(closes, req.length);
      const value = vals.at(-1);
      const prev = vals.at(-2);
      if (!isNum(value)) {
        results.push({ type: 'rsi', nativeType: 'rsi', length: req.length, value: null, insufficientData: true });
        warnings.push(`rsi${req.length}: not enough candles (${candles.length})`);
        continue;
      }
      results.push({
        type: 'rsi', nativeType: 'rsi', length: req.length,
        value: tidyNum(value), prev: tidyNum(prev),
        zone: value >= 70 ? 'overbought' : value <= 30 ? 'oversold' : 'neutral',
        overbought: 70, oversold: 30,
      });
    } else if (req.type === 'atr') {
      const vals = atrValues(candles, req.length);
      const value = vals.at(-1);
      const prev = vals.at(-2);
      if (!isNum(value)) {
        results.push({ type: 'atr', nativeType: 'average-true-range', length: req.length, value: null, insufficientData: true });
        warnings.push(`atr${req.length}: not enough candles (${candles.length})`);
        continue;
      }
      results.push({
        type: 'atr', nativeType: 'average-true-range', length: req.length, smoothing: 'RMA',
        value: tidyNum(value), prev: tidyNum(prev),
        percent: last.close ? tidyNum(value / last.close * 100) : null,
        stopDistance: {
          atr1x: tidyNum(value),
          atr1_5x: tidyNum(value * 1.5),
          atr2x: tidyNum(value * 2),
        },
      });
    } else if (req.type === 'volume') {
      const vol = last.volume;
      const recent = candles.slice(-20).map((c) => c.volume).filter(isNum);
      const avg20 = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : null;
      if (!isNum(vol)) {
        results.push({ type: 'volume', nativeType: 'volume', value: null, insufficientData: true });
        warnings.push('volume: no volume data on this symbol');
        continue;
      }
      results.push({
        type: 'volume', nativeType: 'volume',
        value: tidyNum(vol), avg20: tidyNum(avg20),
        relative: isNum(avg20) && avg20 > 0 ? tidyNum(vol / avg20) : null,
        lastBarUp: last.close >= last.open,
      });
    } else if (req.type === 'vpvr') {
      const rows = req.rows ?? AI_INDICATOR_DEFAULTS.vpvrRows;
      const frac = AI_INDICATOR_DEFAULTS.vpvrValueAreaPct / 100;
      const p = buildVpvrProfile(candles, rows, frac);
      if (!p) {
        results.push({ type: 'vpvr', nativeType: 'vpvr', rows, valueAreaPct: AI_INDICATOR_DEFAULTS.vpvrValueAreaPct, poc: null, insufficientData: true });
        warnings.push('vpvr: no volume data to build profile');
        continue;
      }
      results.push({
        type: 'vpvr', nativeType: 'vpvr', rows: p.rows.length,
        valueAreaPct: AI_INDICATOR_DEFAULTS.vpvrValueAreaPct, windowBars: candles.length,
        poc: tidyNum(p.min + (p.poc + 0.5) * p.rowH),
        vah: tidyNum(p.min + (p.vaTo + 1) * p.rowH),
        val: tidyNum(p.min + p.vaFrom * p.rowH),
        range: { low: tidyNum(p.min), high: tidyNum(p.max) },
      });
    }
  }
  return {
    ok: true,
    symbol: symbol ?? chart.market?.symbol ?? 'active',
    timeframe: tf,
    barCount: candles.length,
    firstTime: candles[0].time,
    lastTime: last.time,
    lastClose: last.close,
    results,
    presentNativeIndicators: chartNativeHandles(chart).map(handleInfo),
    warnings,
    method: 'Vela 0.11.4 native study formulas computed from real OHLCV candles fetched via getCandles()',
  };
}

/** Native indicators currently on the chart that were opened by the AI. */
export function listAiIndicators({ cell } = {}) {
  const chart = chartOf(cell);
  const managed = aiIndicatorIds.get(chart);
  if (!managed || !managed.size) return [];
  const handles = chartNativeHandles(chart);
  const alive = new Set(handles.map((h) => h.id));
  for (const id of [...managed]) if (!alive.has(id)) managed.delete(id);
  return handles.filter((h) => managed.has(h.id)).map(handleInfo);
}

/** Remove only native indicators opened by the AI (never the user's own indicators). */
export function clearAiIndicators(ids, { cell } = {}) {
  const chart = chartOf(cell);
  const managed = aiIndicatorIds.get(chart);
  const requested = ids == null ? null : [].concat(ids).map(String);
  if (!managed || !managed.size) return { removed: [], skipped: requested ?? [] };
  const handles = new Map(chartNativeHandles(chart).map((h) => [h.id, h]));
  for (const id of [...managed]) if (!handles.has(id)) managed.delete(id);
  const target = (requested ?? [...managed]).filter((id) => managed.has(id));
  const removed = [];
  for (const id of target) {
    try { handles.get(id)?.remove?.(); } catch { /* already gone */ }
    managed.delete(id);
    removed.push(id);
  }
  return { removed, skipped: requested ? requested.filter((id) => !removed.includes(id)) : [] };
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
