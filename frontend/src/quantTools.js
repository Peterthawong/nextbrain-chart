/**
 * What the owner's Quant can do on the chart, and the check on what it says.
 * The model never supplies a price of its own: candles, indicators and SMC zones come from code, a zone is drawn
 * by the id the engine gave it, and every price in a drawing, a watch or the final answer must be one of those
 * the tools returned in this conversation or the user typed. It has no tool for entries, stops or targets.
 */
import {
  AI_INDICATOR_TYPES, activeCell, addIndicator, cellOpen, addZone, animateAiDrawing, clearAiDrawings, clearAiIndicators, getCandles, getIndicators, isReplaying, listAiDrawings, proposeWatch, refuseDuringReplay,
} from './aiTools.js';
import { closedCandles } from './localAlerts.js';
import { tfToMs } from './marketData.js';
import { bigPicture } from './bigPicture.js';
import { MAP_CANDLES, SWEEP_AGE, chartMap, isOldMap } from './chartMap.js';
import { dayStartFor, keyLevels } from './keyLevels.js';
import { analyzeCandles, toDrawing } from './smcEngine.js';

const TIMEFRAMES = ['1', '5', '15', '30', '60', '240', '1D', '1W'];
const INTRADAY = TIMEFRAMES.slice(0, 6); // key levels show on these
const SHORT = TIMEFRAMES.slice(0, 5); // killzones: on a 4h chart one would be a sliver of a candle
const ENGINE_CANDLES = 300;
const RECENT = { structure: 6, fvgs: 8, order_blocks: 8, liquidity_sweeps: 6 };
const ID_PREFIX = { structure: 'st', fvgs: 'fvg', order_blocks: 'ob', liquidity_sweeps: 'sw' };
// The tools speak the trader's language, so the answer does not have to translate (and leak "partial" or "forming").
const DIRECTION = { bullish: 'ขาขึ้น', bearish: 'ขาลง' };
const TREND = { up: 'ขาขึ้น', down: 'ขาลง', mixed: 'ยังไม่ชัด' };
const ZONE_STATE = { unmitigated: 'ยังไม่ถูกทดสอบ', partial: 'ถูกทดสอบบางส่วน', mitigated: 'ถูกทดสอบแล้ว' };
const KZ_STATE = { done: 'จบแล้ว', forming: 'ยังไม่จบ', upcoming: 'ยังไม่ถึง' };
const KZ_DAY = { previous: 'วันเทรดก่อน', current: 'วันนี้', next: 'วันเทรดถัดไป' };
const CONDITIONS = ['crosses_above', 'crosses_below', 'enters_zone', 'close_above', 'close_below'];

const object = (properties, required = []) => ({ type: 'object', properties, required });
const text = (description, options) => ({ type: 'string', description, ...(options ? { enum: options } : {}) });
const number = (description) => ({ type: 'number', description });
const timeframe = text('Timeframe. Omit for the one on the chart.', TIMEFRAMES);

export const TOOL_DEFS = [
  {
    name: 'analyzeStructure',
    description: 'Market structure of the chart from the SMC engine: big_picture (major swing highs and lows: trend, HH/HL/LH/LL/EQH/EQL, holding = the swing that holds the trend, broke = a close beyond it before a new swing confirmed, and the untouched swings price would have to cross to change the view), latest_break (direction of the latest BOS/CHoCH), BOS/CHoCH, FVG, order blocks, liquidity sweeps, swings. Every item has an id. Use this for any question about structure, direction, zones, support or resistance. Closed candles only.',
    parameters: object({ timeframe }),
  },
  {
    name: 'readKeyLevels',
    description: 'Key levels and ICT killzones from closed candles: previous day and previous week high and low, the New York midnight open, and the killzones Asia, London, NY AM, NQ Open, NY Lunch and NY PM of today (or, at the weekend for gold, indices and forex, next Monday) and the previous trading day, each จบแล้ว (done), ยังไม่จบ (forming) or ยังไม่ถึง (upcoming), with the high and low it made. Use this for PDH/PDL, PWH/PWL, session highs and lows and killzones.',
    parameters: object({}),
  },
  {
    name: 'drawMap',
    description: 'Draw the whole map of the chart in one go and return what is on it: on each side of price the nearest order blocks and FVGs not yet used up (state tells how much price already took), the nearest breaker and iFVG (a broken order block or gap that now works the other way round), the liquidity still resting (BSL/SSL, EQH/EQL), the latest BSL and SSL sweep, plus big_picture and latest_break as in analyzeStructure. Code picks the items and replaces the previous map. Use it when the user asks for a map, or to mark up or draw structure, zones or liquidity in general. No other tool is needed with it.',
    parameters: object({}),
  },
  {
    name: 'drawZones',
    description: 'Draw items from analyzeStructure or readKeyLevels on the chart, by id. Pick the few that matter for the question.',
    parameters: object({ ids: { type: 'array', items: { type: 'string' }, description: 'Ids such as "ob3", "15:fvg2", "key:pdh" or "kz:london", exactly as the tools returned them. At most 6.' } }, ['ids']),
  },
  {
    name: 'drawLevel',
    description: 'Draw one horizontal line at a price that a tool returned or the user typed.',
    parameters: object({ price: number('The exact price.'), label: text('Short label, at most 18 characters.') }, ['price', 'label']),
  },
  {
    name: 'readCandles',
    description: 'Read open, high, low, close and volume of recent candles, oldest first. The last one may still be forming.',
    parameters: object({ timeframe, limit: number('10 to 120 candles. Default 40.') }),
  },
  {
    name: 'readIndicators',
    description: 'Read EMA, RSI, ATR, volume or volume profile (vpvr) values computed from the candles.',
    parameters: object({
      timeframe,
      indicators: {
        type: 'array', description: 'Default: EMA 20, RSI 14, ATR 14, volume.',
        items: object({ type: text('Indicator', [...AI_INDICATOR_TYPES]), length: number('Period for ema, rsi, atr.') }, ['type']),
      },
    }),
  },
  {
    name: 'showIndicator',
    description: 'Show an indicator on the chart, only when the user asks to see it.',
    parameters: object({ type: text('Indicator', [...AI_INDICATOR_TYPES]), length: number('Period for ema, rsi, atr.') }, ['type']),
  },
  {
    name: 'clearMine',
    description: 'Remove what the assistant put on the chart. Never touches the drawings or indicators of the user.',
    parameters: object({ what: text('What to remove', ['drawings', 'indicators']) }, ['what']),
  },
  {
    name: 'proposeWatch',
    description: 'Show the user a card to start a price alert. Only when the user wants to be alerted. Nothing starts until they press it.',
    parameters: object({
      condition: text('When to alert', CONDITIONS),
      price: number('Price, for every condition except enters_zone.'),
      zone_low: number('Lower edge, for enters_zone.'),
      zone_high: number('Upper edge, for enters_zone.'),
      label: text('Short label.'),
    }, ['condition', 'label']),
  },
];

/** "2026-12-20 19:00" on the clock of the chart: what the user reads on the time axis. */
export function clockTime(ms, timeZone = 'UTC') {
  return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(ms);
}

const THAI_DIGITS = /[๐-๙]/g;
const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
const MONTH = 'ม\\.ค\\.|ก\\.พ\\.|มี\\.ค\\.|เม\\.ย\\.|พ\\.ค\\.|มิ\\.ย\\.|ก\\.ค\\.|ส\\.ค\\.|ก\\.ย\\.|ต\\.ค\\.|พ\\.ย\\.|ธ\\.ค\\.|คม|ยน|พันธ์|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*';
const YEAR_BEFORE = new RegExp(`(?:ปี|[พค]\\.?\\s?ศ\\.?|${MONTH}|(?<!\\d)\\d{1,2}[/-])\\s*$`);
const isYear = (n, before, after) => Number.isInteger(n) && ((n >= 2000 && n <= 2100) || (n >= 2543 && n <= 2643))
  && (YEAR_BEFORE.test(before) || /^-\d{2}(?!\d)/.test(after));

const tfName = (tf) => ({ 60: '1h', 240: '4h' }[tf] ?? (/^\d+$/.test(tf) ? `${tf}m` : tf));

/** The prices this conversation may use. */
export class KnownPrices {
  #exact = new Set();
  #computed = [];
  #low = Infinity;
  #high = -Infinity;

  /** Prices of the market: must be quoted to the digit. */
  addExact(...values) {
    for (const v of values) {
      if (!Number.isFinite(v)) continue;
      this.#exact.add(v);
      this.#low = Math.min(this.#low, v);
      this.#high = Math.max(this.#high, v);
    }
  }

  /** Averages and the like have endless digits: the answer may round them, down to a whole number (3661 for 3661.28). */
  addComputed(...values) { this.#computed.push(...values.filter(Number.isFinite)); }

  /** What was written earlier may be repeated, if it can be a price here: not the 4 of "H4". Add a market price first. */
  addText(words) { for (const { value } of this.#numbers(words)) if (this.#plausible(value)) this.#exact.add(value); }

  #plausible(value) { return value >= this.#low / 2 && value <= this.#high * 2; }

  has(value, decimals = 10) {
    return this.#exact.has(value)
      || (this.#computed.some((v) => Math.abs(v - value) <= 0.5 * 10 ** -decimals + 1e-9));
  }

  /** Numbers in an answer that read like a price of this market but that nobody supplied, as written. */
  unknownIn(answer) {
    if (this.#high < this.#low) return []; // no price was read, so there is nothing to compare with
    const found = this.#numbers(answer).filter(({ value, written, before, after }) => {
      if (!this.#plausible(value)) return false;
      if (/^\s*(%|เปอร์เซ็นต์)/.test(after) || /:$/.test(before) || /^:\d/.test(after)) return false; // share, clock
      const decimals = written.split('.')[1]?.length ?? 0;
      if (this.#high < 100 && decimals < 3) return false; // next to 1.08, "1.5" or "2" is a ratio or a count
      return !isYear(value, before, after) && !this.has(value, decimals);
    });
    return [...new Set(found.map(({ written }) => written))];
  }

  #numbers(words) {
    const plain = String(words ?? '').replace(THAI_DIGITS, (d) => d.charCodeAt(0) - 0x0e50);
    return [...plain.matchAll(NUMBER)].map((m) => ({
      written: m[0], value: Number(m[0].replaceAll(',', '')),
      before: plain.slice(Math.max(0, m.index - 12), m.index), after: plain.slice(m.index + m[0].length, m.index + m[0].length + 14),
    }));
  }
}

/** Put a mark in place of prices nobody supplied. */
export function withoutUnknown(answer, unknown) {
  const mark = '[ตัดออก]';
  return [...unknown].sort((a, b) => b.length - a.length).reduce((out, written) => {
    const literal = written.replace(/[.]/g, '\\.');
    return out.replace(new RegExp(`(?<![\\d.,])${literal}(?![\\d]|[.,]\\d)`, 'g'), mark);
  }, String(answer).replace(THAI_DIGITS, (d) => d.charCodeAt(0) - 0x0e50));
}

const TITLES = {
  analyzeStructure: 'คำนวณโครงสร้าง', drawMap: 'วาดแผนที่', readKeyLevels: 'หาระดับสำคัญ', drawZones: 'วาดโซน', drawLevel: 'ตีเส้น', readCandles: 'อ่านราคา',
  readIndicators: 'อ่านอินดิเคเตอร์', showIndicator: 'เปิดอินดิเคเตอร์', clearMine: 'ลบสิ่งที่ AI ใส่', proposeWatch: 'เตรียมแจ้งเตือน',
};

export const MARKET_CHANGED = 'คุณเปลี่ยนกราฟระหว่างที่ AI ทำงาน คำตอบนี้จึงยกเลิก ถามใหม่บนกราฟนี้ได้เลยครับ';

/** Throws once the chart shows another market than when the question began: its prices and zones belong to that one. */
export function sameMarket(getMarket, symbol) {
  if (getMarket().symbol !== symbol) throw Object.assign(new Error(MARKET_CHANGED), { name: 'MarketChanged' });
}

/** Stop always ends the question, whatever reason it was given: an AbortError. */
export function abortError(signal) {
  const reason = signal?.reason;
  return reason?.name === 'AbortError' ? reason : Object.assign(new Error(typeof reason === 'string' ? reason : reason?.message || 'Aborted'), { name: 'AbortError' });
}

/**
 * The tools of one question, on the market the chart shows when they are made.
 * @param {() => {symbol:string, timeframe:string, timeZone:string}} opts.getMarket the chart as it is now
 * @param {AbortSignal} [opts.signal] the user's Stop: drawing, which takes time, ends at once
 * @param {(call:{id:number, title:string, input:object, output?:object, error?:string})=>void} [opts.onTool]
 *   called twice per use: when it starts, and with its output or error when it ends
 */
export function createToolbox({ getMarket, onTool, signal, known = new KnownPrices() }) {
  const { symbol } = getMarket();
  const stopped = () => abortError(signal);
  const zones = new Map(); // id -> drawing, from the latest analysis of each timeframe
  let calls = 0;
  let title = ''; // of the use in progress; the model's calls run one after the other
  const note = (label) => { title = label; };
  const when = (ms) => clockTime(ms, getMarket().timeZone);
  const chosen = (tf) => {
    if (tf != null && !TIMEFRAMES.includes(String(tf))) throw new Error(`timeframe must be one of ${TIMEFRAMES.join(', ')}`);
    return String(tf ?? getMarket().timeframe);
  };
  const mustKnow = (price) => {
    if (!known.has(price)) throw new Error(`${price} is not a price that a tool returned or the user typed. Read the candles or the structure first.`);
    return price;
  };

  const step = (s) => { known.addExact(s.price); return { price: s.price, time: when(s.time) }; };
  const bigFacts = (big) => ({
    trend: TREND[big.trend], sequence: big.sequence,
    ...(big.holding ? { holding: step(big.holding) } : {}),
    ...(big.broke ? { broke: { was: TREND[big.broke.was], holding: step(big.broke.holding), closed_beyond_at: when(big.broke.closed_at) } } : {}),
    highs_above: big.highs_above.map(step), lows_below: big.lows_below.map(step),
  });

  /** Draw zones by id, one after another. Resolves to what happened and the words for the user when it was cut short. */
  async function drawByIds(wanted, { replaceMap = false } = {}) {
    const tf = String(getMarket().timeframe);
    const cell = activeCell() ?? undefined; // the chart asked about, even if the user clicks another one meanwhile
    const on = { cell };
    const drawn = [];
    let cursor = null; // where the crosshair stopped: the next drawing starts from there
    const already = [];
    const otherTimeframe = [];
    const mine = [];
    let why = null; // why it stopped early
    // Drawing takes time now: Stop, a replay, a cleared chart or another market may come between two drawings.
    const interrupted = () => {
      if (signal?.aborted) throw stopped(); // Stop first, as in call(): the user meant to stop
      sameMarket(getMarket, symbol);
      if (!cellOpen(cell)) return 'closed';
      if (isReplaying(cell)) return 'replay';
      const onChart = new Set(listAiDrawings(on).map((d) => d.id));
      return mine.some((d) => !onChart.has(d)) ? 'cleared' : null;
    };
    why = interrupted();
    if (!why && replaceMap) clearAiDrawings(listAiDrawings(on).filter((d) => isOldMap(d, tf)).map((d) => d.id), on);
    if (!why) for (const id of wanted) {
      why = interrupted();
      if (why) break;
      const { tf: from, drawing } = zones.get(id);
      // Vela works FVGs and order blocks out from the candles on screen, so they only fit their own timeframe.
      if (from !== tf && !drawing.anchors.every((a) => Number.isFinite(a.price))) { otherTimeframe.push(id); continue; }
      if (!from && !drawing.showOn.includes(tf)) { otherTimeframe.push(id); continue; }
      const earlier = listAiDrawings(on).filter((d) => d.type === drawing.type && d.label === drawing.label && d.anchors?.[0]?.time === drawing.anchors[0].time);
      const same = (d) => drawing.anchors.every((a, i) => (a.time == null || d.anchors?.[i]?.time === a.time) && (a.price == null || d.anchors?.[i]?.price === a.price));
      const killzone = !from && drawing.type === 'box';
      if (earlier.some(same) || (earlier.length && !killzone)) { already.push(id); continue; }
      if (earlier.length) clearAiDrawings(earlier.map((d) => d.id), on); // a killzone that grew since: replace it
      const added = addZone({ ...drawing, showOn: from ? [...new Set([from, tf])] : drawing.showOn, cell });
      mine.push(added.id);
      drawn.push(id);
      cursor = (await animateAiDrawing(added.id, { from: cursor, cell, stop: () => Boolean(signal?.aborted) || getMarket().symbol !== symbol || !cellOpen(cell) })) ?? cursor;
    }
    if (!why) { // during the last drawing: nothing was left out
      why = interrupted();
      if (why === 'replay') why = 'replay_after';
    }
    const cut = {
      cleared: 'หยุดวาด เพราะผู้ใช้ล้างโซน', replay: 'หยุดวาด เพราะเริ่ม Replay', replay_after: 'วาดครบ แต่ซ่อนไว้ระหว่าง Replay', closed: 'กราฟที่วาดถูกปิดไปแล้ว',
    }[why];
    const facts = {
      drawn,
      ...(why === 'cleared' ? { cleared_by_user: true } : {}),
      ...(why === 'replay' ? { stopped_for_replay: true } : {}),
      ...(why === 'replay_after' ? { replay_started: true } : {}),
      ...(why === 'closed' ? { chart_closed: true } : {}),
      ...(already.length ? { already_on_chart: already } : {}),
      ...(otherTimeframe.length ? { not_drawn: otherTimeframe, why: `These belong to another timeframe, or killzones on a chart above 1h. The chart shows ${tf}.` } : {}),
    };
    return { facts, cut, already };
  }
  const run = {
    async analyzeStructure({ timeframe: asked }) {
      const tf = chosen(asked);
      const candles = await getCandles({ timeframe: tf, limit: ENGINE_CANDLES });
      const closed = closedCandles(candles, tf);
      if (closed.length < 20) throw new Error('Not enough closed candles');
      const result = analyzeCandles(closed, { timeframe: tf });
      const price = candles.at(-1).close;
      known.addExact(price, result.last_close);
      const out = {
        timeframe: tf, price_now: price, price_now_candle: closed.length < candles.length ? 'ยังไม่ปิด' : 'ปิดแล้ว',
        big_picture: bigFacts(bigPicture(closed)),
        latest_break: DIRECTION[result.bias] ?? 'ยังไม่มี',
        last_closed: { time: when(closed.at(-1).time), close: result.last_close },
        counts: result.summary,
        swings: result.swings.slice(-8).map((s) => { known.addExact(s.price); return { type: s.type === 'high' ? 'ยอด' : 'ก้น', time: when(s.time), price: s.price }; }),
      };
      for (const key of [...zones.keys()]) if (zones.get(key).tf === tf) zones.delete(key);
      for (const [kind, most] of Object.entries(RECENT)) {
        out[kind] = result[kind].slice(-most).map((item, i) => {
          const id = `${tf}:${ID_PREFIX[kind]}${i + 1}`;
          zones.set(id, { tf, drawing: toDrawing(kind, item, { timeframe: tf }) });
          const fact = { id, direction: DIRECTION[item.direction] ?? item.direction, time: when(item.time) };
          if (kind === 'structure') Object.assign(fact, { type: item.type, broken_price: item.price, close: item.close });
          else if (kind === 'liquidity_sweeps') Object.assign(fact, { side: item.side, swept_price: item.swing_price, wick: item.price, close: item.close });
          else Object.assign(fact, { top: item.top, bottom: item.bottom, state: ZONE_STATE[item.mitigation_status] ?? item.mitigation_status, ...(item.inverted ? { inverted: true } : {}) });
          known.addExact(item.price, item.close, item.swing_price, item.top, item.bottom);
          return fact;
        });
      }
      note(`โครงสร้าง ${tfName(tf)} จาก ${closed.length} แท่ง`);
      return out;
    },

    async readKeyLevels() {
      const dayStart = dayStartFor(getMarket().symbol); // before the wait: the chart may move on meanwhile
      const [hours, quarters] = await Promise.all([
        getCandles({ timeframe: '60', limit: 400 }).then((c) => closedCandles(c, '60')),
        getCandles({ timeframe: '15', limit: 600 }).then((c) => closedCandles(c, '15')),
      ]);
      if (!quarters.length || !hours.length) throw new Error('No candles');
      const until = quarters.at(-1).time + tfToMs('15');
      const found = keyLevels({ hours, quarters, until, dayStart });
      for (const key of [...zones.keys()]) if (/^(key|kz):/.test(key)) zones.delete(key);
      const keep = (id, drawing, ...prices) => { known.addExact(...prices); zones.set(id, { tf: null, drawing }); };
      const level = (id, name, price, time) => {
        keep(id, { type: 'hray', label: `${name} ${price}`, anchors: [{ time, price }], showOn: INTRADAY }, price);
        return { id, price, time: when(time) };
      };
      const range = (r, high, low) => r && { high: level(high[0], high[1], r.high, r.high_time), low: level(low[0], low[1], r.low, r.low_time) };
      const day = found.previous_day;
      const out = {
        day_start: found.day_start === 'utc0' ? '00:00 UTC' : '17:00 New York',
        previous_day: day && { date: day.date, ...range(day, ['key:pdh', 'PDH'], ['key:pdl', 'PDL']) },
        previous_week: range(found.previous_week, ['key:pwh', 'PWH'], ['key:pwl', 'PWL']),
        midnight_open: found.midnight_open && level('key:mo', 'NY Midnight Open', found.midnight_open.price, found.midnight_open.time),
        killzones: found.sessions.map((k) => {
          const id = `kz:${k.id}${k.day === 'previous' ? ':prev' : ''}`;
          const made = k.high != null;
          if (made) keep(id, { type: 'box', label: `${k.name} KZ`, anchors: [{ time: k.from, price: k.high }, { time: Math.min(k.to, until), price: k.low }], showOn: SHORT }, k.high, k.low);
          return { ...(made ? { id } : {}), name: k.name, day: KZ_DAY[k.day] ?? k.day, from: when(k.from), to: when(k.to), state: KZ_STATE[k.state] ?? k.state, ...(made ? { high: k.high, low: k.low } : {}) };
        }),
      };
      note('ระดับสำคัญและ Killzone');
      return out;
    },

    async drawZones({ ids }) {
      const tf = String(getMarket().timeframe);
      const wanted = [...new Set([].concat(ids ?? []).map((id) => (String(id).includes(':') ? String(id) : `${tf}:${id}`)))].slice(0, 6);
      const missing = wanted.filter((id) => !zones.has(id));
      if (!wanted.length || missing.length) throw new Error(`Unknown ids: ${missing.join(', ') || 'none given'}. Call analyzeStructure first and use its ids.`);
      const { facts, cut, already } = await drawByIds(wanted);
      note(cut ?? (facts.drawn.length || !already.length ? `วาด ${facts.drawn.length} โซนบนกราฟ` : 'โซนนี้อยู่บนกราฟแล้ว'));
      return facts;
    },

    async drawMap() {
      const tf = chosen();
      const candles = await getCandles({ timeframe: tf, limit: MAP_CANDLES });
      if (chosen() !== tf) throw new Error('The user changed the timeframe meanwhile. Call drawMap again.');
      const closed = closedCandles(candles, tf).length;
      if (closed < 20) throw new Error('Not enough closed candles');
      const map = chartMap(candles, closed, tf);
      known.addExact(map.price);
      for (const id of [...zones.keys()]) if (id.startsWith('map:')) zones.delete(id);
      const items = map.items.map(({ id, what, side, zone, percent, candidate, breaker, sweep, price, time, drawing }) => {
        zones.set(id, { tf, drawing });
        known.addExact(price, zone?.top, zone?.bottom, sweep?.swing_price, sweep?.price, sweep?.close);
        return {
          id, what, ...(sweep ? {} : { side: side === 'above' ? 'เหนือราคา' : 'ใต้ราคา' }), // price may since have passed a swept level
          ...(zone ? { top: zone.top, bottom: zone.bottom, time: when(zone.time) } : {}),
          ...(zone && !breaker ? { state: percent ? `ถูกแตะไปแล้ว ${percent}%` : ZONE_STATE.unmitigated } : {}),
          ...(candidate ? { candidate: 'ยังไม่ใช่ OB เต็มตัว: แรงที่ออกจากโซนไม่ได้ทำ BOS/CHoCH' } : {}),
          ...(breaker ? { broken_at: when(breaker.broken_time), state: breaker.confirmed ? 'ยืนยันแล้ว' : `รอยืนยัน: ${[!breaker.structure && 'ยังไม่มี BOS/CHoCH ประกอบ', !breaker.retested && 'ยังไม่กลับมาทดสอบแล้วถูกปฏิเสธ'].filter(Boolean).join(' และ')}` } : {}),
          ...(sweep ? { swept_price: sweep.swing_price, wick: sweep.price, close: sweep.close, time: when(sweep.time) } : {}),
          ...(price != null ? { price, time: when(time), state: 'ยังไม่ถูกกวาด' } : {}),
        };
      });
      const { facts, cut } = await drawByIds(items.map((i) => i.id), { replaceMap: true });
      note(cut ?? `แผนที่ ${tfName(tf)} ${facts.drawn.length} จุด`);
      const has = (side, test) => map.items.some((i) => i.side === side && test(i));
      const none = [];
      for (const [side, name] of [['above', 'เหนือราคา'], ['below', 'ใต้ราคา']]) {
        if (!has(side, (i) => i.zone && !i.breaker)) none.push(`ไม่มี OB หรือ FVG ที่ยังใช้ไม่หมด${name}`);
        if (!has(side, (i) => i.price != null)) none.push(`ไม่มียอดหรือก้นที่ยังไม่ถูกแตะ${name}`);
        if (!has(side, (i) => i.sweep)) none.push(`ไม่มี ${side === 'above' ? 'BSL' : 'SSL'} Sweep ใน ${SWEEP_AGE} แท่งล่าสุด`);
      }
      return {
        timeframe: tf, price_now: map.price, price_now_candle: closed < candles.length ? 'ยังไม่ปิด' : 'ปิดแล้ว',
        big_picture: bigFacts(map.big), latest_break: DIRECTION[map.latest_break] ?? 'ยังไม่มี',
        on_the_map: items, ...(none.length ? { not_found: none } : {}), ...facts,
      };
    },

    drawLevel({ price, label }) {
      addZone({ type: 'hline', label: String(label ?? '').slice(0, 18), anchors: [{ price: mustKnow(Number(price)) }], showOn: [String(getMarket().timeframe)] });
      note(`ตีเส้นที่ ${price}`);
      return { drawn: price };
    },

    async readCandles({ timeframe: asked, limit }) {
      const tf = chosen(asked);
      const candles = await getCandles({ timeframe: tf, limit: Math.max(10, Math.min(120, Math.round(Number(limit) || 40))) });
      if (!candles.length) throw new Error('No candles');
      for (const c of candles) known.addExact(c.open, c.high, c.low, c.close);
      const forming = closedCandles(candles, tf).length < candles.length;
      note(`อ่านราคา ${tfName(tf)} ${candles.length} แท่ง`);
      return {
        timeframe: tf, columns: ['time', 'open', 'high', 'low', 'close', 'volume'],
        candles: candles.map((c) => [when(c.time), c.open, c.high, c.low, c.close, c.volume]),
        last_candle: forming ? `still forming, closes ${when(candles.at(-1).time + tfToMs(tf))}` : 'closed',
      };
    },

    async readIndicators({ timeframe: asked, indicators }) {
      const tf = chosen(asked);
      const { results, lastClose, warnings } = await getIndicators({ timeframe: tf, indicators });
      known.addExact(lastClose);
      for (const r of results) {
        if (r.type === 'ema') known.addComputed(r.value, r.prev);
        if (r.type === 'atr') known.addComputed(r.value, r.prev);
        if (r.type === 'vpvr') known.addComputed(r.poc, r.vah, r.val, r.range?.low, r.range?.high);
      }
      note(`อ่านอินดิเคเตอร์ ${tfName(tf)}: ${results.map((r) => r.type.toUpperCase() + (r.length ?? '')).join(', ')}`);
      return { timeframe: tf, last_price: lastClose, results: results.map(({ nativeType, stopDistance, ...r }) => r), warnings };
    },

    showIndicator({ type, length }) {
      const { indicator } = addIndicator({ type, length });
      note(`เปิด ${indicator.title}`);
      return { shown: indicator.title };
    },

    clearMine({ what }) {
      const { removed } = what === 'indicators' ? clearAiIndicators() : clearAiDrawings();
      note(`ลบ${what === 'indicators' ? 'อินดิเคเตอร์' : 'โซน'}ที่ AI ใส่ ${removed.length} รายการ`);
      return { removed: removed.length };
    },

    proposeWatch({ condition, price, zone_low: low, zone_high: high, label }) {
      const zone = condition === 'enters_zone';
      proposeWatch({ condition, price: zone ? [mustKnow(Number(low)), mustKnow(Number(high))] : mustKnow(Number(price)), label: String(label ?? '').slice(0, 40) });
      note('เตรียมการ์ดแจ้งเตือนให้กดเริ่มเอง');
      return { shown: 'A card waits for the user to press Start watching.' };
    },
  };

  return {
    known,
    /** Throws only when the market changed (see sameMarket); any other error goes back to the model to correct itself. */
    async call(name, args) {
      sameMarket(getMarket, symbol);
      const input = args && typeof args === 'object' ? args : {};
      const id = calls += 1;
      title = TITLES[name] ?? 'เครื่องมือที่ไม่รู้จัก';
      onTool?.({ id, title, input });
      try {
        if (!Object.hasOwn(run, name)) throw new Error(`Unknown tool: ${name}`);
        if (signal?.aborted) throw stopped(); // Stop came between two tools: run no more
        refuseDuringReplay(); // one may have started since the question
        const output = await run[name](input);
        if (signal?.aborted) throw stopped(); // pressed while the tool ran: it must not show as done
        sameMarket(getMarket, symbol); // the data came back while the chart moved on: the AI must not get it
        onTool?.({ id, title, input, output });
        return output;
      } catch (err) {
        if (err?.name === 'MarketChanged' || err?.name === 'AbortError') throw err; // both end the question
        if (signal?.aborted) throw stopped();
        sameMarket(getMarket, symbol); // a failure after the switch: stop rather than let the AI try again
        const error = err?.message || String(err);
        onTool?.({ id, title, input, error });
        return { error };
      }
    },
  };
}
