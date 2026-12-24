import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectMt5, mt5FirstSymbols, mt5State, mt5Symbols } from '../src/mt5Bridge.js';

let store;
const answer = (routes) => vi.stubGlobal('fetch', vi.fn(async (path) => {
  const body = routes[path];
  if (body === undefined) throw new TypeError('refused');
  if (body === 'page') return { ok: true, json: async () => { throw new SyntaxError('<!doctype'); } };
  return { ok: true, json: async () => body };
}));
const tickers = (...names) => names.map((ticker) => ({ ticker }));

beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

describe('the MT5 bridge', () => {
  it.each([
    ['nothing answers', {}, 'bridge'],
    ['the public site answers with a page', { '/api/health': 'page' }, 'bridge'],
    ['MT5 is closed', { '/api/health': { connected: false } }, 'terminal'],
    ['the market is closed', { '/api/health': { connected: true, clock_known: false } }, 'clock'],
    ['all is well', { '/api/health': { connected: true, clock_known: true } }, 'ok'],
  ])('when %s', async (_n, routes, state) => {
    answer(routes);
    expect(await mt5State()).toBe(state);
  });

  it('does not switch, and says what to do, while there is nothing to connect to', async () => {
    answer({});
    await expect(connectMt5()).rejects.toThrow('start-mt5.bat');
    answer({ '/api/health': { connected: false } });
    await expect(connectMt5()).rejects.toThrow('login');
    expect(store.size).toBe(0);
  });

  it("opens the broker's own symbols, and forgets tabs of a broker that names them differently", async () => {
    expect(mt5FirstSymbols()).toEqual(['USTECm', 'US500m', 'XAUUSDm', 'EURUSDm']);
    store.set('nb_pro_tabs_mt5', JSON.stringify({ tabs: [{ symbol: 'mt5:XAUUSDm' }] }));
    answer({ '/api/health': { connected: true, clock_known: true }, '/api/symbols': tickers('XAUUSD', 'NAS100', 'US500', 'EURUSD', 'GBPUSD') });
    await connectMt5();
    expect(mt5Symbols()).toHaveLength(5);
    expect(mt5FirstSymbols()).toEqual(['XAUUSD', 'NAS100', 'US500', 'EURUSD']);
    expect(store.has('nb_pro_tabs_mt5')).toBe(false);
    store.set('nb_pro_tabs_mt5', JSON.stringify({ tabs: [{ symbol: 'mt5:GBPUSD' }] }));
    await connectMt5();
    expect(store.has('nb_pro_tabs_mt5')).toBe(true);
  });
});
