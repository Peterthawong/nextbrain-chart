/**
 * cTrader Open API OAuth (Authorization Code flow) for the browser.
 *
 * - The OAuth link uses only the PUBLIC client id + redirect URI from Vite env.
 * - The authorization code is exchanged server-side via the FastAPI proxy (`VITE_BACKEND_URL`)
 *   so `CTRADER_CLIENT_SECRET` never reaches the browser.
 * - Access/refresh tokens stay in localStorage on this device only.
 */

export const CTRADER_TOKEN_KEY = 'nbc.ctrader.tokens';
const CTRADER_GRANT_URL = 'https://id.ctrader.com/my/settings/openapi/grantingaccess/';

function getEnv() {
  const env = import.meta.env ?? {};
  return {
    clientId: String(env.VITE_CTRADER_CLIENT_ID ?? '').trim(),
    redirectUri: String(env.VITE_CTRADER_REDIRECT_URI ?? 'http://localhost:5173').trim(),
    backendUrl: String(env.VITE_BACKEND_URL ?? 'http://localhost:8000').trim().replace(/\/+$/, ''),
  };
}

/** Build the cTrader OAuth granting-access URL. */
export function buildCtraderAuthUrl(
  clientId = getEnv().clientId,
  redirectUri = getEnv().redirectUri,
) {
  return `${CTRADER_GRANT_URL}?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=accounts&product=web`;
}

export function loadCtraderTokens() {
  try {
    const raw = JSON.parse(localStorage.getItem(CTRADER_TOKEN_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return null;
    const access = raw.access_token ?? raw.accessToken;
    if (!access) return null;
    const tokens = { ...raw, access_token: access };
    const refresh = raw.refresh_token ?? raw.refreshToken;
    if (refresh) tokens.refresh_token = refresh;
    return tokens;
  } catch {
    return null;
  }
}

export function clearCtraderTokens() {
  try { localStorage.removeItem(CTRADER_TOKEN_KEY); } catch { /* storage unavailable */ }
}

export function saveCtraderTokens(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const access = payload.access_token ?? payload.accessToken;
  if (!access) return null;
  const refresh = payload.refresh_token ?? payload.refreshToken;
  const tokens = {
    access_token: String(access),
    connected_at: Date.now(),
  };
  if (refresh) tokens.refresh_token = String(refresh);
  if (payload.token_type ?? payload.tokenType) tokens.token_type = String(payload.token_type ?? payload.tokenType);
  if (payload.expires_in ?? payload.expiresIn) tokens.expires_in = payload.expires_in ?? payload.expiresIn;
  try { localStorage.setItem(CTRADER_TOKEN_KEY, JSON.stringify(tokens)); } catch { /* quota */ }
  return tokens;
}

/** Remove ?code=... (and OAuth state) from the address bar while keeping other params/hash. */
export function takeOAuthCodeFromUrl(win = window) {
  try {
    const url = new URL(win.location.href);
    const code = url.searchParams.get('code');
    if (!code) return '';
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    const next = `${url.pathname}${url.search}${url.hash}`;
    win.history.replaceState({}, win.document?.title ?? '', next);
    return code;
  } catch {
    return '';
  }
}

/** Exchange the OAuth code through the FastAPI proxy and store tokens locally. */
export async function exchangeCodeForTokens(code, { backendUrl = getEnv().backendUrl, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${backendUrl}/api/ctrader/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ code }),
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-json */ }
  if (!res.ok) {
    const detail = data?.detail || data?.message || `HTTP ${res.status}`;
    throw new Error(String(detail));
  }
  const tokens = saveCtraderTokens(data);
  if (!tokens) throw new Error('cTrader token response did not include an access token');
  return tokens;
}

export function mountCtraderAuth() {
  if (document.getElementById('nbc-ctrader')) return null;

  const css = `
.nbc-ctrader{position:fixed;right:12px;bottom:148px;z-index:58;display:flex;align-items:center;gap:7px;padding:5px 9px;font:12px system-ui,sans-serif;color:#cbd5e1;background:rgba(15,19,28,.92);border:1px solid #2a3142;border-radius:7px;box-shadow:0 2px 10px #0006}
.nbc-ctrader .nbc-ct-dot{width:7px;height:7px;border-radius:50%;background:#64748b;flex-shrink:0}
.nbc-ctrader.connected .nbc-ct-dot{background:#22c55e;box-shadow:0 0 6px #22c55e99}
.nbc-ctrader.connecting .nbc-ct-dot{background:#fbbf24;animation:nbc-ct-pulse 1s ease-in-out infinite}
.nbc-ctrader.failed .nbc-ct-dot{background:#ef4444}
.nbc-ctrader .nbc-ct-status{white-space:nowrap}
.nbc-ctrader .nbc-ct-btn{display:inline-flex;align-items:center;padding:3px 8px;font:11px system-ui,sans-serif;color:#fff;background:#2563eb;border:1px solid #2563eb;border-radius:5px;text-decoration:none;cursor:pointer}
.nbc-ctrader .nbc-ct-btn:hover{background:#1d4ed8}
.nbc-ctrader .nbc-ct-btn.ghost{background:transparent;border-color:#2a3142;color:#94a3b8}
.nbc-ctrader .nbc-ct-btn.ghost:hover{background:#1e2536;color:#e2e8f0}
@keyframes nbc-ct-pulse{0%,100%{opacity:.5}50%{opacity:1}}
@media (max-width:720px){.nbc-ctrader{right:12px;bottom:184px;max-width:calc(100vw - 24px);flex-wrap:wrap}}
`;
  if (!document.getElementById('nbc-ctrader-css')) {
    document.head.append(Object.assign(document.createElement('style'), {
      id: 'nbc-ctrader-css',
      textContent: css,
    }));
  }

  const box = Object.assign(document.createElement('div'), {
    id: 'nbc-ctrader',
    className: 'nbc-ctrader',
  });
  const dot = Object.assign(document.createElement('span'), { className: 'nbc-ct-dot' });
  const status = Object.assign(document.createElement('span'), { className: 'nbc-ct-status' });
  const connectLink = Object.assign(document.createElement('a'), {
    className: 'nbc-ct-btn',
    href: buildCtraderAuthUrl(),
    textContent: 'Connect cTrader',
    title: 'เข้าสู่ระบบ cTrader Open API ผ่าน OAuth',
  });
  const disconnectBtn = Object.assign(document.createElement('button'), {
    className: 'nbc-ct-btn ghost',
    type: 'button',
    textContent: 'Disconnect',
  });
  box.append(dot, status, connectLink, disconnectBtn);

  const render = (state, message = '') => {
    box.classList.remove('connected', 'connecting', 'failed');
    if (state === 'connected') box.classList.add('connected');
    if (state === 'connecting') box.classList.add('connecting');
    if (state === 'failed') box.classList.add('failed');
    status.textContent = `cTrader: ${state === 'connected' ? 'Connected' : state === 'connecting' ? 'Connecting…' : state === 'failed' ? 'Connection failed' : 'Disconnected'}`;
    status.title = message || '';
    disconnectBtn.style.display = state === 'connected' ? '' : 'none';
  };

  disconnectBtn.onclick = () => {
    clearCtraderTokens();
    render('disconnected', '');
  };

  document.body.append(box);

  if (loadCtraderTokens()) render('connected');

  const code = takeOAuthCodeFromUrl();
  if (code) {
    render('connecting', 'กำลังแลก authorization code กับ cTrader ผ่าน backend proxy...');
    exchangeCodeForTokens(code)
      .then(() => render('connected', 'เชื่อมต่อ cTrader สำเร็จ'))
      .catch((err) => render('failed', err?.message || 'ไม่สามารถเชื่อมต่อ cTrader ได้'));
  }

  return box;
}
