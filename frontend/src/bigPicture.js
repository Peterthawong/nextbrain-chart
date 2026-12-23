/**
 * The big picture of a chart, as a trader reads it before the latest break: the major swing highs and lows,
 * whether they step up or down, the swing that holds the trend, and the untouched swings price would have to
 * cross to change the view.
 * The engine's swings (two candles each side) catch every wiggle; a major swing needs five.
 * Everything is measured from closed candles: price here is the close of the newest one.
 */
import { findSwings } from './smcEngine.js';

export const MAJOR = 5;
const SHOWN = 4;
const EQUAL = 0.1; // swings within a tenth of the median candle range count as equal (EQH/EQL)

const median = (xs) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};

/** The size of an ordinary candle here: the yardstick for what is close. */
export const typicalRange = (candles) => median(candles.map((c) => c.high - c.low));

/**
 * Untouched swings of one side, newest first, each further from price than those before it: a staircase.
 * A swing that a later candle reached (swept), even one not yet a swing itself, is no longer a level.
 */
function staircase(swings, beyond, reachedAfter) {
  const steps = [];
  for (const s of [...swings].reverse()) {
    if (steps.length === SHOWN) break;
    if (reachedAfter(s)) continue;
    if (beyond(s.price, steps.at(-1)?.price)) steps.push({ price: s.price, time: s.time });
  }
  return steps;
}

/**
 * @param {Array<{time:number,open:number,high:number,low:number,close:number}>} candles closed, oldest first
 * @returns {{
 *   trend:'up'|'down'|'mixed', sequence:string[],
 *   holding?:{price:number,time:number}, broke?:{was:'up'|'down', holding:{price:number,time:number}, closed_at:number},
 *   highs_above:{price:number,time:number}[], lows_below:{price:number,time:number}[]}}
 */
export function bigPicture(candles, lookback = MAJOR) {
  const swings = findSwings(candles, lookback);
  const close = candles.at(-1)?.close;
  const tolerance = EQUAL * typicalRange(candles);
  const names = { high: ['HH', 'EQH', 'LH'], low: ['HL', 'EQL', 'LL'] };
  const last = { high: null, low: null };
  const labelled = [];
  for (const s of swings) {
    const before = last[s.type];
    if (before) {
      const d = s.price - before.price;
      labelled.push({ ...s, label: names[s.type][Math.abs(d) <= tolerance ? 1 : d > 0 ? 0 : 2] });
    }
    last[s.type] = s;
  }
  const lastOf = (type) => labelled.filter((s) => s.type === type).at(-1)?.label;
  const [high, low] = [lastOf('high'), lastOf('low')];
  let trend = high === 'HH' && low === 'HL' ? 'up' : high === 'LH' && low === 'LL' ? 'down' : 'mixed';

  // A swing is confirmed only five candles after the turn. Until a new one is, a close beyond the swing that
  // holds the trend (the last higher low, or the last lower high) has ended it, even if price came back since.
  const hold = trend === 'up' ? last.low : trend === 'down' ? last.high : null;
  let broke;
  if (hold) {
    const beyond = candles.slice(hold.index + 1).find((c) => (trend === 'up' ? c.close < hold.price : c.close > hold.price));
    if (beyond) {
      broke = { was: trend, holding: { price: hold.price, time: hold.time }, closed_at: beyond.time };
      trend = 'mixed';
    }
  }

  // Highest high and lowest low of the candles after each index, to know what later candles already reached.
  const highAfter = new Array(candles.length + 1).fill(-Infinity);
  const lowAfter = new Array(candles.length + 1).fill(Infinity);
  for (let i = candles.length - 1; i >= 0; i -= 1) {
    highAfter[i] = Math.max(highAfter[i + 1], candles[i].high);
    lowAfter[i] = Math.min(lowAfter[i + 1], candles[i].low);
  }

  return {
    trend,
    sequence: labelled.slice(-6).map((s) => s.label),
    ...(hold && !broke ? { holding: { price: hold.price, time: hold.time } } : {}),
    ...(broke ? { broke } : {}),
    highs_above: staircase(swings.filter((s) => s.type === 'high'),
      (p, kept) => p > close && (kept == null || p > kept), (s) => highAfter[s.index + 1] >= s.price),
    lows_below: staircase(swings.filter((s) => s.type === 'low'),
      (p, kept) => p < close && (kept == null || p < kept), (s) => lowAfter[s.index + 1] <= s.price),
  };
}
