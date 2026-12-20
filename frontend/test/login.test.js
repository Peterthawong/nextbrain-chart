import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPromptPayOrder, fetchCreditBalance } from '../src/billing.js';
import { explainStructureFree, fetchFreeQuota } from '../src/freeQuota.js';
import { fetchLoginConfig, finishGoogleLogin, logout, startGoogleLogin } from '../src/login.js';
import { clearSession, getSession, onSessionChange, saveSession, SESSION_KEY } from '../src/session.js';

const reply = (status, body) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
const account = (token = 'token-1') => ({
  token, expires_at: Date.now() / 1000 + 3600, user: { id: 'usr_1', email: 'a@example.test' },
});
const authorization = (fetchImpl, call = 0) => fetchImpl.mock.calls[call][1]?.headers?.Authorization;

function storage() {
  const data = new Map();
  return {
    getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k),
  };
}

function windowAt(href) {
  return {
    location: { href },
    history: { replaceState: vi.fn((_state, _title, url) => { win.location.href = new URL(url, href).href; }) },
  };
}
let win;

beforeEach(() => {
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
  clearSession();
});

const CONFIG = { google: { client_id: 'client-id', redirect_uri: 'https://chart.example.test/' } };

/** Go to Google and come back, as the browser would. */
async function comeBack(change = (params) => params) {
  let sentTo;
  await startGoogleLogin({ fetchImpl: reply(200, CONFIG), go: (url) => { sentTo = new URL(url); } });
  const params = change(new URLSearchParams({ state: sentTo.searchParams.get('state'), code: 'one-time', scope: 'openid', authuser: '0' }));
  win = windowAt(`https://chart.example.test/?keep=1&${params}`);
  return sentTo;
}

describe('sign-in with Google', () => {
  it('sends the visitor to Google and exchanges the code once', async () => {
    const sentTo = await comeBack();
    expect(sentTo.origin + sentTo.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(sentTo.searchParams)).toMatchObject({
      client_id: 'client-id', redirect_uri: 'https://chart.example.test/', response_type: 'code',
      scope: 'openid email', code_challenge_method: 'S256',
    });

    const fetchImpl = reply(200, account());
    expect(await finishGoogleLogin({ fetchImpl, win })).toEqual({ email: 'a@example.test' });
    expect(win.location.href).toBe('https://chart.example.test/?keep=1');
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.code).toBe('one-time');
    expect(body.nonce).toBe(sentTo.searchParams.get('nonce'));
    expect(body.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(sentTo.searchParams.get('code_challenge'));
    expect(sentTo.href).not.toContain(body.code_verifier);
    expect(getSession().token).toBe('token-1');

    win = windowAt(`https://chart.example.test/?code=one-time&state=${sentTo.searchParams.get('state')}`);
    expect(await finishGoogleLogin({ fetchImpl, win })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('ignores a link made by somebody else', async () => {
    const fetchImpl = reply(200, account());
    win = windowAt('https://chart.example.test/?code=attacker&state=attacker');
    expect(await finishGoogleLogin({ fetchImpl, win })).toBeNull();
    await comeBack((p) => { p.set('state', 'attacker'); return p; });
    expect(await finishGoogleLogin({ fetchImpl, win })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(getSession()).toBeNull();
  });

  it('stays signed out when the visitor cancels, waits too long or the server refuses', async () => {
    await comeBack((p) => { p.delete('code'); p.set('error', 'access_denied'); return p; });
    expect(await finishGoogleLogin({ fetchImpl: reply(200, account()), win })).toEqual({ cancelled: true });

    vi.spyOn(console, 'error').mockImplementation(() => {});
    await comeBack((p) => { p.delete('code'); p.set('error', 'invalid_request'); return p; });
    expect((await finishGoogleLogin({ fetchImpl: reply(200, account()), win })).error).toBeTruthy();

    await comeBack();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
    expect((await finishGoogleLogin({ fetchImpl: reply(200, account()), win })).error).toBeTruthy();
    vi.restoreAllMocks();

    await comeBack();
    expect(await finishGoogleLogin({ fetchImpl: reply(400, { detail: 'ไม่สำเร็จ' }), win })).toEqual({ error: 'ไม่สำเร็จ' });
    await comeBack();
    const down = vi.fn(async () => { throw new TypeError('network'); });
    expect((await finishGoogleLogin({ fetchImpl: down, win })).error).toContain('เชื่อมต่อ');
    expect(getSession()).toBeNull();
  });

  it('is not offered when the backend is missing or not configured', async () => {
    const page = vi.fn(async () => new Response('<!doctype html>', { status: 200 })); // static hosting answers with the page
    expect(await fetchLoginConfig({ fetchImpl: page })).toBeNull();
    expect(await fetchLoginConfig({ fetchImpl: reply(200, { google: null }) })).toBeNull();
    const go = vi.fn();
    await expect(startGoogleLogin({ fetchImpl: reply(404, {}), go })).rejects.toThrow('ยังไม่เปิด');
    expect(go).not.toHaveBeenCalled();
  });
});

describe('session', () => {
  it('is sent with quota, analysis, balance and checkout', async () => {
    saveSession(account());
    const calls = [
      (fetchImpl) => fetchFreeQuota({ fetchImpl }),
      (fetchImpl) => explainStructureFree({ symbol: 'X', timeframe: '15', structure: {}, fetchImpl }),
      (fetchImpl) => fetchCreditBalance({ fetchImpl }),
      (fetchImpl) => createPromptPayOrder({ fetchImpl }),
    ];
    for (const call of calls) {
      const fetchImpl = reply(200, { balance: 1, quota_remaining: 1 });
      await call(fetchImpl);
      expect(authorization(fetchImpl)).toBe('Bearer token-1');
    }
  });

  it('is absent for visitors, who have no credits to ask for', async () => {
    const fetchImpl = reply(200, { quota_remaining: 7 });
    await fetchFreeQuota({ fetchImpl });
    expect(authorization(fetchImpl)).toBeUndefined();
    const balance = reply(200, { balance: 60 });
    expect(await fetchCreditBalance({ fetchImpl: balance })).toEqual({ balance: 0, isAdmin: false });
    expect(balance).not.toHaveBeenCalled();
  });

  it('ends when the server refuses the token, and the customer is told', async () => {
    saveSession(account());
    const changes = vi.fn();
    const stop = onSessionChange(changes);
    const err = await explainStructureFree({
      symbol: 'X', timeframe: '15', structure: {},
      fetchImpl: reply(401, { detail: { code: 'session_expired', message: 'กรุณาเข้าสู่ระบบอีกครั้ง' } }),
    }).catch((e) => e);
    stop();
    expect(err.message).toBe('กรุณาเข้าสู่ระบบอีกครั้ง');
    expect(getSession()).toBeNull();
    expect(err.code).toBe('session_expired');
    expect(changes).toHaveBeenCalledWith(null, { expired: true });
  });

  it('survives a late refusal of an older token', async () => {
    saveSession(account('old'));
    const fetchImpl = vi.fn(async () => { saveSession(account('new')); return new Response('{}', { status: 401 }); });
    await fetchCreditBalance({ fetchImpl });
    expect(getSession().token).toBe('new');
  });

  it('is still sent when this clock says it has expired, so the server can say so', async () => {
    saveSession({ ...account(), expires_at: 1 });
    const fetchImpl = reply(401, {});
    const changes = vi.fn();
    const stop = onSessionChange(changes);
    await fetchFreeQuota({ fetchImpl });
    stop();
    expect(authorization(fetchImpl)).toBe('Bearer token-1');
    expect(changes).toHaveBeenCalledWith(null, { expired: true });
  });

  it('is not replaced by an older one when storage is full', () => {
    saveSession(account('old'));
    localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    saveSession(account('new'));
    expect(getSession().token).toBe('new');
    expect(localStorage.getItem(SESSION_KEY)).toBeNull(); // nor by another tab
    clearSession();
    expect(getSession()).toBeNull();
  });

  it('is not used when the stored value is damaged', () => {
    localStorage.setItem(SESSION_KEY, '{"token":');
    expect(getSession()).toBeNull();
  });

  it('works until the page closes when storage is blocked', () => {
    const blocked = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    saveSession(account());
    expect(getSession().token).toBe('token-1');
    clearSession();
    expect(getSession()).toBeNull();
  });

  it('is removed here and on the server when signing out', async () => {
    saveSession(account());
    const fetchImpl = vi.fn(async () => { throw new TypeError('network'); });
    expect(await logout({ fetchImpl })).toBe(false); // the customer is told
    expect(authorization(fetchImpl)).toBe('Bearer token-1');
    expect(getSession()).toBeNull();
    saveSession(account());
    expect(await logout({ fetchImpl: reply(503, {}) })).toBe(false);
    saveSession(account());
    expect(await logout({ fetchImpl: reply(401, {}) })).toBe(true);
    saveSession(account());
    expect(await logout({ fetchImpl: reply(200, {}) })).toBe(true);
  });
});
