import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_GROUP_ID, getCandles, hideAiZones, initAiTools } from '../src/aiTools.js';
import { runStructureAnalysis } from '../src/freeAnalysis.js';
import { MAX_BARS_BACK, fromInputTime, startProblem, toInputTime } from '../src/replay.js';

const HOUR = 3_600_000;
const MIN15 = 900_000;
const NOW = Date.UTC(2026, 11, 20);

/** Binance as it answers: the newest `limit` bars that opened at or before endTime. */
function binance(ignoreEndTime = false) {
  return vi.fn(async (url) => {
    const q = new URL(url).searchParams;
    const step = { '15m': MIN15, '1h': HOUR }[q.get('interval')];
    const end = !ignoreEndTime && q.get('endTime') ? Number(q.get('endTime')) : NOW;
    const last = Math.floor(end / step) * step;
    const rows = Array.from({ length: Number(q.get('limit')) }, (_, i) => [last - i * step, '1', '2', '0.5', '1.5', '10']).reverse();
    return new Response(JSON.stringify(rows));
  });
}
const chartAt = (cursorTime, active = true) => initAiTools({
  active: { chart: { market: { symbol: 'binance:BTCUSDT', timeframe: '15' }, replay: { state: { active, cursorTime } } } },
});

describe('candles during a replay', () => {
  beforeEach(() => vi.stubGlobal('localStorage', { getItem: () => null }));
  afterEach(() => vi.unstubAllGlobals());

  it('end at the bar the replay shows', async () => {
    vi.stubGlobal('fetch', binance());
    const cursor = NOW - 50 * HOUR;
    chartAt(cursor);
    const candles = await getCandles({ limit: 300 });
    expect(candles).toHaveLength(300);
    expect(candles.at(-1).time).toBe(cursor);
    expect((await getCandles({ limit: 5, endTime: NOW })).at(-1).time).toBe(cursor);
  });

  it('leave out a larger candle that had not closed by then', async () => {
    vi.stubGlobal('fetch', binance());
    chartAt(NOW - 50 * HOUR + MIN15); // 00:15 bar, so the clock stands at 00:30
    expect((await getCandles({ timeframe: '60' })).at(-1).time).toBe(NOW - 51 * HOUR);
    chartAt(NOW - 50 * HOUR + 3 * MIN15); // 00:45 bar closes together with the hour
    expect((await getCandles({ timeframe: '60' })).at(-1).time).toBe(NOW - 50 * HOUR);
  });

  it('leave out later candles even when the source ignores the limit', async () => {
    vi.stubGlobal('fetch', binance(true));
    chartAt(NOW - HOUR);
    expect((await getCandles({ limit: 100 })).at(-1).time).toBe(NOW - HOUR);
  });

  it('are refused while the replay reloads its bars', async () => {
    vi.stubGlobal('fetch', binance());
    chartAt(null);
    await expect(getCandles()).rejects.toThrow('ยังโหลดไม่เสร็จ');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('are live again without a replay', async () => {
    vi.stubGlobal('fetch', binance());
    chartAt(null, false);
    expect((await getCandles()).at(-1).time).toBe(NOW);
  });
});

describe('today on a chart of the past', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('hides the zones on screen, and leaves the lines and plans of the user', () => {
    const drawings = {
      all: () => ['orderblock', 'position', 'hline'].map((type) => ({ id: type, type, visible: true, anchors: [] })),
      groups: () => [{ id: AI_GROUP_ID, ids: ['orderblock', 'position'] }],
      setExternalDrag: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
    };
    initAiTools({ active: { chart: { drawings } } });
    hideAiZones();
    expect(drawings.setExternalDrag).toHaveBeenCalledWith([expect.objectContaining({ id: 'orderblock', visible: false })]);
    expect(drawings.update).not.toHaveBeenCalled(); // would be saved with the drawings
    expect(drawings.updateMany).not.toHaveBeenCalled();
  });

  it('refuses to analyse', async () => {
    vi.stubGlobal('fetch', binance());
    chartAt(NOW - HOUR);
    await expect(runStructureAnalysis({})).rejects.toThrow('ระหว่าง Replay');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('draws nothing when the replay started while the engine was working', async () => {
    const add = vi.fn();
    const state = { active: false, cursorTime: null };
    initAiTools({ active: { chart: { market: { symbol: 'binance:BTCUSDT', timeframe: '15' }, replay: { state }, drawings: { add } } } });
    const candles = binance();
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (!String(url).includes('/api/smc/')) return candles(url);
      state.active = true;
      return new Response(JSON.stringify({ drawings: [{ type: 'hline', anchors: [{ time: NOW, price: 1 }] }] }));
    }));
    await expect(runStructureAnalysis({})).rejects.toThrow('ระหว่าง Replay');
    expect(add).not.toHaveBeenCalled();
  });
});

describe('where a replay may start', () => {
  const chart = { last: NOW, timeframe: '15' };
  it('accepts a time in reach', () => {
    expect(startProblem(NOW - HOUR, chart)).toBe(null);
    expect(startProblem(NOW - MAX_BARS_BACK * MIN15, chart)).toBe(null);
  });
  it.each([
    ['nothing chosen', NaN, 'เลือกวันและเวลา'],
    ['the newest bar', NOW, 'ก่อนแท่งล่าสุด'],
    ['the future', NOW + HOUR, 'ก่อนแท่งล่าสุด'],
    ['too far back', NOW - MAX_BARS_BACK * MIN15 - 1, 'ย้อนได้ถึง'],
  ])('refuses %s', (_name, from, text) => expect(startProblem(from, chart)).toContain(text));

  it.each(['UTC', 'Asia/Bangkok', 'America/New_York'])('reads the date box on the clock of the chart (%s)', (zone) => {
    expect(fromInputTime(toInputTime(NOW + 5 * 60_000, zone), zone)).toBe(NOW + 5 * 60_000);
  });

  it('shows Bangkok time seven hours ahead, and copes with an empty box', () => {
    expect(toInputTime(NOW, 'Asia/Bangkok')).toBe('2026-12-20T07:00');
    expect(fromInputTime('', 'UTC')).toBeNaN();
  });

  it('copes with a change of clocks', () => {
    const justAfter = Date.UTC(2026, 2, 8, 7, 30); // 03:30 in New York, half an hour after 02:00 became 03:00
    expect(fromInputTime('2026-03-08T03:30', 'America/New_York')).toBe(justAfter);
  });
});
