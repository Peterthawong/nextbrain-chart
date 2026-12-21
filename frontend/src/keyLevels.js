/**
 * Key levels and killzones, worked out from closed candles: yesterday's and last week's high and low, the New York
 * midnight open, and the ICT killzones of today and yesterday with their high and low. No AI and no guessing:
 * every price is a high, low or open of a candle.
 *
 * Killzones are New York wall-clock windows, so they move with US summer time.
 * A trading day starts at 17:00 New York for gold, indices and forex, and at 00:00 UTC for crypto.
 * Gold and indices count Monday to Friday only, as ICT does, even where they also trade at the weekend
 * (Hyperliquid): the day before Monday is Friday, and weekend prices make no level or killzone.
 */

export const KILLZONES = [
  { id: 'asia', name: 'Asia', from: 20 * 60, to: 24 * 60 },
  { id: 'london', name: 'London', from: 2 * 60, to: 5 * 60 },
  { id: 'nyam', name: 'NY AM', from: 8 * 60 + 30, to: 11 * 60 },
  { id: 'nqopen', name: 'NQ Open', from: 9 * 60 + 30, to: 11 * 60 + 30 }, // the cash open of the Nasdaq and its first two hours
  { id: 'nylunch', name: 'NY Lunch', from: 12 * 60, to: 13 * 60 },
  { id: 'nypm', name: 'NY PM', from: 13 * 60 + 30, to: 16 * 60 },
];
const DAY_START_NY = 17 * 60;
const DAY = 86_400_000;

/** 'ny17' for gold, indices and forex; 'utc0' for crypto. */
export function dayStartFor(symbol) {
  const s = String(symbol);
  return /^(binance:|hyperliquid:(?!xyz:))/i.test(s) || /^mt5:(BTC|ETH|SOL|XRP|BNB|DOGE|LTC)/i.test(s) ? 'utc0' : 'ny17';
}

const NY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
/** The New York calendar date ("2026-12-16") and minute of the day of an instant. */
function nyClock(ms) {
  const p = Object.fromEntries(NY.formatToParts(ms).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
const dateMs = (date) => Date.parse(`${date}T00:00:00Z`);
const addDays = (date, n) => new Date(dateMs(date) + n * DAY).toISOString().slice(0, 10);
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The instant of a New York wall-clock time. A time the spring clock change skips (02:00 on its Sunday) lands an hour later. */
function nyInstant(date, minutes) {
  let t = dateMs(date) + minutes * 60_000 + 5 * 3_600_000; // EST first, then correct
  for (let i = 0; i < 2; i += 1) {
    const c = nyClock(t);
    t -= ((dateMs(c.date) - dateMs(date)) / 60_000 + c.minutes - minutes) * 60_000;
  }
  return t;
}

function tradingDate(ms, dayStart) {
  if (dayStart === 'utc0') return utcDate(ms);
  const c = nyClock(ms);
  return c.minutes >= DAY_START_NY ? addDays(c.date, 1) : c.date;
}
const isWeekend = (date) => [0, 6].includes(new Date(dateMs(date)).getUTCDay());
const mondayOf = (date) => addDays(date, -((new Date(dateMs(date)).getUTCDay() + 6) % 7));

function extremes(list) {
  if (!list.length) return null;
  let hi = list[0];
  let lo = list[0];
  for (const c of list) {
    if (c.high > hi.high) hi = c;
    if (c.low < lo.low) lo = c;
  }
  return { high: hi.high, low: lo.low, high_time: hi.time, low_time: lo.time };
}

/** The latest group before `current` that has candles, as [key, candles]. */
function before(candles, keyOf, current) {
  const groups = new Map();
  for (const c of candles) {
    const key = keyOf(c.time);
    if (key < current) groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const key = [...groups.keys()].sort().at(-1);
  return key ? [key, groups.get(key)] : [null, []];
}

/**
 * @param {object} o
 * @param {Array<{time:number,open:number,high:number,low:number}>} o.hours closed 1h candles, two weeks or more
 * @param {Array<{time:number,open:number,high:number,low:number}>} o.quarters closed 15m candles, since Thursday 20:00 New York on a Monday
 * @param {number} o.until the instant the candles reach: the close of the newest one
 * @param {'ny17'|'utc0'} [o.dayStart]
 */
export function keyLevels({ hours: allHours, quarters: allQuarters, until, dayStart = 'ny17' }) {
  const counts = (c) => dayStart === 'utc0' || !isWeekend(tradingDate(c.time, dayStart));
  const hours = allHours.filter(counts);
  const quarters = allQuarters.filter(counts);
  const now = tradingDate(until - 1, dayStart);
  // At the weekend gold looks ahead to Monday: yesterday is Friday, last week the one that just closed.
  const weekend = dayStart !== 'utc0' && isWeekend(now);
  const today = weekend ? addDays(mondayOf(now), 7) : now;
  const [yesterday, dayCandles] = before(hours, (t) => tradingDate(t, dayStart), today);
  const [lastWeek, weekCandles] = before(hours, (t) => mondayOf(tradingDate(t, dayStart)), mondayOf(today));

  const midnight = nyInstant(nyClock(until - 1).date, 0);
  const first = !weekend && quarters.find((c) => c.time >= midnight && c.time < midnight + 15 * 60_000);

  const sessions = [];
  for (const [day, date] of [['previous', yesterday], [weekend ? 'next' : 'current', today]]) {
    if (!date || (dayStart !== 'utc0' && isWeekend(date))) continue;
    for (const kz of KILLZONES) {
      const nyDate = kz.from >= DAY_START_NY ? addDays(date, -1) : date;
      const from = nyInstant(nyDate, kz.from);
      const to = nyInstant(nyDate, kz.to);
      const state = until >= to ? 'done' : until > from ? 'forming' : 'upcoming';
      const range = state === 'upcoming' ? null : extremes(quarters.filter((c) => c.time >= from && c.time < to));
      sessions.push({ id: kz.id, name: kz.name, day, from, to, state, ...(range ?? {}) });
    }
  }

  return {
    day_start: dayStart,
    previous_day: yesterday ? { date: yesterday, ...extremes(dayCandles) } : null,
    previous_week: lastWeek ? { week_of: lastWeek, ...extremes(weekCandles) } : null,
    midnight_open: first ? { time: first.time, price: first.open } : null,
    sessions,
  };
}
