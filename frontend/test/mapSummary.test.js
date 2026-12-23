import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasBackend } from '../src/freeQuota.js';
import { mapSummary } from '../src/mapSummary.js';

const map = {
  price_now: 3589.7, price_now_candle: 'ยังไม่ปิด', latest_break: 'ขาขึ้น', big_picture: { trend: 'ขาลง' },
  on_the_map: [
    { what: 'BSL', side: 'เหนือราคา', price: 3610.5, state: 'ยังไม่ถูกกวาด' },
    { what: 'Bearish FVG', side: 'เหนือราคา', top: 3597.5, bottom: 3588.3, state: 'ถูกแตะไปแล้ว 15%' },
    { what: 'Bullish OB', side: 'ใต้ราคา', top: 3582, bottom: 3579.2, state: 'ยังไม่ถูกทดสอบ', candidate: 'x' },
    { what: 'SSL Sweep', swept_price: 3576.7, wick: 3571, time: '2026-12-23 22:30' },
  ],
};

describe('the map in words, without AI', () => {
  it('lists each side from price outwards, with the state of every zone', () => {
    const text = mapSummary(map);
    expect(text).toContain('ภาพใหญ่: ขาลง');
    expect(text).toContain('แท่งยังไม่ปิด');
    expect(text.indexOf('- Bearish FVG 3,588.3–3,597.5 · ราคาอยู่ในโซนนี้ · ถูกแตะไปแล้ว 15%')).toBeGreaterThan(0);
    expect(text.indexOf('Bearish FVG')).toBeLessThan(text.indexOf('BSL 3,610.5'));
    expect(text).toContain('- Bullish OB 3,579.2–3,582 · ยังไม่ถูกทดสอบ · ไม่มี BOS/CHoCH');
    expect(text).toContain('- SSL Sweep ที่ 3,576.7 ไส้ถึง 3,571');
    expect(text).toContain('ไม่ใช่สัญญาณซื้อขาย');
  });

  it('leaves out what is not there, and says when the trend has ended', () => {
    const text = mapSummary({ ...map, on_the_map: [], price_now_candle: 'ปิดแล้ว', big_picture: { trend: 'ยังไม่ชัด', broke: { was: 'ขาขึ้น', holding: { price: 3600 } } } });
    expect(text).not.toMatch(/เหนือราคา|ใต้ราคา|ถูกกวาด|ยังไม่ปิด/);
    expect(text).toContain('ขาขึ้นเดิมจบแล้ว แท่งปิดเลย 3,600');
  });
});

describe('a site without a server', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([['', false], ['  ', false], ['https://api.example.test', true]])('address "%s": %s', (url, expected) => {
    vi.stubEnv('VITE_API_BASE_URL', url);
    vi.stubEnv('VITE_BACKEND_URL', 'http://localhost:8000'); // the cTrader address is not one
    expect(hasBackend()).toBe(expected);
  });
});
