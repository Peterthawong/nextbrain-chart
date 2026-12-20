import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeSmc, explainStructureFree, fetchFreeQuota, getBackendUrl, getClientId,
} from '../src/freeQuota.js';
import { createPromptPayOrder, fetchCreditBalance, fetchOrder, safeQrUrl } from '../src/billing.js';
import { clearSession, saveSession } from '../src/session.js';

const reply = (status, body) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
const sent = (fetchImpl) => JSON.parse(fetchImpl.mock.calls[0][1].body);

beforeEach(() => {
  const data = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  });
  clearSession();
  vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test/api/');
});

describe('backend address', () => {
  it('drops a trailing slash and /api', () => {
    expect(getBackendUrl()).toBe('https://api.example.test');
  });
});

describe('client id', () => {
  it('is created once and reused', () => {
    expect(getClientId()).toBe(getClientId());
    expect(getClientId()).not.toBe('anonymous');
  });
});

describe('analysis requests', () => {
  it('sends candles to the engine', async () => {
    const fetchImpl = reply(200, { bias: 'bullish' });
    const candles = [{ time: 1, open: 1, high: 2, low: 1, close: 2, volume: 0 }];
    await analyzeSmc({ symbol: 'binance:BTCUSDT', timeframe: 15, mode: 'smc', candles, fetchImpl });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.example.test/api/smc/analyze');
    expect(sent(fetchImpl)).toMatchObject({ timeframe: '15', mode: 'smc', candles });
  });

  it('sends the engine result for an explanation', async () => {
    const fetchImpl = reply(200, { analysis: 'ok' });
    const structure = { last_candle_timestamp: 123, bias: 'bearish' };
    await explainStructureFree({ symbol: 'X', timeframe: '15', mode: 'smc', structure, fetchImpl });
    expect(sent(fetchImpl)).toMatchObject({ structure, last_candle_timestamp: 123, client_id: getClientId() });
  });

  it.each([
    [429, { detail: { code: 'quota_exhausted', message: 'หมดแล้ว', quota_remaining: 0 } }, 'quota_exhausted', 'หมดแล้ว'],
    [429, { detail: { code: 'rate_limited', message: 'รอสักครู่' } }, 'rate_limited', 'รอสักครู่'],
    [405, {}, 'method_not_allowed', 'VITE_API_BASE_URL'],
    [422, { detail: 'ข้อมูลไม่ถูกต้อง' }, undefined, 'ข้อมูลไม่ถูกต้อง'],
  ])('turns HTTP %i into a readable error', async (status, body, code, text) => {
    const err = await explainStructureFree({ symbol: 'X', timeframe: '15', structure: {}, fetchImpl: reply(status, body) })
      .catch((e) => e);
    expect(err.status).toBe(status);
    expect(err.code).toBe(code);
    expect(err.message).toContain(text);
  });
});

describe('balances', () => {
  beforeEach(() => saveSession({ token: 't', expires_at: Date.now() / 1000 + 60, user: { id: 'usr_1', email: 'a@b.c' } }));

  it('reads quota and credits', async () => {
    expect((await fetchFreeQuota({ fetchImpl: reply(200, { quota_remaining: 7 }) })).quotaRemaining).toBe(7);
    expect((await fetchFreeQuota({ fetchImpl: reply(200, { quota_remaining: 0, quota_message: 'เครือข่ายนี้ครบแล้ว' }) })).message)
      .toBe('เครือข่ายนี้ครบแล้ว');
    expect((await fetchCreditBalance({ fetchImpl: reply(200, { balance: 60 }) })).balance).toBe(60);
  });

  it('returns null instead of a wrong number when the server fails', async () => {
    expect(await fetchFreeQuota({ fetchImpl: reply(500, {}) })).toBeNull();
    expect(await fetchCreditBalance({ fetchImpl: reply(200, { balance: 'x' }) })).toBeNull();
  });

  it('shows the server message when checkout is refused', async () => {
    await expect(createPromptPayOrder({ fetchImpl: reply(503, { detail: 'ยังไม่เปิดให้บริการ' }) }))
      .rejects.toThrow('ยังไม่เปิดให้บริการ');
  });
});

describe('payment', () => {
  it('follows one order, and says nothing when it cannot tell', async () => {
    const order = { order_id: 'ord_1', status: 'paid', balance: 60 };
    const fetchImpl = reply(200, order);
    expect(await fetchOrder('ord_1', { fetchImpl })).toEqual(order);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.example.test/api/billing/orders/ord_1');
    expect(await fetchOrder('ord_2', { fetchImpl: reply(200, order) })).toBeNull();
    expect(await fetchOrder('ord_1', { fetchImpl: reply(503, {}) })).toBeNull();
  });

  it('only shows a QR code from Omise over https', () => {
    expect(safeQrUrl('https://api.omise.co/charges/x/qr.svg')).toBe('https://api.omise.co/charges/x/qr.svg');
    for (const bad of ['http://api.omise.co/x', 'https://evil.example/x', 'https://omise.co.evil.example/', 'https://evilomise.co/',
      'javascript:alert(1)', 'data:image/png;base64,x', '', null, undefined]) {
      expect(safeQrUrl(bad)).toBe('');
    }
  });
});
