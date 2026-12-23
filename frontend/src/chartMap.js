/**
 * The map of a chart: the few things worth seeing around price now, picked by code so that every AI model, however
 * small, draws the same map. Per side of price: the nearest zones not yet used up (OB or FVG), the nearest breaker, the
 * liquidity still resting beyond the major swings, and the latest sweep.
 * Everything comes from closed candles; the candle still forming only takes away what it already reached.
 */
import { bigPicture, typicalRange } from './bigPicture.js';
import { analyzeCandles, findSwings, toDrawing } from './smcEngine.js';

export const PER_SIDE = { zones: 2, breakers: 1, inverted: 1, liquidity: 3 };
export const MAP_CANDLES = 1000; // resting liquidity can be much older than the zones around price
const PIVOT = 3; // candles each side of a swing that holds liquidity: known sooner than a major swing (5)
const POOL = 0.25; // of a typical candle: swings this close are one pool of stops, one line
const MIN_GAP = 0.25; // of a typical candle: a hairline gap is no zone
const NEAR = 10; // typical candles from price: within reach, so worth showing before a fresher zone far away
export const SWEEP_AGE = 100; // candles: an older sweep says nothing about now

const SIDES = {
  above: { direction: 'bearish', swing: 'high', liquidity: 'BSL', equal: 'EQH' },
  below: { direction: 'bullish', swing: 'low', liquidity: 'SSL', equal: 'EQL' },
};
const BREAKER_FILL = 'rgba(251, 191, 36, 0.12)'; // amber, as its border: neither a fresh block nor a gap
const overlap = (a, b) => a.bottom <= b.top && a.top >= b.bottom;

const round = (x) => Math.round(x);
/**
 * Whether the move away from an order block broke structure: a BOS/CHoCH its way before the leg ended at its first
 * swing. The engine also lists blocks before a strong candle or a gap alone; those are candidates, not order blocks.
 */
function brokeStructure(result, z) {
  const end = result.swings.find((s) => s.index >= z.displacement_index && s.type === (z.direction === 'bullish' ? 'high' : 'low'))?.index ?? Infinity;
  return result.structure.some((v) => v.direction === z.direction && v.index >= z.displacement_index && v.index <= end);
}

/** How much of a zone price has eaten, in percent, the candle still forming included. 100 = nothing left. */
function eaten(z, side, { high, low }) {
  const now = side === 'above' ? high - z.bottom : z.top - low;
  return Math.min(100, Math.max(z.mitigation_percent, (now / z.size) * 100, 0));
}

/**
 * Zones price has not eaten up: the best order block and the best gap, so that neither crowds the other out; when one
 * kind is missing, the next best of the other. Best is a block that broke structure before a candidate, then within
 * reach of price before far away, then untested before tested, then nearest. A gap is used up once filled, a block only when a candle closes through it. Of blocks (or
 * gaps) on top of each other one is kept: one supply area, one box.
 */
function openZones(result, closed, side, now) {
  const above = side === 'above';
  const reach = NEAR * typicalRange(closed);
  const distance = (z) => Math.max(0, above ? z.bottom - now.price : now.price - z.top);
  const all = [...result.order_blocks.map((z) => ({ kind: 'order_blocks', z })), ...result.fvgs.map((z) => ({ kind: 'fvgs', z }))]
    .filter(({ z }) => z.direction === SIDES[side].direction && z.size > 0 && (above ? z.top > now.price : z.bottom < now.price))
    .map((o) => {
      const touched = o.z.mitigated || (above ? now.high >= o.z.bottom : now.low <= o.z.top);
      const candidate = o.kind === 'order_blocks' && !brokeStructure(result, o.z);
      return { ...o, candidate, percent: touched ? Math.max(1, round(eaten(o.z, side, now))) : 0, distance: distance(o.z) };
    })
    .filter(({ kind, z, percent }) => (kind === 'fvgs' ? percent < 100
      : !closed.slice(z.displacement_index + 1).some((c) => (above ? c.close > z.top : c.close < z.bottom))))
    .sort((a, b) => a.candidate - b.candidate || (a.distance > reach) - (b.distance > reach) || (a.percent > 0) - (b.percent > 0) || a.distance - b.distance);
  const firsts = ['order_blocks', 'fvgs'].map((kind) => all.find((o) => o.kind === kind)).filter(Boolean);
  const kept = [];
  for (const one of [...firsts, ...all]) {
    if (kept.length === PER_SIDE.zones) break;
    if (!kept.some((k) => k.kind === one.kind && overlap(k.z, one.z))) kept.push(one);
  }
  return kept.sort((a, b) => a.distance - b.distance).map(({ kind, z, percent, candidate, distance: d }) => ({
    what: `${z.direction === 'bullish' ? 'Bullish' : 'Bearish'} ${kind === 'fvgs' ? 'FVG' : 'OB'}`, side, kind, zone: z, percent, candidate, distance: d,
  }));
}

/**
 * Order blocks (not candidates) that failed: a candle CLOSED through one (a wick is only a test), so it works the other way round. A
 * broken bullish block above price is resistance (bearish breaker). It dies when a candle closes back through it.
 * Confirmed needs two more things: the move that broke it also broke structure (BOS/CHoCH), and price came back to the
 * block after leaving it and was turned away by a close. Until then it is a candidate. Confirmed first, then nearest.
 * A gap fails the same way (iFVG): filling it is not enough, a candle must close beyond it. It needs no structure break.
 */
function flipped(kind, result, closed, side, now) {
  const gaps = kind === 'fvgs';
  const name = gaps ? 'iFVG' : 'Breaker';
  const above = side === 'above';
  const { direction } = SIDES[side];
  const touches = (c, z) => (above ? c.high >= z.bottom : c.low <= z.top);
  const clear = (close, z) => (above ? close < z.bottom : close > z.top); // on the far side of the break
  const found = [];
  for (const z of result[kind]) {
    const formed = gaps ? z.formed_index : z.displacement_index;
    if (z.direction === direction || z.size <= 0 || !clear(now.price, z) || (!gaps && !brokeStructure(result, z))) continue;
    const broken = closed.findIndex((c, i) => i > formed && clear(c.close, z));
    if (broken < 0 || (gaps && broken < closed.length - SWEEP_AGE)) continue; // gaps are many: old ones say little
    if (closed.slice(broken + 1).some((c) => (above ? c.close > z.top : c.close < z.bottom))) continue;
    const from = (start, test) => { const i = closed.slice(start).findIndex(test); return i < 0 ? -1 : start + i; };
    const left = from(broken + 1, (c) => !touches(c, z));
    const retest = left < 0 ? -1 : from(left + 1, (c) => touches(c, z));
    const rejected = retest >= 0 && from(retest, (c) => clear(c.close, z)) >= 0;
    // The leg that broke it starts at the furthest point price reached from the block before the break.
    let leg = formed;
    for (let i = leg; i <= broken; i += 1) if (above ? closed[i].high >= closed[leg].high : closed[i].low <= closed[leg].low) leg = i;
    const structure = gaps || result.structure.some((v) => v.direction === direction && v.index >= leg && v.index <= (retest < 0 ? closed.length : retest));
    found.push({
      what: `${above ? 'Bearish' : 'Bullish'} ${name}`, side, zone: z, distance: above ? z.bottom - now.price : now.price - z.top,
      breaker: { broken_time: closed[broken].time, structure, retested: rejected, confirmed: structure && rejected },
    });
  }
  return found.sort((a, b) => b.breaker.confirmed - a.breaker.confirmed || a.distance - b.distance).slice(0, gaps ? PER_SIDE.inverted : PER_SIDE.breakers);
}

/** The untouched swings, nearest first. Swings at the same height hold one pool of stops: EQH / EQL. */
function restingLiquidity(closed, side, { price, high, low }) {
  const { swing, liquidity, equal } = SIDES[side];
  const above = side === 'above';
  const near = POOL * typicalRange(closed);
  const big = bigPicture(closed, PIVOT);
  const steps = (above ? big.highs_above : big.lows_below).filter((s) => (above ? s.price > high : s.price < low));
  const swings = findSwings(closed, PIVOT).filter((s) => s.type === swing);
  const levels = [];
  for (const s of steps) {
    const last = levels.at(-1);
    if (last && Math.abs(s.price - last.price) <= near) { Object.assign(last, { price: s.price, time: s.time, equal: true }); continue; }
    // A twin just inside this one was reached by it, so it is not a step itself, but its stops rest here too.
    const twin = swings.some((o) => o.time < s.time && Math.abs(o.price - s.price) <= near
      && closed.slice(o.index + 1).every((c) => (above ? c.high <= s.price + near : c.low >= s.price - near)));
    levels.push({ price: s.price, time: s.time, equal: twin });
  }
  return levels.slice(0, PER_SIDE.liquidity).map((l) => ({
    what: l.equal ? equal : liquidity, side, price: l.price, time: l.time, distance: Math.abs(l.price - price),
  }));
}

/**
 * @param {Array<{time:number,open:number,high:number,low:number,close:number}>} candles oldest first; the last may be forming
 * @param {number} closedCount how many of them are closed
 * @returns {{price:number, big:object, latest_break:string, items:object[]}} items hold a drawing for addZone() each
 */
export function chartMap(candles, closedCount, timeframe) {
  const closed = candles.slice(0, closedCount);
  const forming = candles.slice(closedCount);
  const price = candles.at(-1).close;
  const now = { price, high: Math.max(price, ...forming.map((c) => c.high)), low: Math.min(price, ...forming.map((c) => c.low)) };
  const result = analyzeCandles(closed, { timeframe });
  const least = MIN_GAP * typicalRange(closed);
  result.fvgs = result.fvgs.filter((z) => z.size >= least);
  const big = bigPicture(closed);
  const showOn = [String(timeframe)];
  // Vela's own liquidity line starts at the swing, runs right until price takes it, and marks the sweep with a cross.
  const line = (label, time, at) => ({ type: 'liquidity', label, anchors: [{ time, price: at }], options: { extend: 'swept', markSweep: true }, showOn });

  // Boxes run on to now, unlike in a plain analysis, where a tested zone stops at its first test.
  const zoneDrawing = ({ kind, zone, percent, candidate }) => {
    const d = toDrawing(kind, zone, { timeframe });
    const notes = [candidate && 'ไม่มี BOS', percent > 0 && `แตะ ${percent}%`].filter(Boolean).join(', ');
    return { ...d, label: notes ? `${d.label} (${notes})` : d.label, style: { lineStyle: candidate ? 'dashed' : 'solid' }, options: { ...d.options, extend: 'always' } };
  };
  const breakerDrawing = ({ side, zone, breaker }) => ({
    type: 'orderblock', label: `Breaker ${side === 'above' ? 'Bear' : 'Bull'}${breaker.confirmed ? '' : ' (รอยืนยัน)'}`, anchors: [{ time: zone.time }], showOn,
    style: { lineStyle: breaker.confirmed ? 'solid' : 'dashed' },
    options: { extend: 'always', range: 'wick', upColor: BREAKER_FILL, downColor: BREAKER_FILL },
  });
  const invertedDrawing = ({ side, zone, breaker }) => {
    const fill = side === 'above' ? 'rgba(232, 121, 249, 0.12)' : 'rgba(45, 212, 191, 0.14)'; // the side it works for now
    return {
      type: 'fairvaluegap', label: `iFVG ${side === 'above' ? 'Bear' : 'Bull'}${breaker.confirmed ? '' : ' (รอยืนยัน)'}`, anchors: [{ time: zone.time }], showOn,
      options: { extend: 'always', border: true, upColor: fill, downColor: fill },
    };
  };

  const items = [];
  for (const side of ['above', 'below']) {
    openZones(result, closed, side, now).forEach((z, i) => items.push({ id: `map:${side}${i + 1}`, ...z, drawing: zoneDrawing(z) }));
    flipped('order_blocks', result, closed, side, now).forEach((b, i) => items.push({ id: `map:breaker-${side}${i + 1}`, ...b, drawing: breakerDrawing(b) }));
    flipped('fvgs', result, closed, side, now).forEach((b, i) => items.push({ id: `map:ifvg-${side}${i + 1}`, ...b, drawing: invertedDrawing(b) }));
    const { liquidity } = SIDES[side];
    restingLiquidity(closed, side, now).forEach((l, i) => items.push({
      id: `map:${liquidity.toLowerCase()}${i + 1}`, ...l, drawing: line(l.what, l.time, l.price),
    }));
    const sweep = result.liquidity_sweeps.filter((s) => s.side === liquidity && s.index >= closed.length - SWEEP_AGE).at(-1);
    if (sweep) {
      const what = `${liquidity} Sweep`;
      items.push({ id: `map:${liquidity.toLowerCase()}-sweep`, what, side, sweep, drawing: line(what, sweep.swing_time, sweep.swing_price) });
    }
  }
  return { price, big, latest_break: result.bias, items };
}

const MAP_TYPES = new Set(['orderblock', 'fairvaluegap', 'liquidity']);
/** An AI drawing a new map replaces: zones and liquidity of this timeframe only. Key levels, killzones and lines stay. */
export function isOldMap(drawing, timeframe) {
  const band = { '1D': 'D', '1W': 'W' }[timeframe] ?? String(timeframe); // as Vela stores it
  return MAP_TYPES.has(drawing.type) && (!drawing.showOn?.length || drawing.showOn.every((b) => b === band));
}
