import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_GROUP_ID, inferZoneTone, initAiTools } from '../src/aiTools.js';
import { askQuant } from '../src/quantAgent.js';
import { KnownPrices, TOOL_DEFS, abortError, clockTime, createToolbox, withoutUnknown } from '../src/quantTools.js';

const MIN15 = 900_000;
const NOW = Date.UTC(2026, 11, 20, 12, 5); // the 12:00 candle is still forming
const market = { symbol: 'hyperliquid:xyz:GOLD', timeframe: '15', timeZone: 'Asia/Bangkok' };
const bar = (i) => {
  const mid = 3650 + 20 * Math.sin(i / 4) + 6 * Math.sin(i * 1.3);
  const next = 3650 + 20 * Math.sin((i + 1) / 4) + 6 * Math.sin((i + 1) * 1.3);
  const r = (x) => Math.round(x * 10) / 10;
  const jitter = (i % 3) * 0.3; // no two neighbours tie at a turn, as with real prices
  return { o: r(mid), h: r(Math.max(mid, next) + 1.5 + jitter), l: r(Math.min(mid, next) - 1.5 - jitter), c: r(next) };
};
let chart;
let drawings;

/** Hyperliquid's candles, and an AI that answers with the given replies in order. */
function world(...replies) {
  const sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url, { body } = {}) => {
    if (String(url).includes('hyperliquid')) {
      const { startTime, endTime } = JSON.parse(body).req;
      const rows = [];
      for (let t = Math.ceil(startTime / MIN15) * MIN15; t <= Math.min(endTime, NOW); t += MIN15) {
        const { o, h, l, c } = bar(t / MIN15);
        rows.push({ t, o: `${o}`, h: `${h}`, l: `${l}`, c: `${c}`, v: '5' });
      }
      return new Response(JSON.stringify(rows));
    }
    sent.push(JSON.parse(body));
    const parts = replies.shift() ?? [{ text: 'จบ' }];
    return new Response(JSON.stringify({ candidates: [{ content: { parts } }] }));
  }));
  return sent;
}
const call = (name, args = {}) => [{ functionCall: { name, args } }];
const ask = (question, extra) => askQuant({
  question, getMarket: () => market, config: { provider: 'gemini', models: {}, keys: { gemini: 'test' } }, ...extra,
});
const lastResults = (request) => request.contents.at(-1).parts.map((p) => p.functionResponse.response);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  drawings = [];
  let made = -1;
  let groups = [];
  chart = {
    market, replay: { state: { active: false } }, getVisibleRange: () => ({ to: NOW }),
    drawings: {
      add: (type, init) => { const d = { id: `d${made += 1}`, type, ...init }; drawings.push(d); return d; },
      all: () => drawings, update: (id, patch) => { Object.assign(drawings.find((d) => d.id === id) ?? {}, patch); }, removeMany: (ids) => { drawings = drawings.filter((d) => !ids.includes(d.id)); }, bringToFront: () => {}, groups: () => groups, setGroups: (g) => { groups = g; },
    },
  };
  const main = { id: 'main', chart }; // as main.js declares it
  initAiTools({ active: main, cell: (id) => (id === 'main' ? main : undefined) });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('prices in an answer', () => {
  const known = new KnownPrices();
  known.addExact(3640.5, 3656.5, 3700);
  known.addComputed(3661.28437);

  it.each([
    'ราคา 3,656.50 ใกล้ 3640.5', 'EMA 3,661.28 หรือ 3661.3', 'โซน 3640.5-3656.5', 'ราคา ๓๖๕๖.๕', 'ขึ้นไป 3700',
    'EMA ราว 3661', 'EMA ราว 3,661',
    'เมื่อ 20 ธ.ค. 2026 เวลา 19:00', 'ปี 2569', 'วันที่ 2026-12-20', 'RSI 55.3 และ ATR 12.4', 'ดู 150 แท่ง ขึ้น 2.5%', 'R:R 1:2',
  ])('accepts: %s', (answer) => expect(known.unknownIn(answer)).toEqual([]));

  it.each([
    ['แนวรับ 3,612.40', ['3,612.40']], ['ราคา 3657', ['3657']], ['ราคา 3656', ['3656']], ['EMA ราว 3662', ['3662']], ['EMA ราว 3660', ['3660']],
    ['โซน 3640.5-3651', ['3651']], ['เป้า ๓๙๙๙', ['3999']], ['3612.4 แล้ว 3612.4', ['3612.4']], ['ราคา 2026', ['2026']],
  ])('catches: %s', (answer, unknown) => expect(known.unknownIn(answer)).toEqual(unknown));

  it('rounds a computed value to the nearest whole number only, and only in an answer', () => {
    const up = new KnownPrices();
    up.addExact(3600, 3700);
    up.addComputed(3661.78);
    expect(up.unknownIn('EMA ราว 3662')).toEqual([]);
    expect(up.unknownIn('EMA ราว 3661 หรือ 3661.0')).toEqual(['3661', '3661.0']);
    expect(known.has(3661)).toBe(false); // a line or an alert needs the exact price
    const btc = new KnownPrices();
    btc.addExact(89000, 91000);
    btc.addComputed(90000.4);
    expect(btc.unknownIn('EMA 90000 ไม่ใช่ 90001')).toEqual(['90001']);
  });

  it('does not take a price for a year', () => {
    const eth = new KnownPrices();
    eth.addExact(2590, 2650);
    expect(eth.unknownIn('โซน 2590-2600')).toEqual(['2600']);
    expect(eth.unknownIn('โซน 2600-2650')).toEqual(['2600']);
  });

  it('knows ratios from prices on a currency pair', () => {
    const eur = new KnownPrices();
    eur.addExact(1.0832);
    expect(eur.unknownIn('R:R 1.5 รอ 2 แท่ง ที่ 1.0832')).toEqual([]);
    expect(eur.unknownIn('แนวรับ 1.0791')).toEqual(['1.0791']);
  });

  it('takes over prices from a text, not every number in it', () => {
    const gold = new KnownPrices();
    gold.addExact(3650);
    gold.addText('กราฟ H4 อีก 1 แท่ง แถว 3700');
    expect([1, 4, 3700].map((v) => gold.has(v))).toEqual([false, false, true]);
  });

  it('marks only the unknown price', () => {
    expect(withoutUnknown('ที่ 3,612.4 ไม่ใช่ 13,612.4 หรือ 3,612.45', ['3,612.4'])).toBe('ที่ [ตัดออก] ไม่ใช่ 13,612.4 หรือ 3,612.45');
  });
});

describe('tools', () => {
  it('have none for entries, stops or targets', () => {
    expect(JSON.stringify(TOOL_DEFS)).not.toMatch(/position|stop.?loss|take.?profit|"entry"|"target"/i);
  });

  it('analyse closed candles and draw a zone by its id', async () => {
    world();
    const { call: use } = createToolbox({ getMarket: () => market });
    const facts = await use('analyzeStructure');
    expect(facts.last_closed.time).toBe('2026-12-20 18:45'); // 11:45 UTC on a Thai clock; 12:00 is still forming
    expect(facts.order_blocks.length).toBeGreaterThan(2);
    const block = facts.order_blocks.at(-1);
    expect(await use('drawZones', { ids: [block.id] })).toEqual({ drawn: [block.id] });
    expect(drawings).toHaveLength(1);
    expect(drawings[0].type).toBe('orderblock');
    expect(drawings[0].anchors[0].time).toBe(Date.parse(`${block.time.replace(' ', 'T')}+07:00`));
    expect(chart.drawings.groups()[0].id).toBe(AI_GROUP_ID);
  });

  it.each([
    ['drawZones', { ids: ['ob99'] }, /Unknown ids/],
    ['drawZones', {}, /Unknown ids/],
    ['drawLevel', { price: 3600, label: 'x' }, /not a price/],
    ['proposeWatch', { condition: 'crosses_above', price: 3600, label: 'x' }, /not a price/],
    ['proposeWatch', { condition: 'enters_zone', zone_low: 3600, zone_high: 3601, label: 'x' }, /not a price/],
    ['readCandles', { timeframe: '7' }, /timeframe must be/],
    ['addPosition', { entry: 1 }, /Unknown tool/],
    ['constructor', {}, /Unknown tool/],
  ])('refuse %s %j', async (name, args, message) => {
    world();
    const { call: use } = createToolbox({ getMarket: () => market });
    await use('readCandles');
    expect((await use(name, args)).error).toMatch(message);
    expect(drawings).toEqual([]);
  });

  it('report a failure', async () => {
    world();
    const onTool = vi.fn();
    await createToolbox({ getMarket: () => market, onTool }).call('drawLevel', { price: 1, label: 'x' });
    expect(onTool).toHaveBeenLastCalledWith({ id: 1, title: 'ตีเส้น', input: { price: 1, label: 'x' }, error: expect.stringMatching(/not a price/) });
  });

  it('give key levels and killzones that the AI can draw and quote', async () => {
    world();
    const { call: use, known } = createToolbox({ getMarket: () => market });
    const out = await use('readKeyLevels');
    expect(out.day_start).toBe('17:00 New York');
    expect(out.previous_day.high).toMatchObject({ id: 'key:pdh', price: expect.any(Number), time: expect.stringMatching(/^2026-12-/) });
    expect(out.killzones.map((k) => k.name)).toEqual(expect.arrayContaining(['Asia', 'London', 'NY AM', 'NQ Open', 'NY Lunch', 'NY PM']));
    const london = out.killzones.find((k) => k.name === 'London' && k.day === 'วันเทรดก่อน');
    expect(london).toMatchObject({ id: 'kz:london:prev', state: 'จบแล้ว', high: expect.any(Number) });
    expect(await use('drawZones', { ids: ['key:pdh', london.id] })).toEqual({ drawn: ['key:pdh', london.id] });
    expect(drawings.map((d) => d.type)).toEqual(['hray', 'box']);
    expect(drawings[0].anchors[0].price).toBe(out.previous_day.high.price);
    expect(clockTime(drawings[0].anchors[0].time, 'Asia/Bangkok')).toBe(out.previous_day.high.time); // starts where it formed
    expect(drawings[1].style).toMatchObject({ fillColor: expect.stringMatching(/^rgba\(255, 152, 0/) }); // killzone tone
    expect([out.previous_day.high.price, london.high, london.low].every((p) => known.has(p))).toBe(true);
  });

  it('draw the whole map at once, and replace it the next time without touching anything else', async () => {
    world();
    const { call: use, known } = createToolbox({ getMarket: () => market });
    await use('readKeyLevels');
    await use('drawZones', { ids: ['key:pdh', 'kz:london:prev'] });
    drawings.push({ id: 'mine', type: 'orderblock', anchors: [{ time: NOW }] }); // the user's own
    drawings.push({ id: 'old', type: 'liquidity', text: { value: 'BSL' }, anchors: [{ time: 1, price: 1 }] }); // a map of yesterday
    drawings.push({ id: 'h1', type: 'liquidity', text: { value: 'BSL' }, showOn: ['60'], anchors: [{ time: 1, price: 1 }] }); // a map of 1h
    chart.drawings.setGroups(chart.drawings.groups().map((g) => ({ ...g, ids: [...g.ids, 'old', 'h1'] })));
    const out = await use('drawMap');
    expect(out).not.toHaveProperty('error');
    expect(out.on_the_map.length).toBeGreaterThan(2);
    expect(out.drawn).toEqual(out.on_the_map.map((i) => i.id));
    expect(out.big_picture.trend).toMatch(/ขา|ยังไม่ชัด/);
    for (const i of out.on_the_map) for (const p of [i.top, i.bottom, i.price, i.swept_price, i.wick]) if (p != null) expect(known.has(p)).toBe(true);
    const kept = ['mine', 'h1'];
    expect(drawings.map((d) => d.id)).toEqual(expect.arrayContaining(kept));
    expect(drawings.some((d) => d.id === 'old')).toBe(false);
    const count = drawings.length;
    expect(count).toBe(out.drawn.length + 2 + kept.length);
    expect((await use('drawMap')).drawn).toEqual(out.drawn);
    expect(drawings).toHaveLength(count);
    expect(drawings.filter((d) => d.type === 'hray' || d.type === 'box')).toHaveLength(2);
  });

  it('keep the old map when the new one cannot be drawn', async () => {
    world();
    const { call: use } = createToolbox({ getMarket: () => market });
    await use('drawMap');
    const before = drawings.map((d) => d.id);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await use('drawMap')).toHaveProperty('error');
    expect(drawings.map((d) => d.id)).toEqual(before);
  });

  it('draw killzones only where a candle is shorter than the killzone', async () => {
    world();
    let timeframe = '240';
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['kz:london:prev', 'key:pdh'] })).toMatchObject({ drawn: ['key:pdh'], not_drawn: ['kz:london:prev'] });
    timeframe = '60';
    expect(await use('drawZones', { ids: ['kz:london:prev'] })).toEqual({ drawn: ['kz:london:prev'] });
    expect(drawings.at(-1).type).toBe('box');
  });

  it('give the big picture before the latest break, in words a trader reads', async () => {
    world();
    const { call: use, known } = createToolbox({ getMarket: () => market });
    const out = await use('analyzeStructure');
    expect(out).not.toHaveProperty('bias');
    expect(['ขาขึ้น', 'ขาลง', 'ยังไม่มี']).toContain(out.latest_break);
    expect(['ขาขึ้น', 'ขาลง', 'ยังไม่ชัด']).toContain(out.big_picture.trend);
    expect(out.big_picture.sequence.every((l) => ['HH', 'HL', 'LH', 'LL', 'EQH', 'EQL'].includes(l))).toBe(true);
    const steps = [...out.big_picture.highs_above, ...out.big_picture.lows_below];
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((s) => known.has(s.price) && /^2026-12-/.test(s.time))).toBe(true);
    expect([...out.structure, ...out.fvgs, ...out.order_blocks].every((z) => ['ขาขึ้น', 'ขาลง'].includes(z.direction))).toBe(true);
    expect(out.swings.every((sw) => ['ยอด', 'ก้น'].includes(sw.type))).toBe(true);
    expect(out.last_closed).toHaveProperty('close');
    expect(out.price_now_candle).toBe('ยังไม่ปิด');
    const states = [...out.fvgs, ...out.order_blocks].map((z) => z.state);
    expect(states.every((st) => ['ยังไม่ถูกทดสอบ', 'ถูกทดสอบบางส่วน', 'ถูกทดสอบแล้ว'].includes(st))).toBe(true);
  });

  it('pass on a broken trend in Thai, with the prices it quotes known', async () => {
    // 15m candles that step up (higher lows) and then close below the last higher low.
    const points = [3600, 3500, 3640, 3560, 3680, 3600, 3720, 3580];
    const rows = [];
    let t = Math.floor(NOW / MIN15) * MIN15 - points.length * 8 * MIN15;
    for (let k = 1; k < points.length; k += 1) {
      for (let i = 0; i < 8; i += 1) {
        const p0 = points[k - 1] + ((points[k] - points[k - 1]) * (i + 0.3)) / 8;
        const p1 = points[k - 1] + ((points[k] - points[k - 1]) * (i + 1)) / 8;
        rows.push({ t, o: `${p0}`, h: `${Math.max(p0, p1)}`, l: `${Math.min(p0, p1)}`, c: `${p1}`, v: '5' });
        t += MIN15;
      }
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(rows))));
    const { call: use, known } = createToolbox({ getMarket: () => market });
    const { big_picture: big, liquidity_sweeps: sweeps } = await use('analyzeStructure');
    expect(big).toMatchObject({ trend: 'ยังไม่ชัด', broke: { was: 'ขาขึ้น', holding: { price: 3600 } } });
    expect(big.broke.closed_beyond_at).toMatch(/^2026-12-/);
    expect(known.has(big.broke.holding.price)).toBe(true);
    expect(big).not.toHaveProperty('holding');
    expect(sweeps.every((sw) => ['ขาขึ้น', 'ขาลง'].includes(sw.direction))).toBe(true);
  });

  it('say the state of killzones and the day in Thai', async () => {
    world();
    const { killzones } = await createToolbox({ getMarket: () => market }).call('readKeyLevels');
    expect(killzones.every((k) => ['จบแล้ว', 'ยังไม่จบ', 'ยังไม่ถึง'].includes(k.state))).toBe(true);
    expect(killzones.every((k) => ['วันเทรดก่อน', 'วันนี้', 'วันเทรดถัดไป'].includes(k.day))).toBe(true);
  });

  it('leave another kind of drawing alone when a killzone is drawn again', async () => {
    world();
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    await use('drawZones', { ids: ['kz:london:prev'] });
    drawings[0].type = 'callout'; // same label and start as the box, but not a box
    drawings[0].anchors[1] = { ...drawings[0].anchors[1], price: drawings[0].anchors[1].price + 5 };
    await use('drawZones', { ids: ['kz:london:prev'] });
    expect(drawings.map((d) => d.type).sort()).toEqual(['box', 'callout']);
  });

  it('never work out gold with the day of crypto when the chart switches meanwhile', async () => {
    world();
    let now = market;
    const fetchCandles = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (...args) => { now = { ...market, symbol: 'binance:BTCUSDT' }; return fetchCandles(...args); }));
    const out = await createToolbox({ getMarket: () => now }).call('readKeyLevels').catch((err) => ({ stopped: err.name }));
    expect(out.day_start ?? out.stopped).toMatch(/^(17:00 New York|MarketChanged)$/); // MarketChanged once PR 14 is in
  });

  it('replace nothing but a killzone: a level or an engine zone already drawn stays as it is', async () => {
    world();
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    await use('drawZones', { ids: ['key:pdh'] });
    drawings[0].anchors[0] = { ...drawings[0].anchors[0], price: drawings[0].anchors[0].price + 1 };
    expect(await use('drawZones', { ids: ['key:pdh'] })).toMatchObject({ drawn: [], already_on_chart: ['key:pdh'] });
    expect(drawings).toHaveLength(1);
  });

  it('redraw a killzone that grew since it was drawn, in place of the old box', async () => {
    world();
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    const { order_blocks: [{ id: ob }] } = await use('analyzeStructure', { timeframe: '60' });
    await use('drawZones', { ids: ['key:pdh', ob, 'kz:london:prev'] });
    const box = () => drawings.find((d) => d.type === 'box');
    const low = box().anchors[1].price;
    box().anchors[1] = { ...box().anchors[1], price: low + 5 }; // as drawn while it was forming
    expect(await use('drawZones', { ids: ['kz:london:prev'] })).toEqual({ drawn: ['kz:london:prev'] });
    expect(drawings.map((d) => d.type).sort()).toEqual(['box', 'hray', 'orderblock']);
    expect(box().anchors[1].price).toBe(low);
    expect(await use('drawZones', { ids: ['kz:london:prev'] })).toMatchObject({ drawn: [], already_on_chart: ['kz:london:prev'] });
  });

  it('draw each zone by hand, one after another, in the browser', async () => {
    world();
    const shown = [];
    const cross = [];
    chart.drawings.setExternalDrag = (docs) => shown.push(docs);
    chart.renderer = { setExternalCrosshair: (time, price = null) => cross.push(time == null ? null : { time, price }) };
    let t = 0;
    vi.stubGlobal('performance', { now: () => (t += 100) });
    vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(cb, 0));
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['key:pdh', 'kz:london:prev'] })).toEqual({ drawn: ['key:pdh', 'kz:london:prev'] });
    expect(drawings.map((d) => d.type)).toEqual(['hray', 'box']);
    const boxFrames = shown.filter((docs) => docs?.[0]?.type === 'box' && docs[0].visible !== false);
    expect(boxFrames.length).toBeGreaterThan(2); // it grew
    expect(shown.filter((docs) => docs === null)).toHaveLength(2); // and each one came back as itself
    expect(shown.at(-1)).toBeNull();
    expect(cross.at(-1)).toBeNull();
    const pdh = drawings[0].anchors[0];
    expect(cross).toContainEqual({ time: pdh.time, price: pdh.price }); // the crosshair went to the PDH
  });

  it('draw nothing more on the next chart when the tab switches while a zone is being drawn', async () => {
    world();
    let now = { ...market, timeframe: '60' };
    chart.drawings.setExternalDrag = () => {};
    chart.renderer = { setExternalCrosshair: () => { now = { ...now, symbol: 'binance:BTCUSDT' }; } };
    let t = 0;
    vi.stubGlobal('performance', { now: () => (t += 100) });
    vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(cb, 0));
    const { call: use } = createToolbox({ getMarket: () => now });
    await use('readKeyLevels');
    await expect(use('drawZones', { ids: ['key:pdh', 'key:pdl'] })).rejects.toThrow('เปลี่ยนกราฟ');
    expect(drawings).toHaveLength(1);
  });

  /** A chart whose drawings show as they are drawn, with frames that come at once. */
  function animating(onCrosshair = () => {}) {
    chart.drawings.setExternalDrag = () => {};
    chart.renderer = { setExternalCrosshair: onCrosshair };
    let t = 0;
    vi.stubGlobal('performance', { now: () => (t += 100) });
    vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(cb, 0));
  }

  it('stop drawing when the user presses Stop', async () => {
    world();
    const stop = new AbortController();
    animating(() => stop.abort());
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }), signal: stop.signal });
    await use('readKeyLevels');
    await expect(use('drawZones', { ids: ['key:pdh', 'key:pdl', 'kz:london:prev'] })).rejects.toMatchObject({ name: 'AbortError' });
    expect(drawings).toHaveLength(1);
  });

  it('draw no more once the user cleared the AI zones meanwhile', async () => {
    world();
    animating(() => { drawings.length = 0; });
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['key:pdh', 'key:pdl'] })).toMatchObject({ drawn: ['key:pdh'], cleared_by_user: true });
    expect(drawings).toHaveLength(0);
  });

  it('draw at once, without waiting for frames, while the tab is in the background', async () => {
    world();
    let frames = 0;
    animating(() => { frames += 1; });
    vi.stubGlobal('document', { hidden: true });
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['key:pdh', 'key:pdl'] })).toEqual({ drawn: ['key:pdh', 'key:pdl'] });
    expect(frames).toBe(0);
  });

  it('keep the zones of a replay hidden on the chart it drew on, even after another chart became active', async () => {
    world();
    const original = chart;
    let lastShown;
    animating(() => {
      const other = { id: 'b', chart: { ...original, drawings: { ...original.drawings, setExternalDrag: () => {} } } };
      initAiTools({ active: other, cell: (id) => (id === 'main' ? { id, chart: original } : other) });
      original.replay.state = { active: true, cursorTime: NOW };
    });
    original.drawings.setExternalDrag = (docs) => { lastShown = docs; };
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['kz:london:prev'] })).toMatchObject({ drawn: ['kz:london:prev'], replay_started: true });
    expect(lastShown?.length).toBeGreaterThan(0);
    expect(lastShown.every((d) => d.visible === false)).toBe(true);
  });

  it('draw no more once a replay started meanwhile', async () => {
    world();
    animating(() => { chart.replay.state = { active: true, cursorTime: NOW }; });
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['key:pdh', 'key:pdl', 'kz:london:prev'] })).toMatchObject({ drawn: ['key:pdh'], stopped_for_replay: true });
    expect(drawings).toHaveLength(1);
  });

  it('say the zones are hidden, not that it stopped, when a replay starts during the last drawing', async () => {
    world();
    animating(() => { chart.replay.state = { active: true, cursorTime: NOW }; });
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    const out = await use('drawZones', { ids: ['key:pdh'] });
    expect(out).toMatchObject({ drawn: ['key:pdh'], replay_started: true });
    expect(out.stopped_for_replay).toBeUndefined();
  });

  it('stop drawing, without an error, when the chart it draws on is closed', async () => {
    world();
    let other = [];
    const second = { id: 'b', chart: { ...chart, drawings: { ...chart.drawings, add: (type, init) => { const d = { id: `e${other.length}`, type, ...init }; other.push(d); return d; }, all: () => other } } };
    let cells = { main: { id: 'main', chart }, b: second };
    let active = cells.main;
    initAiTools({ get active() { return active; }, cell: (id) => cells[id] });
    let afterClose = 0;
    animating((time) => { if (!cells.main) afterClose += time == null ? 0 : 1; active = second; cells = { b: second }; });
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['key:pdh', 'key:pdl'] })).toEqual({ drawn: ['key:pdh'], chart_closed: true });
    expect(drawings).toHaveLength(1);
    expect(other).toHaveLength(0);
    expect(afterClose).toBe(0); // the drawing stopped as the chart closed, not 600 ms later
  });

  it('keep drawing on the chart it started on, when another chart of the same market becomes active', async () => {
    world();
    let other = [];
    const second = {
      ...chart,
      drawings: { ...chart.drawings, add: (type, init) => { const d = { id: `e${other.length}`, type, ...init }; other.push(d); return d; }, all: () => other, removeMany: (ids) => { other = other.filter((d) => !ids.includes(d.id)); } },
    };
    const cells = { a: { id: 'a', chart }, b: { id: 'b', chart: second } };
    let active = cells.a;
    initAiTools({ get active() { return active; }, cell: (id) => cells[id] });
    animating(() => { active = cells.b; });
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['key:pdh', 'key:pdl'] })).toEqual({ drawn: ['key:pdh', 'key:pdl'] });
    expect(drawings).toHaveLength(2);
    expect(other).toHaveLength(0);
  });

  it('say the zone was cleared, when the user clears the only one while it is being drawn', async () => {
    world();
    animating(() => { drawings.length = 0; });
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['key:pdh'] })).toMatchObject({ drawn: ['key:pdh'], cleared_by_user: true });
  });

  it('end the question when the user presses Stop during the only drawing', async () => {
    world();
    const stop = new AbortController();
    animating(() => stop.abort());
    const seen = [];
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }), signal: stop.signal, onTool: (t) => seen.push(t) });
    await use('readKeyLevels');
    await expect(use('drawZones', { ids: ['key:pdh'] })).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen.at(-1).output).toBeUndefined(); // it never said the zone was drawn
  });

  it('end the question when it was stopped with a reason of its own', async () => {
    world();
    const stop = new AbortController();
    animating(() => stop.abort('closed the panel'));
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }), signal: stop.signal });
    await use('readKeyLevels');
    await expect(use('drawZones', { ids: ['key:pdh', 'key:pdl'] })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('end the question when Stop comes while any tool is fetching, not show it as done', async () => {
    world();
    const stop = new AbortController();
    const fetched = globalThis.fetch;
    vi.stubGlobal('fetch', async (...args) => { stop.abort(); return fetched(...args); });
    const seen = [];
    const { call: use } = createToolbox({ getMarket: () => market, signal: stop.signal, onTool: (t) => seen.push(t) });
    await expect(use('readKeyLevels')).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen.some((t) => t.output || t.error)).toBe(false);
  });

  it('end the question when Stop makes a tool fail with a reason of its own', async () => {
    world();
    const stop = new AbortController();
    vi.stubGlobal('fetch', async () => { stop.abort('closed the panel'); throw new Error('closed the panel'); });
    const { call: use } = createToolbox({ getMarket: () => market, signal: stop.signal });
    await expect(use('readKeyLevels')).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('end the question when it is stopped with a reason of its own while the AI answers', async () => {
    world();
    const stop = new AbortController();
    const fetched = globalThis.fetch;
    vi.stubGlobal('fetch', async (url, opts) => {
      if (String(url).includes('hyperliquid')) return fetched(url, opts);
      stop.abort('closed the panel'); // while waiting on the model
      throw opts.signal.reason;
    });
    await expect(ask('ทองเป็นไง', { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('end the question as stopped, not as a market change, when Stop and a switch come together', async () => {
    world();
    const stop = new AbortController();
    let now = { ...market, timeframe: '60' };
    animating(() => { stop.abort(); now = { ...now, symbol: 'binance:BTCUSDT' }; });
    const { call: use } = createToolbox({ getMarket: () => now, signal: stop.signal });
    await use('readKeyLevels');
    await expect(use('drawZones', { ids: ['key:pdh', 'key:pdl'] })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('run no tool once Stop was pressed', async () => {
    world();
    const stop = new AbortController();
    const { call: use } = createToolbox({ getMarket: () => market, signal: stop.signal });
    const { previous_day: day } = await use('readKeyLevels');
    stop.abort();
    await expect(use('drawLevel', { price: day.high.price, label: 'PDH' })).rejects.toMatchObject({ name: 'AbortError' });
    expect(drawings).toHaveLength(0);
  });

  it('keep the words of an Error given as the reason to stop', () => {
    const stop = new AbortController();
    stop.abort(new Error('closed'));
    expect(abortError(stop.signal)).toMatchObject({ name: 'AbortError', message: 'closed' });
  });

  it('end the question as stopped when Stop comes as the model times out', async () => {
    world();
    const stop = new AbortController();
    const fetched = globalThis.fetch;
    vi.stubGlobal('fetch', async (url, opts) => {
      if (String(url).includes('hyperliquid')) return fetched(url, opts);
      await new Promise((resolve) => { setTimeout(resolve, 30); }); // the 1 ms timeout has fired by now
      stop.abort();
      throw opts.signal.reason ?? new Error('aborted');
    });
    await expect(ask('ทองเป็นไง', { signal: stop.signal, timeoutMs: 1 })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('report the zones as drawn even when showing them being drawn fails', async () => {
    world();
    animating();
    chart.drawings.setExternalDrag = () => { throw new Error('seam'); };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe: '60' }) });
    await use('readKeyLevels');
    expect(await use('drawZones', { ids: ['key:pdh', 'key:pdl'] })).toEqual({ drawn: ['key:pdh', 'key:pdl'] });
    expect(drawings).toHaveLength(2);
    expect(warn).toHaveBeenCalled();
  });

  it('colour only killzones orange', () => {
    expect(inferZoneTone('London KZ')).toEqual(inferZoneTone('NY AM Killzone'));
    for (const label of ['PDH 3711.6', 'PWL 3600', 'NY Midnight Open 3650']) expect(inferZoneTone(label)).not.toEqual(inferZoneTone('London KZ'));
  });

  it('do nothing once a replay started', async () => {
    world();
    chart.replay.state = { active: true, cursorTime: NOW - 40 * MIN15 };
    expect((await createToolbox({ getMarket: () => market }).call('analyzeStructure')).error).toMatch('ระหว่าง Replay');
  });

  it('do not draw a zone of another timeframe that Vela would work out from the wrong candles', async () => {
    world();
    let timeframe = '15';
    const { call: use } = createToolbox({ getMarket: () => ({ ...market, timeframe }) });
    const { order_blocks: [{ id }] } = await use('analyzeStructure');
    timeframe = '240';
    expect(await use('drawZones', { ids: [id] })).toMatchObject({ drawn: [], not_drawn: [id] });
    expect(drawings).toEqual([]);
  });
});

describe('a switch to another market while the AI works', () => {
  const btc = { ...market, symbol: 'binance:BTCUSDT' };

  it('stops the tools: no zone of gold on the chart of bitcoin', async () => {
    world();
    let now = market;
    const { call: use } = createToolbox({ getMarket: () => now });
    const { order_blocks: [{ id }] } = await use('analyzeStructure');
    now = btc;
    await expect(use('drawZones', { ids: [id] })).rejects.toThrow('เปลี่ยนกราฟ');
    expect(drawings).toEqual([]);
  });

  it('stops a tool whose data arrives after the switch, before the AI sees it', async () => {
    world();
    let now = market;
    const fetchCandles = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (...args) => { now = btc; return fetchCandles(...args); }));
    const onTool = vi.fn();
    await expect(createToolbox({ getMarket: () => now, onTool }).call('readCandles')).rejects.toThrow('เปลี่ยนกราฟ');
    expect(onTool.mock.calls.some(([step]) => 'output' in step)).toBe(false);
  });

  it('does not pay for a second answer once the chart switched', async () => {
    const sent = world([{ text: 'แนวรับ 3,999.9' }]);
    let now = market;
    const fetchBoth = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (!String(url).includes('hyperliquid')) now = btc;
      return fetchBoth(url, init);
    }));
    await expect(askQuant({
      question: 'ทองเป็นอย่างไร', getMarket: () => now, config: { provider: 'gemini', models: {}, keys: { gemini: 'test' } },
    })).rejects.toThrow('เปลี่ยนกราฟ');
    expect(sent).toHaveLength(1);
  });

  it('does not ask the AI at all when the chart switched while the first price loaded', async () => {
    const sent = world();
    let now = market;
    const fetchBoth = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (String(url).includes('hyperliquid')) now = btc;
      return fetchBoth(url, init);
    }));
    await expect(askQuant({
      question: 'ทองเป็นอย่างไร', getMarket: () => now, config: { provider: 'gemini', models: {}, keys: { gemini: 'test' } },
    })).rejects.toThrow('เปลี่ยนกราฟ');
    expect(sent).toHaveLength(0);
  });

  it('stops a tool that fails after the switch, instead of handing its error to the AI', async () => {
    let now = market;
    vi.stubGlobal('fetch', vi.fn(async () => { now = btc; return new Response('[]'); }));
    await expect(createToolbox({ getMarket: () => now }).call('readCandles')).rejects.toThrow('เปลี่ยนกราฟ');
  });

  it('ends the question, also when the AI only writes its answer after the switch', async () => {
    world(call('readCandles'), [{ text: 'ทองยังเป็นขาขึ้น' }]);
    let now = market;
    const onTool = ({ output }) => { if (output) now = btc; };
    await expect(askQuant({
      question: 'ทองเป็นอย่างไร', getMarket: () => now, onTool, config: { provider: 'gemini', models: {}, keys: { gemini: 'test' } },
    })).rejects.toThrow('เปลี่ยนกราฟ');
  });
});

describe('a question', () => {
  it('reaches the AI, and the tools answer it', async () => {
    const sent = world(call('analyzeStructure'), [{ text: 'โครงสร้างเป็นขาขึ้น\n[[SUGGESTIONS: ก | ข | ค]]' }]);
    const steps = [];
    const answer = await ask('ตอนนี้เป็นอย่างไร', { onTool: (s) => steps.push(s) });
    expect(sent[0].contents.at(-1).parts[0].text).toBe('ตอนนี้เป็นอย่างไร');
    const prompt = sent[0].systemInstruction.parts[0].text;
    expect(prompt).toContain('ไม่กำหนด Entry, SL, TP');
    expect(prompt).toContain('big_picture');
    expect(prompt).toMatch(/ประโยคแรก.*ข้อสรุป/);
    expect(prompt).toContain('รวมไม่เกิน 6 บรรทัด');
    expect(prompt).toContain('ไม่เขียนราคาเดียวกันซ้ำ');
    expect(lastResults(sent[1])[0]).toMatchObject({ timeframe: '15' });
    expect(answer).toEqual({ text: 'โครงสร้างเป็นขาขึ้น', suggestions: ['ก', 'ข', 'ค'], removed: [] });
    expect(steps).toMatchObject([
      { id: 1, title: 'คำนวณโครงสร้าง', input: {} },
      { id: 1, title: expect.stringMatching(/^โครงสร้าง 15m จาก \d+ แท่ง$/), output: { timeframe: '15' } },
    ]);
    expect(steps[0]).not.toHaveProperty('output');
  });

  it('is asked again when the answer holds an unknown price', async () => {
    const sent = world(call('readCandles'), [{ text: 'แนวรับ 3,333.3' }], [{ text: 'ไม่พบแนวรับที่ชัดเจน' }]);
    expect(await ask('แนวรับ')).toMatchObject({ text: 'ไม่พบแนวรับที่ชัดเจน', removed: [] });
    expect(sent[2].contents.at(-1).parts[0].text).toContain('3,333.3');
    expect(sent[2].contents.at(-1).parts[0].text).toContain('ไม่ขอโทษ'); // the user never saw the first answer
  });

  it('never shows a price that is still unknown the second time', async () => {
    world(call('readCandles'), [{ text: 'แนวรับ 3,333.3' }], [{ text: 'แนวรับ 3,333.3 ครับ\n[[SUGGESTIONS: 3,333.3 แข็งไหม | ข]]' }]);
    expect(await ask('แนวรับ')).toEqual({ text: 'แนวรับ [ตัดออก] ครับ', suggestions: ['ข'], removed: ['3,333.3'] });
  });

  it('is checked even when the AI did not look at the chart', async () => {
    world([{ text: 'ทองอยู่ที่ 4,100' }], [{ text: 'ทองอยู่ที่ 4,100' }]);
    expect(await ask('ทองเท่าไหร่')).toMatchObject({ text: 'ทองอยู่ที่ [ตัดออก]', removed: ['4,100'] });
  });

  it('is not sent when no price can be read', async () => {
    const sent = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => { if (!String(url).includes('hyperliquid')) sent.push(url); return new Response('[]'); }));
    await expect(ask('x')).rejects.toThrow('อ่านราคา');
    expect(sent).toEqual([]);
  });

  it('may repeat a price of the user', async () => {
    world(call('readCandles'), [{ text: 'ยังไม่ถึง 3800' }]);
    expect(await ask('ถึง 3800 หรือยัง')).toMatchObject({ text: 'ยังไม่ถึง 3800', removed: [] });
  });

  it('cannot draw at a number that happens to be in the question', async () => {
    const sent = world(call('drawLevel', { price: 1, label: 'x' }), [{ text: 'ok' }]);
    await ask('อีก 1 แท่ง');
    expect(lastResults(sent[1])[0].error).toMatch(/not a price/);
    expect(drawings).toEqual([]);
  });

  it('stops when the AI keeps calling tools', async () => {
    world(...Array.from({ length: 20 }, () => call('readCandles')));
    await expect(ask('x')).rejects.toThrow('หลายรอบเกินไป');
  });

  it('needs a key', async () => {
    await expect(ask('x', { config: { provider: 'gemini', keys: {} } })).rejects.toThrow('API Key');
  });
});
