import { describe, expect, it } from 'vitest';
import { dayStartFor, keyLevels } from '../src/keyLevels.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** New York wall clock to UTC ms: winter (EST) is UTC-5, summer (EDT) UTC-4. */
const ny = (y, m, d, h, mi = 0, offset = 5) => Date.UTC(y, m - 1, d, h + offset, mi);

/**
 * Flat candles (high 101, low 99, open 100) of `step` ms from `from` up to `until`, except where a mark falls:
 * a mark { t, high } or { t, low } sets the extreme of the candle that holds t; { t, open } the open of the candle starting at t.
 */
function candles(from, until, step, marks = [], skip = () => false) {
  const out = [];
  for (let t = from; t + step <= until; t += step) {
    if (skip(t)) continue;
    const inside = marks.filter((m) => m.t >= t && m.t < t + step);
    const open = marks.find((m) => m.open != null && m.t === t)?.open ?? 100;
    const high = Math.max(101, open, ...inside.filter((m) => m.high != null).map((m) => m.high));
    const low = Math.min(99, open, ...inside.filter((m) => m.low != null).map((m) => m.low));
    out.push({ time: t, open, high, low, close: 100, volume: 1 });
  }
  return out;
}
const levels = (marks, { from, until, dayStart = 'ny17', skip } = {}) => keyLevels({
  hours: candles(from, until, HOUR, marks, skip), quarters: candles(until - 7 * 24 * HOUR, until, 15 * MIN, marks, skip), until, dayStart,
});

describe('which day a market counts from', () => {
  it.each([
    ['hyperliquid:xyz:GOLD', 'ny17'], ['hyperliquid:xyz:XYZ100', 'ny17'], ['mt5:XAUUSD', 'ny17'],
    ['binance:BTCUSDT', 'utc0'], ['hyperliquid:ETH', 'utc0'], ['mt5:BTCUSD', 'utc0'], ['mt5:ETHUSD', 'utc0'],
  ])('%s → %s', (symbol, start) => expect(dayStartFor(symbol)).toBe(start));
});

describe('key levels of gold, the day starting 17:00 New York', () => {
  // Wednesday 16 Dec 2026, 09:00 New York (21:00 in Bangkok): the trading day began Tuesday 17:00.
  const until = ny(2026, 12, 16, 9, 0);
  const from = ny(2026, 12, 4, 0);
  const marks = [
    { t: ny(2026, 12, 15, 16, 45), high: 150 }, // last candle of Tuesday's trading day
    { t: ny(2026, 12, 15, 17, 0), high: 200 }, // first candle of Wednesday's: not yesterday
    { t: ny(2026, 12, 15, 3, 0), low: 50 },
    { t: ny(2026, 12, 9, 12, 0), high: 300 }, { t: ny(2026, 12, 10, 9, 0), low: 20 }, // the week before
    { t: ny(2026, 12, 16, 0, 0), open: 123 }, // New York midnight
    { t: ny(2026, 12, 16, 3, 15), high: 180 }, { t: ny(2026, 12, 16, 4, 0), low: 90 }, // London
    { t: ny(2026, 12, 16, 7, 30), high: 175 }, // before NY AM
    { t: ny(2026, 12, 16, 8, 45), high: 170 }, // NY AM, so far
  ];
  const out = levels(marks, { from, until });

  it('takes yesterday from 17:00 to 17:00', () => {
    expect(out.previous_day).toMatchObject({ date: '2026-12-15', high: 150, low: 50, high_time: ny(2026, 12, 15, 16, 0) });
  });

  it('takes the week before, Sunday 17:00 to Friday 17:00', () => {
    expect(out.previous_week).toMatchObject({ high: 300, low: 20 });
  });

  it('takes the open of New York midnight', () => {
    expect(out.midnight_open).toEqual({ time: ny(2026, 12, 16, 0, 0), price: 123 });
  });

  it('marks the killzones of today as done, forming or still to come', () => {
    const today = Object.fromEntries(out.sessions.filter((s) => s.day === 'current').map((s) => [s.id, s]));
    expect(today.asia).toMatchObject({ state: 'done', from: ny(2026, 12, 15, 20, 0), to: ny(2026, 12, 16, 0, 0) });
    expect(today.london).toMatchObject({ state: 'done', high: 180, low: 90, from: ny(2026, 12, 16, 2, 0) });
    expect(today.nyam).toMatchObject({ state: 'forming', high: 170, from: ny(2026, 12, 16, 8, 30), to: ny(2026, 12, 16, 11, 0) });
    expect(today.nqopen).toMatchObject({ name: 'NQ Open', state: 'upcoming', from: ny(2026, 12, 16, 9, 30), to: ny(2026, 12, 16, 11, 30) });
    expect(today.nylunch).toMatchObject({ state: 'upcoming', from: ny(2026, 12, 16, 12, 0) });
    expect(today.nylunch).not.toHaveProperty('high');
    expect(out.sessions.filter((s) => s.day === 'previous').map((s) => s.id)).toEqual(['asia', 'london', 'nyam', 'nqopen', 'nylunch', 'nypm']);
  });

  it('counts a killzone as done the moment it ends, and not begun the moment it starts', () => {
    const at11 = levels([], { from, until: ny(2026, 12, 16, 11, 0) }).sessions.filter((s) => s.day === 'current');
    expect(at11.find((s) => s.id === 'nyam').state).toBe('done');
    const at12 = levels([], { from, until: ny(2026, 12, 16, 12, 0) }).sessions.filter((s) => s.day === 'current');
    expect(at12.find((s) => s.id === 'nylunch').state).toBe('upcoming');
  });

  it('skips the weekend when the market was closed', () => {
    const monday = ny(2026, 12, 14, 8, 0);
    const closed = (t) => t >= ny(2026, 12, 11, 17, 0) && t < ny(2026, 12, 13, 17, 0);
    const out2 = levels([{ t: ny(2026, 12, 11, 10, 0), high: 150 }], { from, until: monday, skip: closed });
    expect(out2.previous_day).toMatchObject({ date: '2026-12-11', high: 150 });
  });
});

describe('gold that also trades at the weekend (Hyperliquid)', () => {
  const monday = ny(2026, 12, 14, 8, 0);
  const out = levels([
    { t: ny(2026, 12, 11, 10, 0), high: 150 }, { t: ny(2026, 12, 11, 11, 0), low: 60 }, // Friday
    { t: ny(2026, 12, 12, 10, 0), high: 500 }, { t: ny(2026, 12, 13, 10, 0), low: 5 }, // Saturday and Sunday
    { t: ny(2026, 12, 9, 12, 0), high: 300 },
  ], { from: ny(2026, 12, 1, 0), until: monday });

  it('takes Friday as the day before Monday', () => {
    expect(out.previous_day).toMatchObject({ date: '2026-12-11', high: 150, low: 60 });
  });

  it('leaves the weekend out of last week', () => {
    expect(out.previous_week).toMatchObject({ high: 300, low: 60 });
  });

  it('has no midnight open once Friday 17:00 has passed', () => {
    const friday = levels([{ t: ny(2026, 12, 11, 0, 0), open: 123 }], { from: ny(2026, 12, 1, 0), until: ny(2026, 12, 11, 17, 15) });
    expect(friday.previous_day).toMatchObject({ date: '2026-12-11' });
    expect(friday.midnight_open).toBeNull();
  });

  it('has no killzones at the weekend', () => {
    const previous = out.sessions.filter((s) => s.day === 'previous');
    expect(previous.find((s) => s.id === 'london')).toMatchObject({ from: ny(2026, 12, 11, 2, 0), state: 'done', high: 101 });
  });

  it('looks ahead to Monday at the weekend: Friday, the week just closed, and Monday killzones to come', () => {
    const saturday = levels([
      { t: ny(2026, 12, 11, 10, 0), high: 150 }, { t: ny(2026, 12, 9, 12, 0), high: 300 }, { t: ny(2026, 12, 2, 12, 0), high: 700 },
    ], { from: ny(2026, 11, 25, 0), until: ny(2026, 12, 12, 12, 0) });
    expect(saturday.previous_day).toMatchObject({ date: '2026-12-11', high: 150 });
    expect(saturday.previous_week).toMatchObject({ week_of: '2026-12-07', high: 300 });
    expect(saturday.sessions.filter((s) => s.day === 'current')).toEqual([]);
    const monday = saturday.sessions.filter((s) => s.day === 'next');
    expect(monday.map((s) => s.state)).toEqual(Array(6).fill('upcoming'));
    expect(monday.find((s) => s.id === 'london').from).toBe(ny(2026, 12, 14, 2, 0));
    expect(saturday.midnight_open).toBeNull();
  });
});

describe('summer time in New York', () => {
  it('moves the killzones with the clock', () => {
    const until = ny(2026, 7, 15, 8, 30, 4);
    const out = levels([], { from: ny(2026, 7, 3, 0, 0, 4), until });
    const london = out.sessions.find((s) => s.day === 'current' && s.id === 'london');
    expect(london.from).toBe(Date.UTC(2026, 6, 15, 6, 0));
  });
});

describe('the days New York changes its clock', () => {
  const london = (until, dayStart = 'ny17') => levels([], { from: until - 14 * 24 * HOUR, until, dayStart })
    .sessions.find((s) => s.day === 'current' && s.id === 'london');

  it('keeps NY AM on the New York clock: 20:30 in Bangkok in winter, 19:30 in summer', () => {
    const nyam = (until) => levels([], { from: until - 14 * 24 * HOUR, until }).sessions.find((s) => s.day === 'current' && s.id === 'nyam');
    expect(nyam(Date.UTC(2026, 11, 16, 6, 0)).from).toBe(Date.UTC(2026, 11, 16, 13, 30));
    expect(nyam(Date.UTC(2026, 6, 15, 6, 0)).from).toBe(Date.UTC(2026, 6, 15, 12, 30));
  });

  it('runs NQ Open from the cash open of the Nasdaq: 21:30 in Bangkok in winter, 20:30 in summer', () => {
    const nq = (until) => levels([], { from: until - 14 * 24 * HOUR, until }).sessions.find((s) => s.day === 'current' && s.id === 'nqopen');
    expect(nq(ny(2026, 12, 16, 10, 0))).toMatchObject({ state: 'forming', from: Date.UTC(2026, 11, 16, 14, 30), high: 101 });
    expect(nq(ny(2026, 12, 16, 11, 30))).toMatchObject({ state: 'done', to: Date.UTC(2026, 11, 16, 16, 30) });
    expect(nq(ny(2026, 7, 15, 10, 0, 4)).from).toBe(Date.UTC(2026, 6, 15, 13, 30));
  });

  it('is on winter time the Friday before, and summer time the Monday after', () => {
    expect(london(Date.UTC(2026, 2, 6, 14, 0)).from).toBe(Date.UTC(2026, 2, 6, 7, 0));
    expect(london(Date.UTC(2026, 2, 9, 14, 0)).from).toBe(Date.UTC(2026, 2, 9, 6, 0));
    expect(london(Date.UTC(2026, 10, 2, 14, 0)).from).toBe(Date.UTC(2026, 10, 2, 7, 0));
  });

  it('starts London at 03:00 on the Sunday 02:00 does not exist (crypto)', () => {
    expect(london(Date.UTC(2026, 2, 8, 14, 0), 'utc0')).toMatchObject({ from: Date.UTC(2026, 2, 8, 7, 0), to: Date.UTC(2026, 2, 8, 9, 0) });
  });
});

describe('crypto, the day starting 00:00 UTC', () => {
  it('takes yesterday from midnight to midnight UTC', () => {
    const until = Date.UTC(2026, 11, 16, 10, 0);
    const out = levels([
      { t: Date.UTC(2026, 11, 15, 23, 45), high: 150 }, { t: Date.UTC(2026, 11, 16, 0, 0), high: 200 },
    ], { from: Date.UTC(2026, 11, 4), until, dayStart: 'utc0' });
    expect(out.previous_day).toMatchObject({ date: '2026-12-15', high: 150 });
  });
});
