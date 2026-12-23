/** What a map says, in words, written by code from what drawMap returned: no AI, no key, no quota. */

const price = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 10 });

const zoneLine = (i, now) => {
  const notes = [i.bottom <= now && now <= i.top && 'ราคาอยู่ในโซนนี้', i.state, i.candidate && 'ไม่มี BOS/CHoCH'].filter(Boolean).join(' · ');
  return `- ${i.what} ${price(i.bottom)}–${price(i.top)}${notes ? ` · ${notes}` : ''}`;
};
const line = (i, now) => (i.price != null ? `- ${i.what} ${price(i.price)} · ${i.state}` : zoneLine(i, now));
/** How far the near edge is from price, to read from price outwards. */
const distance = (i, now) => (i.price != null ? Math.abs(i.price - now) : Math.max(0, i.bottom - now, now - i.top));

/** @param {object} map the result of the drawMap tool */
export function mapSummary(map) {
  const now = map.price_now;
  const near = (side) => map.on_the_map.filter((i) => i.side === side).sort((a, b) => distance(a, now) - distance(b, now)).map((i) => line(i, now));
  const sweeps = map.on_the_map.filter((i) => i.swept_price != null)
    .map((i) => `- ${i.what} ที่ ${price(i.swept_price)} ไส้ถึง ${price(i.wick)} เวลา ${i.time}`);
  const block = (title, lines) => (lines.length ? `**${title}**\n${lines.join('\n')}` : '');
  const { trend, broke } = map.big_picture;
  return [
    `**ภาพใหญ่: ${trend}** · BOS/CHoCH ล่าสุด: ${map.latest_break} · ราคา ${price(now)}${map.price_now_candle === 'ยังไม่ปิด' ? ' (แท่งยังไม่ปิด)' : ''}`
      + (broke ? `\n${broke.was}เดิมจบแล้ว แท่งปิดเลย ${price(broke.holding.price)}` : ''),
    block('เหนือราคา (ใกล้ไปไกล)', near('เหนือราคา')),
    block('ใต้ราคา (ใกล้ไปไกล)', near('ใต้ราคา')),
    block('เพิ่งถูกกวาด', sweeps),
    'เป็นแผนที่ช่วยอ่านกราฟ ไม่ใช่สัญญาณซื้อขาย',
  ].filter(Boolean).join('\n\n');
}
