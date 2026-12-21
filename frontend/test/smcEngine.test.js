import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeCandles } from '../src/smcEngine.js';

const cases = JSON.parse(readFileSync(new URL('./fixtures/smc.json', import.meta.url), 'utf8'));
const KEYS = ['time', 'open', 'high', 'low', 'close', 'volume'];

/** Python rounds an exact half to the even digit, JavaScript up: one step apart in the last digit of a percentage. */
function comparable(value) {
  return JSON.parse(JSON.stringify(value), (key, v) => (key === 'mitigation_percent' ? Math.round(v * 10) / 10 : v));
}

describe('the SMC engine in the browser', () => {
  it.each(cases.map((c, i) => [i + 1, c]))('answers like the Python engine (market %i)', (_i, { mode, candles, expected }) => {
    const bars = candles.map((row) => Object.fromEntries(row.map((v, i) => [KEYS[i], v])));
    const result = analyzeCandles(bars, { mode, timeframe: '15' });
    for (const key of Object.keys(expected)) expect(comparable(result[key]), key).toEqual(comparable(expected[key]));
  });

  it('copes with no candles', () => {
    expect(analyzeCandles([])).toMatchObject({ bias: 'neutral', drawings: [], last_candle_timestamp: null });
  });
});
