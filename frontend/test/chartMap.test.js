import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PER_SIDE, SWEEP_AGE, chartMap, isOldMap } from '../src/chartMap.js';

const T0 = Date.UTC(2026, 11, 20);
const candle = (i, open, high, low, close) => ({ time: T0 + i * 900_000, open, high, low, close, volume: 1 });
/** Quiet candles that walk in straight legs of eight; the one that ends a leg has the longer wick, so no two tie at a turn. */
function walk(points) {
  const out = [];
  for (let k = 1; k < points.length; k += 1) {
    for (let i = 0; i < 8; i += 1) {
      const wick = i === 7 ? 0.5 : 0.2;
      const [open, close] = [i, i + 1].map((n) => points[k - 1] + ((points[k] - points[k - 1]) * n) / 8);
      out.push(candle(out.length, open, Math.max(open, close) + wick, Math.min(open, close) - wick, close));
    }
  }
  return out;
}
const map = (candles, closed = candles.length) => chartMap(candles, closed, '15');
const find = (m, what) => m.items.filter((i) => i.what === what);

const markets = JSON.parse(readFileSync(new URL('./fixtures/smc.json', import.meta.url), 'utf8'))
  .map(({ candles }) => candles.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume })));

describe('the map of a chart', () => {
  it.each(markets.slice(0, 5).map((m, i) => [i + 1, m]))('shows only what is still in play, near first (market %i)', (_i, candles) => {
    const m = map(candles);
    const last = candles.at(-1).close;
    expect(m.items.length).toBeGreaterThan(0);
    for (const side of ['above', 'below']) {
      const zones = m.items.filter((i) => i.side === side && i.zone && !i.breaker);
      const levels = m.items.filter((i) => i.side === side && i.price != null);
      expect(zones.length).toBeLessThanOrEqual(PER_SIDE.zones);
      expect(levels.length).toBeLessThanOrEqual(PER_SIDE.liquidity);
      for (const list of [zones, levels]) expect(list.map((z) => z.distance)).toEqual(list.map((z) => z.distance).sort((a, b) => a - b));
      for (const { zone, kind, percent, candidate, drawing } of zones) {
        const since = candles.slice(kind === 'fvgs' ? zone.formed_index + 1 : zone.displacement_index + 1);
        expect(since.some((c) => (side === 'above' ? c.high >= zone.bottom : c.low <= zone.top))).toBe(percent > 0);
        const end = (c) => (kind === 'fvgs' ? [c.high, c.low] : [c.close, c.close]);
        expect(since.some((c) => (side === 'above' ? end(c)[0] > zone.top : end(c)[1] < zone.bottom))).toBe(false); // never used up
        expect(/ไม่มี BOS/.test(drawing.label)).toBe(candidate);
        expect(/แตะ \d+%/.test(drawing.label)).toBe(percent > 0);
        expect(drawing.options.extend).toBe('always');
      }
      for (const { zone, breaker } of m.items.filter((i) => i.side === side && i.breaker)) {
        expect(breaker.confirmed).toBe(breaker.structure && breaker.retested);
        expect(zone.direction).toBe(side === 'above' ? 'bullish' : 'bearish'); // it changed sides
        expect(side === 'above' ? zone.bottom > last : zone.top < last).toBe(true);
        const { close } = candles.find((c) => c.time === breaker.broken_time);
        expect(side === 'above' ? close < zone.bottom : close > zone.top).toBe(true);
        expect(candles.filter((c) => c.time > breaker.broken_time).some((c) => (side === 'above' ? c.close > zone.top : c.close < zone.bottom))).toBe(false);
      }
      for (const { price, time } of levels) {
        expect(candles.filter((c) => c.time > time).some((c) => (side === 'above' ? c.high >= price : c.low <= price))).toBe(false);
      }
    }
    for (const { sweep } of m.items.filter((i) => i.sweep)) expect(sweep.index).toBeGreaterThanOrEqual(candles.length - SWEEP_AGE);
    expect(map(candles)).toEqual(m); // the same candles always give the same map
  });

  it('turns a broken order block into a breaker, until a candle closes back through it', () => {
    // Down into a last red candle, up strongly (bullish block), then down through it.
    const candles = walk([94, 100, 90, 110, 80]);
    const breaker = (list, n) => find(map(list, n), 'Bearish Breaker')[0];
    const b = breaker(candles);
    expect(b).toMatchObject({
      side: 'above', zone: { direction: 'bullish' }, breaker: { structure: true, retested: false, confirmed: false },
      drawing: { type: 'orderblock', label: 'Breaker Bear (รอยืนยัน)', style: { lineStyle: 'dashed' } },
    });
    const next = (n, open, high, low, close) => candle(candles.length + n, open, high, low, close);
    const { top, bottom } = b.zone;
    const touch = next(0, 80, bottom + 0.1, 79, 82);
    expect(breaker([...candles, touch], candles.length).breaker.confirmed).toBe(false); // still forming: no close yet
    expect(breaker([...candles, touch])).toMatchObject({ breaker: { confirmed: true }, drawing: { label: 'Breaker Bear', style: { lineStyle: 'solid' } } });
    const same = (list) => find(map(list), 'Bearish Breaker').some((x) => x.zone.time === b.zone.time);
    expect(same([...candles, next(0, 80, top + 2, 79, 82)])).toBe(true); // a wick through it changes nothing
    expect(same([...candles, next(0, 80, top + 2, 79, top + 1), next(1, top, top, 79, 80)])).toBe(false); // a close does
  });

  it('shows an order block and a gap on a side, not two gaps that hide the block', () => {
    const below = map(walk([100, 90, 110, 100])).items.filter((i) => i.side === 'below' && i.kind);
    expect(below.map((i) => i.what).sort()).toEqual(['Bullish FVG', 'Bullish OB']);
  });

  it('turns a gap into an iFVG on a close beyond it, not when it is only filled', () => {
    // a bullish gap 101-103, then quiet candles above it
    const base = [candle(0, 100, 101, 99.5, 100.5), candle(1, 100.5, 104.5, 100.4, 104), candle(2, 104, 105, 103, 104.5), candle(3, 104.5, 105.2, 104, 104.8)];
    const inverted = (...rows) => find(map([...base, ...rows.map((r, i) => candle(4 + i, ...r))]), 'Bearish iFVG')[0];
    expect(inverted([104.8, 105, 100.5, 101.5], [101.5, 102, 101.2, 101.4])).toBeUndefined(); // filled by a wick
    const broke = [[104.8, 105, 99.8, 100.2], [100.2, 100.6, 98, 98.5]];
    expect(inverted(...broke)).toMatchObject({ zone: { bottom: 101, top: 103 }, breaker: { confirmed: false }, drawing: { label: 'iFVG Bear (รอยืนยัน)' } });
    expect(inverted(...broke, [98.5, 101.5, 98.2, 99])).toMatchObject({ breaker: { confirmed: true }, drawing: { type: 'fairvaluegap', label: 'iFVG Bear' } });
    expect(inverted(...broke, [98.5, 104, 98.2, 103.5], [103.5, 103.6, 98, 99])?.zone.bottom).not.toBe(101); // closed back through
  });

  it('shows a partly filled gap within reach before a fresh one far away', () => {
    const quiet = (n, at) => Array.from({ length: n }, () => [at, at + 0.6, at - 0.6, at + 0.1]);
    // two falls that each leave a bearish gap: 130-128 far above (never tested), 104-102 near (half filled)
    const rows = [...quiet(20, 131), [131, 131.2, 127, 127.5], [127.5, 128, 126, 126.5], ...quiet(20, 126),
      ...Array.from({ length: 21 }, (_, i) => [126 - i, 126.6 - i, 124.4 - i, 125 - i]), // down to 105 without a gap
      [105, 105.2, 104, 104.2], [104.2, 104.3, 100.5, 101], [101, 102, 100, 100.5], ...quiet(6, 100), [100, 103, 99.8, 100.4], ...quiet(3, 100)];
    const gap = find(map(rows.map((r, i) => candle(i, ...r))), 'Bearish FVG')[0];
    expect(gap).toMatchObject({ zone: { bottom: 102, top: 104 }, percent: 50, drawing: { label: 'FVG Bear (แตะ 50%)' } });
  });

  it('calls a block an order block only when the move away from it broke structure', () => {
    const block = (points) => find(map(walk(points)), 'Bullish OB')[0];
    expect(block([94, 100, 90, 110, 104])).toMatchObject({ candidate: false, drawing: { label: 'OB Bull' } }); // through the high of 100
    expect(block([94, 120, 90, 110, 104])).toMatchObject({ candidate: true, drawing: { label: 'OB Bull (ไม่มี BOS)', style: { lineStyle: 'dashed' } } });
  });

  it('does not call a block broken when only a wick went through', () => {
    const candles = walk([100, 90, 110, 100]);
    const block = find(map(candles), 'Bullish OB').at(-1).zone;
    const wick = candle(candles.length, 100, 100.2, block.bottom - 3, 100);
    expect(find(map([...candles, wick]), 'Bearish Breaker')).toEqual([]);
  });

  it('uses partly tested zones only when fresh ones are missing, and says how much is gone', () => {
    const shown = markets.slice(0, 5).flatMap((c) => Array.from({ length: 60 }, (_, i) => map(c.slice(0, c.length - i)))).flatMap((m) => m.items.filter((i) => i.kind));
    expect(shown.some((i) => i.percent > 0)).toBe(true);
    expect(shown.some((i) => i.percent === 0)).toBe(true);
    expect(shown.every((i) => i.percent >= 0 && i.percent <= (i.kind === 'fvgs' ? 99 : 100))).toBe(true);
  });

  it('takes a level off once the candle still forming reached it', () => {
    const closed = walk([100, 120, 104, 114, 108]);
    expect(find(map(closed), 'BSL').map((l) => l.price)).toEqual([114.5, 120.5]);
    const spike = candle(closed.length, 108, 115, 107.9, 109);
    expect(find(map([...closed, spike], closed.length), 'BSL').map((l) => l.price)).toEqual([120.5]);
  });

  it.each([['a little lower', 119.98], ['a little higher', 120.02]])('calls twin highs EQH when the second is %s', (_n, second) => {
    const m = map(walk([100, 120, 110, second, 108]));
    expect(find(m, 'EQH')).toHaveLength(1);
    expect(find(m, 'EQH')[0].price).toBeCloseTo(Math.max(120, second) + 0.5);
    expect(find(m, 'BSL')).toHaveLength(0);
  });

  it('starts a sweep at the swing it took, so Vela puts the cross on the right candle', () => {
    const candles = walk([100, 120, 110, 116]);
    candles.push(candle(candles.length, 116, 121, 115, 117), ...walk([117, 112]).map((c, i) => ({ ...c, time: T0 + (candles.length + 1 + i) * 900_000 })));
    const [sweep] = find(map(candles), 'BSL Sweep');
    expect(sweep.drawing).toMatchObject({ type: 'liquidity', anchors: [{ time: candles[7].time, price: 120.5 }] });
    expect(sweep.sweep.price).toBe(121);
  });

  it('replaces only zones and liquidity of its own timeframe', () => {
    const old = (type, showOn, tf = '15') => isOldMap({ type, showOn }, tf);
    expect([old('orderblock', ['15']), old('fairvaluegap', null), old('liquidity', ['D'], '1D')]).toEqual([true, true, true]);
    expect([old('orderblock', ['60']), old('liquidity', ['60', '15']), old('hray', ['15']), old('box', ['15']), old('hline', ['15'])]).toEqual([false, false, false, false, false]);
  });
});
