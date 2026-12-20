/**
 * Sign-in with Google (authorization code with PKCE). No Google script runs on our page.
 *
 *   startGoogleLogin()   keeps state, nonce and verifier in this tab, then goes to Google
 *   finishGoogleLogin()  runs at page load and turns the returned ?code= into a session
 *
 * A returned address that this tab did not ask for is ignored, so nobody can sign a visitor in
 * to somebody else's account by sending them a link.
 */
import { getBackendUrl } from './freeQuota.js';
import { clearSession, getSession, saveSession, sessionFetch } from './session.js';

const PENDING_KEY = 'nbc.login';
const PENDING_MS = 10 * 60_000;
const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const RETURN_PARAMS = ['code', 'state', 'scope', 'authuser', 'prompt', 'hd', 'iss', 'error', 'error_subtype'];
const FAILED = 'เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง';

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

/** { client_id, redirect_uri }, or null when sign-in is not available. */
export async function fetchLoginConfig({ fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(`${getBackendUrl()}/api/auth/config`, { headers: { Accept: 'application/json' } });
    const google = res.ok ? (await res.json())?.google : null;
    return google?.client_id && google?.redirect_uri ? google : null;
  } catch {
    return null;
  }
}

export async function startGoogleLogin({ fetchImpl = fetch, go = (url) => window.location.assign(url) } = {}) {
  const config = await fetchLoginConfig({ fetchImpl });
  if (!config) throw new Error('ยังไม่เปิดให้เข้าสู่ระบบ');
  const pending = { state: random(), nonce: random(), verifier: random(), at: Date.now() };
  try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch {
    throw new Error('เบราว์เซอร์นี้ปิดการเก็บข้อมูลของเว็บไซต์ไว้ จึงเข้าสู่ระบบไม่ได้');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pending.verifier));
  go(`${GOOGLE_AUTHORIZE_URL}?${new URLSearchParams({
    client_id: config.client_id,
    redirect_uri: config.redirect_uri,
    response_type: 'code',
    scope: 'openid email',
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  })}`);
}

/** Resolves to null (not returning from Google), { email }, { cancelled: true } or { error }. Never rejects. */
export async function finishGoogleLogin({ fetchImpl = fetch, win = window } = {}) {
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(PENDING_KEY)); } catch { /* storage blocked */ }
  const url = new URL(win.location.href);
  const state = url.searchParams.get('state');
  if (!pending || !state || state !== pending.state) return null;

  const code = url.searchParams.get('code');
  try { sessionStorage.removeItem(PENDING_KEY); } catch { /* storage blocked */ }
  const refused = url.searchParams.get('error');
  for (const name of RETURN_PARAMS) url.searchParams.delete(name);
  win.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);

  if (refused === 'access_denied') return { cancelled: true };
  if (!code) {
    console.error('[login] Google refused the request:', refused); // wrong settings, not the visitor
    return { error: FAILED };
  }
  if (!(Date.now() - pending.at <= PENDING_MS)) return { error: FAILED };
  try {
    const res = await fetchImpl(`${getBackendUrl()}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code, code_verifier: pending.verifier, nonce: pending.nonce }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.token || !body.user?.id) {
      const detail = body?.detail;
      return { error: typeof detail === 'string' ? detail : detail?.message ?? FAILED };
    }
    saveSession(body);
    return { email: body.user.email };
  } catch {
    return { error: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาลองใหม่อีกครั้ง' };
  }
}

/** Always signs out on this device. Resolves to false when the server could not confirm that it ended the session. */
export async function logout({ fetchImpl = fetch } = {}) {
  if (!getSession()) return true;
  const request = sessionFetch(`${getBackendUrl()}/api/auth/logout`, { method: 'POST' }, fetchImpl);
  clearSession();
  try {
    const res = await request;
    return res.ok || res.status === 401; // 401: the server had already ended it
  } catch {
    return false;
  }
}

const CSS = `
.nbc-login-overlay{position:fixed;inset:0;z-index:130;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(2,6,16,.76)}
.nbc-login{width:min(360px,100%);background:#0f131c;color:#cbd5e1;border:1px solid #2a3142;border-radius:12px;box-shadow:0 18px 56px #000d;font:13px/1.6 system-ui,sans-serif;padding:18px}
.nbc-login h3{margin:0 0 6px;font-size:16px;color:#f1f5f9}
.nbc-login p{margin:0 0 12px}
.nbc-login button{display:block;width:100%;min-height:40px;border:1px solid #2a3142;border-radius:8px;background:#1e2536;color:#e2e8f0;font:13px system-ui,sans-serif;cursor:pointer}
.nbc-login button:hover{background:#293349}
.nbc-login button.primary{margin-bottom:8px;background:#2563eb;border-color:#2563eb;color:#fff;font-weight:600}
.nbc-login button.primary:hover{background:#1d4ed8}
.nbc-login button:disabled{opacity:.6;cursor:default}
.nbc-login button:focus-visible,.nbc-login a:focus-visible{outline:2px solid #93c5fd;outline-offset:2px}
.nbc-login small{display:block;margin-top:12px;font-size:11.5px;color:#94a3b8}
.nbc-login a{color:#93c5fd}
.nbc-login .err{color:#fca5a5;margin:0 0 12px}
.nbc-login .err:empty{display:none}
`;

/** Ask the visitor to sign in. `reason` says why, for example before buying credits. */
export function openLoginModal({ reason = 'เข้าสู่ระบบเพื่อใช้เครดิตของคุณได้ทุกเครื่อง' } = {}) {
  if (!document.getElementById('nbc-login-css')) {
    document.head.append(Object.assign(document.createElement('style'), { id: 'nbc-login-css', textContent: CSS }));
  }
  const make = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  const previousFocus = document.activeElement;
  const error = make('p', { className: 'err', role: 'alert' });
  const signIn = make('button', { className: 'primary', type: 'button', textContent: 'เข้าสู่ระบบด้วย Google' });
  const cancel = make('button', { type: 'button', textContent: 'ยังไม่เข้าสู่ระบบ' });
  const box = make('div', { className: 'nbc-login', role: 'dialog', ariaModal: 'true', ariaLabel: 'เข้าสู่ระบบ' },
    make('h3', { textContent: 'เข้าสู่ระบบ' }),
    make('p', { textContent: reason }),
    error, signIn, cancel,
    make('small', {}, 'จาก Google เราเก็บเฉพาะอีเมลและรหัสบัญชี และไม่เห็นรหัสผ่านของคุณ ',
      make('a', { href: '/privacy', target: '_blank', rel: 'noopener', textContent: 'นโยบายความเป็นส่วนตัว' })),
  );
  const overlay = make('div', { className: 'nbc-login-overlay' }, box);

  function close() {
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    previousFocus?.focus?.();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    if (e.key !== 'Tab') return;
    const stops = [...box.querySelectorAll('button:not(:disabled),a')];
    const edge = e.shiftKey ? stops[0] : stops.at(-1);
    if (document.activeElement === edge || !box.contains(document.activeElement)) {
      e.preventDefault();
      (e.shiftKey ? stops.at(-1) : stops[0]).focus();
    }
  }
  signIn.onclick = async () => {
    signIn.disabled = true;
    error.textContent = '';
    try { await startGoogleLogin(); } catch (err) { error.textContent = err?.message || FAILED; }
    signIn.disabled = false;
  };
  cancel.onclick = close;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);
  signIn.focus();
  return { close };
}
