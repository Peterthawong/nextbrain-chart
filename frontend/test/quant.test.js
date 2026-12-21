import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_GROUP_ID, initAiTools } from '../src/aiTools.js';
import { askQuant } from '../src/quantAgent.js';
import { KnownPrices, TOOL_DEFS, createToolbox, withoutUnknown } from '../src/quantTools.js';

const MIN15 = 900_000;
const NOW = Date.UTC(2026, 11, 20, 12, 5); // the 12:00 candle is still forming
const market = { symbol: 'hyperliquid:xyz:GOLD', timeframe: '15', timeZone: 'Asia/Bangkok' };
const bar = (i) => {
  const mid = 3650 + 20 * Math.sin(i / 4) + 6 * Math.sin(i * 1.3);
  const next = 3650 + 20 * Math.sin((i + 1) / 4) + 6 * Math.sin((i + 1) * 1.3);
  const r = (x) => Math.round(x * 10) / 10;
  return { o: r(mid), h: r(Math.max(mid, next) + 1.5), l: r(Math.min(mid, next) - 1.5), c: r(next) };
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
  let groups = [];
  chart = {
    market, replay: { state: { active: false } }, getVisibleRange: () => ({ to: NOW }),
    drawings: {
      add: (type, init) => { const d = { id: `d${drawings.length}`, type, ...init }; drawings.push(d); return d; },
      all: () => drawings, update: () => {}, removeMany: (ids) => { drawings = drawings.filter((d) => !ids.includes(d.id)); }, bringToFront: () => {}, groups: () => groups, setGroups: (g) => { groups = g; },
    },
  };
  initAiTools({ active: { chart } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('prices in an answer', () => {
  const known = new KnownPrices();
  known.addExact(3640.5, 3656.5, 3700);
  known.addComputed(3661.28437);

  it.each([
    'ราคา 3,656.50 ใกล้ 3640.5', 'EMA 3,661.28 หรือ 3661.3', 'โซน 3640.5-3656.5', 'ราคา ๓๖๕๖.๕', 'ขึ้นไป 3700',
    'เมื่อ 20 ธ.ค. 2026 เวลา 19:00', 'ปี 2569', 'วันที่ 2026-12-20', 'RSI 55.3 และ ATR 12.4', 'ดู 150 แท่ง ขึ้น 2.5%', 'R:R 1:2',
  ])('accepts: %s', (answer) => expect(known.unknownIn(answer)).toEqual([]));

  it.each([
    ['แนวรับ 3,612.40', ['3,612.40']], ['ราคา 3657', ['3657']], ['ราคา 3656', ['3656']], ['EMA ราว 3661', ['3661']],
    ['โซน 3640.5-3651', ['3651']], ['เป้า ๓๙๙๙', ['3999']], ['3612.4 แล้ว 3612.4', ['3612.4']], ['ราคา 2026', ['2026']],
  ])('catches: %s', (answer, unknown) => expect(known.unknownIn(answer)).toEqual(unknown));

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
    const london = out.killzones.find((k) => k.name === 'London' && k.day === 'previous');
    expect(london).toMatchObject({ id: 'kz:london:prev', state: 'done', high: expect.any(Number) });
    expect(await use('drawZones', { ids: ['key:pdh', london.id] })).toEqual({ drawn: ['key:pdh', london.id] });
    expect(drawings.map((d) => d.type)).toEqual(['hline', 'box']);
    expect(drawings[0].anchors[0].price).toBe(out.previous_day.high.price);
    expect([out.previous_day.high.price, london.high, london.low].every((p) => known.has(p))).toBe(true);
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
    expect(drawings.map((d) => d.type).sort()).toEqual(['box', 'hline', 'orderblock']);
    expect(box().anchors[1].price).toBe(low);
    expect(await use('drawZones', { ids: ['kz:london:prev'] })).toMatchObject({ drawn: [], already_on_chart: ['kz:london:prev'] });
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

describe('a question', () => {
  it('reaches the AI, and the tools answer it', async () => {
    const sent = world(call('analyzeStructure'), [{ text: 'โครงสร้างเป็นขาขึ้น\n[[SUGGESTIONS: ก | ข | ค]]' }]);
    const steps = [];
    const answer = await ask('ตอนนี้เป็นอย่างไร', { onTool: (s) => steps.push(s) });
    expect(sent[0].contents.at(-1).parts[0].text).toBe('ตอนนี้เป็นอย่างไร');
    expect(sent[0].systemInstruction.parts[0].text).toContain('ไม่กำหนด Entry, SL, TP');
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
