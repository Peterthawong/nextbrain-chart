/**
 * The big picture of a chart, as a trader reads it before the latest break: the major swing highs and lows,
 * whether they step up or down, and the swings price would have to cross to change that view.
 * The engine's swings (two candles each side) catch every wiggle; a major swing needs five.
 */
import { findSwings } from './smcEngine.js';

export const MAJOR = 5;
const SHOWN = 4;

/** Swings of one side, newest first, each further from price than those before it: a staircase. */
function staircase(swings, beyond) {
  const steps = [];
  for (const s of [...swings].reverse()) {
    if (steps.length === SHOWN) break;
    if (beyond(s.price, steps.at(-1)?.price)) steps.push({ price: s.price, time: s.time });
  }
  return steps;
}

/**
 * @param {Array<{time:number,open:number,high:number,low:number,close:number}>} candles closed, oldest first
 * @param {number} price where price is now
 * @returns {{trend:'up'|'down'|'mixed', sequence:string[], highs_above:{price:number,time:number}[], lows_below:{price:number,time:number}[]}}
 */
export function bigPicture(candles, price, lookback = MAJOR) {
  const swings = findSwings(candles, lookback);
  const label = { high: ['HH', 'LH'], low: ['HL', 'LL'] };
  const last = { high: null, low: null };
  const labelled = [];
  for (const s of swings) {
    const before = last[s.type];
    if (before) labelled.push({ ...s, label: label[s.type][s.price > before.price ? 0 : 1] });
    last[s.type] = s;
  }
  const lastOf = (type) => labelled.filter((s) => s.type === type).at(-1)?.label;
  const [high, low] = [lastOf('high'), lastOf('low')];
  const trend = high === 'HH' && low === 'HL' ? 'up' : high === 'LH' && low === 'LL' ? 'down' : 'mixed';
  return {
    trend,
    sequence: labelled.slice(-6).map((s) => s.label),
    highs_above: staircase(swings.filter((s) => s.type === 'high'), (p, kept) => p > price && (kept == null || p > kept)),
    lows_below: staircase(swings.filter((s) => s.type === 'low'), (p, kept) => p < price && (kept == null || p < kept)),
  };
}
