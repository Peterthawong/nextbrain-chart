import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_BRIDGE, bridgeMessage, checkBridge, mt5Base, wsBaseOf } from '../src/mt5Bridge.js';
import { Mt5Provider } from '../src/mt5Provider.js';
import { fetchCandles } from '../src/marketData.js';
import { contentSecurityPolicy } from '../securityHeaders.js';

const SITE = { hostname: 'chart.nextbrainth.com', host: 'chart.nextbrainth.com', protocol: 'https:' };
const DEV = { hostname: 'localhost', host: 'localhost:5173', protocol: 'http:' };

afterEach(() => { vi.unstubAllGlobals(); });

describe('where the MT5 bridge is', () => {
  it('is the bridge on this computer, when the owner opens our site', () => {
    expect(mt5Base({ location: SITE, stored: null })).toBe(LOCAL_BRIDGE);
    expect(LOCAL_BRIDGE).toBe('http://127.0.0.1:8000');
  });

  it('is the dev server itself, which passes /api on to the bridge', () => {
    expect(mt5Base({ location: DEV, stored: null })).toBe('');
    expect(mt5Base({ location: { ...DEV, hostname: '127.0.0.1' }, stored: null })).toBe('');
  });

  it('is the address the owner saved, when it is a web address', () => {
    expect(mt5Base({ location: SITE, stored: 'http://192.168.1.20:8000/' })).toBe('http://192.168.1.20:8000');
    for (const bad of ['javascript:alert(1)', 'ftp://x', 'not a url', '']) expect(mt5Base({ location: SITE, stored: bad })).toBe(LOCAL_BRIDGE);
  });

  it('is the page itself where there is no page, as in tests', () => {
    expect(mt5Base({ location: undefined, stored: null })).toBe('');
  });

  it('streams from the same place it reads from', () => {
    expect(wsBaseOf('http://127.0.0.1:8000', SITE)).toBe('ws://127.0.0.1:8000');
    expect(wsBaseOf('https://bridge.example', SITE)).toBe('wss://bridge.example');
    expect(wsBaseOf('', DEV)).toBe('ws://localhost:5173');
    expect(wsBaseOf('', SITE)).toBe('wss://chart.nextbrainth.com');
  });
});

describe('the MT5 data', () => {
  it('candles come from the bridge on this computer on our site', async () => {
    vi.stubGlobal('location', SITE);
    vi.stubGlobal('localStorage', { getItem: () => null });
    const seen = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => { seen.push(String(url)); return new Response('[]'); }));
    await fetchCandles({ provider: 'mt5', ticker: 'XAUUSDm', timeframe: '15', limit: 10 });
    expect(seen[0]).toMatch(/^http:\/\/127\.0\.0\.1:8000\/api\/history\?/);
  });

  it('the chart streams from the bridge it reads from', () => {
    const provider = new Mt5Provider({ apiBase: LOCAL_BRIDGE });
    expect(provider.wsBase).toBe('ws://127.0.0.1:8000');
  });

  it('our site may talk to the bridge on this computer', () => {
    const allowed = contentSecurityPolicy().split('; ').find((d) => d.startsWith('connect-src')).split(' ');
    expect(allowed).toContain('http://127.0.0.1:8000');
    expect(allowed).toContain('ws://127.0.0.1:8000');
  });
});

describe('checking the bridge', () => {
  const answer = (status, body) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it('is ready when MT5 is connected', async () => {
    expect(await checkBridge(LOCAL_BRIDGE, answer(200, { connected: true, name: 'MetaTrader 5' }))).toEqual({ ok: true, name: 'MetaTrader 5' });
  });

  it('says MT5 itself is not logged in', async () => {
    expect(await checkBridge(LOCAL_BRIDGE, answer(200, { connected: false }))).toEqual({ ok: false, reason: 'mt5' });
  });

  it('says the bridge refuses this site', async () => {
    expect(await checkBridge(LOCAL_BRIDGE, answer(403, { detail: 'origin not allowed' }))).toEqual({ ok: false, reason: 'origin' });
  });

  it('says the bridge is not running', async () => {
    expect(await checkBridge(LOCAL_BRIDGE, vi.fn(async () => { throw new TypeError('Failed to fetch'); }))).toEqual({ ok: false, reason: 'bridge' });
  });

  it('asks at the health address of the bridge', async () => {
    const f = answer(200, { connected: true });
    await checkBridge(LOCAL_BRIDGE, f);
    expect(f.mock.calls[0][0]).toBe('http://127.0.0.1:8000/api/health');
  });

  it('gives a Thai message, with what to do, for each case', () => {
    expect(bridgeMessage({ ok: true })).toBeNull();
    expect(bridgeMessage({ ok: false, reason: 'bridge' })).toMatch(/server\.py/);
    expect(bridgeMessage({ ok: false, reason: 'mt5' })).toMatch(/login/i);
    expect(bridgeMessage({ ok: false, reason: 'origin' })).toMatch(/MT5_ALLOWED_ORIGINS/);
  });
});
