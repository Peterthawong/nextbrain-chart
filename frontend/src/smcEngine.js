/**
 * The SMC engine of backend/smc_engine.py, for use in the browser without a server. Same definitions, same
 * numbers: test/smcEngine.test.js compares the two on test/fixtures/smc.json, which the Python engine writes
 * (backend/scripts/smc_fixture.py). Change the Python file first, write the fixture again, then follow here.
 */
const LOOKBACK = 2;
const DISPLACEMENT = 1.5;
const MAX_DRAWINGS = 12;
const percent = (x) => Math.round(x * 100) / 100;

export function findSwings(candles, lookback = LOOKBACK) {
  const swings = [];
  for (let i = lookback; i < candles.length - lookback; i += 1) {
    const c = candles[i];
    const around = [...candles.slice(i - lookback, i), ...candles.slice(i + 1, i + lookback + 1)];
    const add = (type, price) => swings.push({
      type, index: i, time: c.time, price,
      confirmed_index: i + lookback, confirmed_time: candles[i + lookback].time,
    });
    if (around.every((o) => c.low < o.low)) add('low', c.low);
    if (around.every((o) => c.high > o.high)) add('high', c.high);
  }
  return swings;
}

/** BOS / CHoCH, confirmed by a close. One break per candle, of the most recent swing; older broken ones are used up. */
export function findStructure(candles, swings) {
  const open = new Set(swings);
  const events = [];
  let trend = 'neutral';
  candles.forEach((c, i) => {
    const broken = (type, beyond) => swings.filter((s) => s.type === type && open.has(s) && s.confirmed_index <= i && beyond(s.price));
    const highs = broken('high', (p) => c.close > p);
    const hits = highs.length ? highs : broken('low', (p) => c.close < p);
    if (!hits.length) return;
    const direction = highs.length ? 'bullish' : 'bearish';
    const target = hits.at(-1);
    hits.forEach((s) => open.delete(s));
    const type = trend === direction ? 'BOS' : 'CHoCH';
    events.push({
      type, alias: type === 'CHoCH' ? 'MSS' : null, direction, index: i, time: c.time, price: target.price, close: c.close,
      swing_index: target.index, swing_time: target.time, swing_price: target.price,
    });
    trend = direction;
  });
  return { events, trend };
}

/** How far later candles came back into a zone. `stopWhenFull` is the rule for order blocks. */
function mitigation(candles, from, { direction, top, bottom }, stopWhenFull) {
  const out = { mitigated: false, mitigation_status: 'unmitigated', mitigation_percent: 0, mitigation_time: null, mitigation_index: null };
  const bull = direction === 'bullish';
  const size = top - bottom;
  let inverted = false;
  for (let j = from; j < candles.length; j += 1) {
    const c = candles[j];
    const full = bull ? c.low <= bottom : c.high >= top;
    const touched = bull ? c.low <= top : c.high >= bottom;
    if (full || (touched && !out.mitigated)) { out.mitigation_index = j; out.mitigation_time = c.time; }
    if (full) {
      out.mitigation_status = 'mitigated';
      out.mitigation_percent = 100;
    } else if (touched) {
      if (out.mitigation_status === 'unmitigated') out.mitigation_status = 'partial';
      if (size > 0) out.mitigation_percent = Math.max(out.mitigation_percent, ((bull ? top - c.low : c.high - bottom) / size) * 100);
    }
    out.mitigated ||= touched;
    if (full && stopWhenFull) break;
    if (bull ? c.close < bottom : c.close > top) inverted = true;
    if (out.mitigation_status === 'mitigated' && inverted) break;
  }
  out.mitigation_percent = percent(out.mitigation_percent);
  return { ...out, inverted };
}

export function findFvgs(candles) {
  const fvgs = [];
  for (let i = 2; i < candles.length; i += 1) {
    const [a, b, c] = [candles[i - 2], candles[i - 1], candles[i]];
    let zone;
    if (c.low > a.high) zone = { direction: 'bullish', top: c.low, bottom: a.high };
    else if (c.high < a.low) zone = { direction: 'bearish', top: a.low, bottom: c.high };
    else continue;
    fvgs.push({
      ...zone, time: b.time, candle_index: i - 1, formed_index: i, formed_time: c.time, prev_time: a.time,
      mid: (zone.top + zone.bottom) / 2, size: zone.top - zone.bottom, ...mitigation(candles, i + 1, zone, false),
    });
  }
  return fvgs;
}

export function findOrderBlocks(candles, events, fvgs, factor = DISPLACEMENT) {
  const moves = new Map(); // candle index -> directions it moved away in
  const add = (i, direction) => moves.set(i, (moves.get(i) ?? new Set()).add(direction));
  const body = (c) => Math.abs(c.close - c.open);
  for (let i = 1; i < candles.length; i += 1) {
    const before = candles.slice(Math.max(0, i - 14), i);
    const average = before.reduce((sum, c) => sum + body(c), 0) / before.length;
    const size = body(candles[i]);
    if (size > 0 && (average === 0 || size >= factor * average)) add(i, candles[i].close > candles[i].open ? 'bullish' : 'bearish');
  }
  fvgs.forEach((f) => add(f.formed_index, f.direction));
  events.forEach((e) => add(e.index, e.direction));

  const blocks = [];
  const seen = new Set();
  for (const j of [...moves.keys()].sort((x, y) => x - y)) {
    for (const direction of [...moves.get(j)].sort()) {
      let k = j - 1;
      const opposite = (c) => (direction === 'bullish' ? c.close < c.open : c.close > c.open);
      while (k >= 0 && k > j - 16 && !opposite(candles[k])) k -= 1;
      if (k < 0 || k <= j - 16 || seen.has(`${k} ${direction}`)) continue;
      seen.add(`${k} ${direction}`);
      const ob = candles[k];
      const zone = { direction, top: ob.high, bottom: ob.low };
      const { inverted, ...touched } = mitigation(candles, j + 1, zone, true);
      blocks.push({
        ...zone, time: ob.time, candle_index: k, displacement_index: j, displacement_time: candles[j].time,
        open: ob.open, high: ob.high, low: ob.low, close: ob.close, mid: (ob.high + ob.low) / 2, size: ob.high - ob.low, ...touched,
      });
    }
  }
  return blocks.sort((x, y) => x.candle_index - y.candle_index || (x.direction < y.direction ? -1 : 1));
}

/** A wick through a swing that closes back inside. The first close through the level breaks it: no sweep after that. */
export function findSweeps(candles, swings) {
  const sweeps = [];
  for (const s of swings) {
    const high = s.type === 'high';
    const i = candles.findIndex((c, at) => at > s.confirmed_index
      && (high ? c.high > s.price && c.close !== s.price : c.low < s.price && c.close !== s.price));
    if (i < 0) continue;
    const c = candles[i];
    if (high ? c.close > s.price : c.close < s.price) continue; // broken, not swept
    const price = high ? c.high : c.low;
    sweeps.push({
      side: high ? 'BSL' : 'SSL', direction: high ? 'bearish' : 'bullish', index: i, time: c.time, price, close: c.close,
      swing_index: s.index, swing_time: s.time, swing_price: s.price, wick_beyond: Math.abs(price - s.price),
    });
  }
  return sweeps.sort((x, y) => x.index - y.index || (x.side < y.side ? -1 : x.side > y.side ? 1 : 0));
}

/** One engine result as a drawing for aiTools.addZone(). `kind` is the key of the list it came from. */
export function toDrawing(kind, item, { mode = 'smc', timeframe = '15' } = {}) {
  const bull = item.direction === 'bullish';
  const showOn = [String(timeframe)];
  if (kind === 'structure') {
    const name = item.type === 'BOS' ? 'BOS' : mode === 'ict' ? 'MSS' : 'CHoCH';
    return {
      type: 'hline', label: `${name} ${bull ? 'Bull' : 'Bear'}`, anchors: [{ time: item.time, price: item.price }], showOn,
      meta: { kind: 'structure', event: item.type, direction: item.direction },
    };
  }
  const extend = item.mitigated ? 'tested' : 'always';
  if (kind === 'fvgs') {
    return {
      type: 'fairvaluegap', label: item.inverted ? `IFVG ${bull ? 'Bear' : 'Bull'}` : `FVG ${bull ? 'Bull' : 'Bear'}`,
      anchors: [{ time: item.time }], options: { extend, inverse: item.inverted }, showOn,
      meta: { kind: 'fvg', direction: item.direction, inverted: item.inverted, top: item.top, bottom: item.bottom },
    };
  }
  if (kind === 'order_blocks') {
    return {
      type: 'orderblock', label: `OB ${bull ? 'Bull' : 'Bear'}`, anchors: [{ time: item.time }], options: { extend, range: 'wick' }, showOn,
      meta: { kind: 'order_block', direction: item.direction, top: item.top, bottom: item.bottom },
    };
  }
  return {
    type: 'liquidity', label: `${item.side} Sweep`, anchors: [{ time: item.time, price: item.price }], options: { extend: 'swept' }, showOn,
    meta: { kind: 'liquidity_sweep', side: item.side, swing_price: item.swing_price },
  };
}

/** The whole analysis, in the shape `/api/smc/analyze` answers. `candles` ascend by time. */
export function analyzeCandles(candles, { mode = 'smc', timeframe = '15', lookback = LOOKBACK } = {}) {
  const swings = findSwings(candles, lookback);
  const { events, trend } = findStructure(candles, swings);
  const fvgs = findFvgs(candles);
  const blocks = findOrderBlocks(candles, events, fvgs);
  const sweeps = findSweeps(candles, swings);
  const count = (list, test) => list.filter(test).length;
  const drawn = [
    ...events.map((x) => [x.index, 'structure', x]), ...fvgs.map((x) => [x.formed_index, 'fvgs', x]),
    ...blocks.map((x) => [x.candle_index, 'order_blocks', x]), ...sweeps.map((x) => [x.index, 'liquidity_sweeps', x]),
  ].sort((x, y) => x[0] - y[0]).slice(-MAX_DRAWINGS);
  return {
    engine: 'nextbrain-smc', version: '1.0', candle_count: candles.length, lookback,
    last_candle_timestamp: candles.at(-1)?.time ?? null, last_close: candles.at(-1)?.close,
    bias: trend, swings, structure: events, fvgs, order_blocks: blocks, liquidity_sweeps: sweeps,
    summary: {
      swing_highs: count(swings, (s) => s.type === 'high'), swing_lows: count(swings, (s) => s.type === 'low'),
      bos: count(events, (e) => e.type === 'BOS'), choch: count(events, (e) => e.type === 'CHoCH'),
      fvg_bull: count(fvgs, (f) => f.direction === 'bullish'), fvg_bear: count(fvgs, (f) => f.direction === 'bearish'),
      order_blocks: blocks.length, liquidity_sweeps: sweeps.length,
    },
    drawings: drawn.map(([, kind, item]) => toDrawing(kind, item, { mode, timeframe })),
  };
}
