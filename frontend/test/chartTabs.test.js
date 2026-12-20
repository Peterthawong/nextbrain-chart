import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getInitialTabs, PUBLIC_TABS } from '../src/chartTabs.js';

const data = new Map();
const open = (proMode, mode = 'binance') => getInitialTabs({ proMode, mode, defaultSymbols: mode === 'mt5' ? ['XAUUSDm'] : ['BTCUSDT', 'ETHUSDT'] });
const names = ({ tabs }) => tabs.map((t) => `${t.symbol} ${t.timeframe}`);
const saveTabs = (tabs, activeId) => data.set('nb_pro_tabs_binance', JSON.stringify({ tabs, activeId }));
const BTC = { id: 'b', symbol: 'binance:BTCUSDT', timeframe: '60' };
const GOLD = { id: 'g', symbol: 'hyperliquid:xyz:GOLD', timeframe: '15' };

beforeEach(() => {
  data.clear();
  vi.stubGlobal('localStorage', { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) });
});

describe('first tabs', () => {
  it('stay BTC and ETH for customers', () => {
    expect(open(false)).toEqual({ tabs: PUBLIC_TABS, activeId: PUBLIC_TABS[0].id });
  });

  it('open on gold H4 for the owner', () => {
    const first = open(true);
    expect(names(first)).toEqual(['hyperliquid:xyz:GOLD 240', 'hyperliquid:xyz:XYZ100 15', 'binance:BTCUSDT 15', 'binance:ETHUSDT 15']);
    expect(first.tabs.find((t) => t.id === first.activeId).symbol).toBe('hyperliquid:xyz:GOLD');
    expect(first.ownerMarketsAdded).toBe(true);
  });

  it('keep the tabs the owner already had', () => {
    saveTabs([BTC, GOLD], 'b');
    const first = open(true);
    expect(names(first)).toEqual(['hyperliquid:xyz:XYZ100 15', 'binance:BTCUSDT 60', 'hyperliquid:xyz:GOLD 15']);
    expect(first.activeId).toBe('g');
  });

  it('are not added again after the owner closed them', () => {
    data.set('nb_owner_markets', '1');
    saveTabs([BTC], 'b');
    expect(open(true)).toMatchObject({ activeId: 'b' });
    expect(names(open(true))).toEqual(['binance:BTCUSDT 60']);
  });

  it('leave MT5 alone', () => {
    expect(names(open(true, 'mt5'))).toEqual(['mt5:XAUUSDm 15']);
  });
});
