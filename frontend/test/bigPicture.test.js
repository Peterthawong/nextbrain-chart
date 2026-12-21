import { describe, expect, it } from 'vitest';
import { bigPicture } from '../src/bigPicture.js';

const H4 = 4 * 3_600_000;
/** Candles that walk in straight legs of `bars` candles between the given turning points. */
function zigzag(points, bars = 8) {
  const out = [];
  let t = Date.UTC(2026, 10, 1);
  for (let k = 1; k < points.length; k += 1) {
    const [a, b] = [points[k - 1], points[k]];
    for (let i = 0; i < bars; i += 1) {
      const p0 = a + ((b - a) * (i + 0.3)) / bars; // opens a little past the last close: no two highs tie
      const p1 = a + ((b - a) * (i + 1)) / bars;
      out.push({ time: t, open: p0, close: p1, high: Math.max(p0, p1), low: Math.min(p0, p1) });
      t += H4;
    }
  }
  return out;
}

describe('the big picture from the major swings', () => {
  it('sees a downtrend of lower highs, and the highs that would have to break, nearest first', () => {
    const candles = zigzag([3700, 3801.385, 3700, 3747.48, 3660, 3717.96, 3640, 3690, 3620, 3641]);
    const out = bigPicture(candles);
    expect(out.trend).toBe('down');
    expect(out.sequence).toEqual(['LH', 'LL', 'LH', 'LL', 'LH', 'LL']);
    expect(out.highs_above.map((s) => s.price)).toEqual([3690, 3717.96, 3747.48, 3801.385]);
    expect(out.lows_below.map((s) => s.price)).toEqual([3620]);
  });

  it('sees an uptrend of higher lows, and the lows that would have to break, nearest first', () => {
    const candles = zigzag([3600, 3500, 3640, 3560, 3680, 3600, 3720, 3650, 3700]);
    const out = bigPicture(candles);
    expect(out.trend).toBe('up');
    expect(out.lows_below.map((s) => s.price)).toEqual([3650, 3600, 3560, 3500]);
    expect(out.highs_above.map((s) => s.price)).toEqual([3720]);
  });

  it('stops calling it an uptrend once a candle closes below the last higher low, before a new low is confirmed', () => {
    const candles = zigzag([3600, 3500, 3640, 3560, 3680, 3600, 3720, 3400]);
    const out = bigPicture(candles);
    expect(out.trend).toBe('mixed');
    expect(out.broke).toMatchObject({ was: 'up', holding: { price: 3600 } });
    const after = candles.filter((c) => c.time > out.broke.holding.time);
    expect(out.broke.closed_at).toBe(after.find((c) => c.close < 3600).time);
    expect(out.highs_above.map((s) => s.price)).toEqual([3720]);
  });

  it('stops calling it a downtrend once a candle closes above the last lower high', () => {
    const candles = zigzag([3700, 3801, 3700, 3747, 3660, 3717, 3640, 3900]);
    const out = bigPicture(candles);
    expect(out.trend).toBe('mixed');
    expect(out.broke).toMatchObject({ was: 'down', holding: { price: 3717 } });
  });

  it('stays broken when price closes back above the low before a new low is confirmed', () => {
    const candles = zigzag([3600, 3500, 3640, 3560, 3680, 3600, 3720, 3580]);
    const back = { ...candles.at(-1), time: candles.at(-1).time + H4, open: 3582, high: 3612, low: 3578, close: 3605 };
    expect(bigPicture([...candles, back])).toMatchObject({ trend: 'mixed', broke: { was: 'up' } });
  });

  it('names the swing that holds the trend while it holds', () => {
    const candles = zigzag([3600, 3500, 3640, 3560, 3680, 3600, 3720, 3650]);
    expect(bigPicture(candles).holding).toMatchObject({ price: 3600 });
    expect(bigPicture(zigzag([3600, 3700, 3550, 3750, 3500, 3600])).holding).toBeUndefined();
  });

  it('reads a range of equal highs and lows as no trend, not a downtrend', () => {
    const out = bigPicture(zigzag([3650, 3700, 3600, 3700, 3600, 3700.4, 3599.7, 3650]));
    expect(out.trend).toBe('mixed');
    expect(out.sequence).toEqual(['EQH', 'EQL', 'EQH', 'EQL']);
  });

  it('leaves out a level that newer candles already took, even before they make a swing', () => {
    const down = zigzag([3700, 3801.385, 3700, 3747.48, 3660, 3717.96, 3640, 3690, 3620, 3700]);
    const t = down.at(-1).time;
    const sweep = [[3700, 3730, 3698, 3728], [3728, 3729, 3712, 3714], [3714, 3716, 3708, 3710]]
      .map(([open, high, low, close], i) => ({ time: t + (i + 1) * H4, open, high, low, close }));
    expect(bigPicture([...down, ...sweep]).highs_above.map((s) => s.price)).toEqual([3747.48, 3801.385]);
  });

  it('keeps an uptrend while price only dips toward the last higher low', () => {
    const candles = zigzag([3600, 3500, 3640, 3560, 3680, 3600, 3720, 3610]);
    const out = bigPicture(candles);
    expect(out.trend).toBe('up');
    expect(out).not.toHaveProperty('broke');
  });

  it('calls it mixed when highs and lows disagree', () => {
    const candles = zigzag([3600, 3700, 3550, 3750, 3500, 3600]);
    expect(bigPicture(candles).trend).toBe('mixed');
  });

  it('calls a triangle mixed: lower highs but higher lows', () => {
    const candles = zigzag([3600, 3800, 3500, 3750, 3550, 3700, 3600, 3650]);
    expect(bigPicture(candles).trend).toBe('mixed');
  });

  it('skips a high that a newer one already stands above, and any high below price', () => {
    const candles = zigzag([3600, 3801, 3600, 3700, 3580, 3747, 3560, 3630, 3540, 3690, 3520, 3650]);
    expect(bigPicture(candles).highs_above.map((s) => s.price)).toEqual([3690, 3747, 3801]);
  });

  it('ignores small wiggles that the engine counts as swings', () => {
    const wiggle = zigzag([3700, 3801, 3700, 3747, 3660, 3640], 8);
    const small = zigzag([3640, 3650, 3645], 2).map((c, i) => ({ ...c, time: wiggle.at(-1).time + (i + 1) * H4 }));
    const out = bigPicture([...wiggle, ...small]);
    expect(out.highs_above.map((s) => s.price)).toEqual([3747, 3801]);
  });
});
