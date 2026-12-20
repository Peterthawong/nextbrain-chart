/**
 * The signed-in customer in this browser: a random token from our backend, kept in localStorage.
 * The backend decides everything from the token. The user id and e-mail here are for display.
 */
export const SESSION_KEY = 'nbc.session';

let memory = null; // used when localStorage is blocked: signed in until the page is closed
const listeners = new Set();
const notify = () => { for (const fn of [...listeners]) fn(getSession()); };

const valid = (s) => Boolean(s && typeof s.token === 'string' && s.token && s.expiresAt > Date.now() && s.user?.id);

export function getSession() {
  let saved = memory;
  try { saved = JSON.parse(localStorage.getItem(SESSION_KEY)) ?? memory; } catch { /* storage blocked or damaged */ }
  return valid(saved) ? saved : null;
}

/** @param {{ token: string, expires_at: number, user: { id: string, email: string } }} reply from /api/auth/google */
export function saveSession({ token, expires_at: expiresAt, user }) {
  memory = { token, expiresAt: expiresAt * 1000, user: { id: user.id, email: user.email } };
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(memory)); } catch { /* kept in memory */ }
  notify();
}

export function clearSession() {
  memory = null;
  try { localStorage.removeItem(SESSION_KEY); } catch { /* nothing stored */ }
  notify();
}

/** Calls fn after signing in or out, also when it happens in another tab. Returns a function that stops it. */
export function onSessionChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (typeof window !== 'undefined') {
  window.addEventListener?.('storage', (e) => {
    if (e.key !== SESSION_KEY && e.key !== null) return;
    memory = null;
    notify();
  });
}

/** fetch() to our own backend, as the signed-in customer if there is one. */
export async function sessionFetch(url, init = {}, fetchImpl = fetch) {
  const token = getSession()?.token;
  const res = await fetchImpl(url, token
    ? { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } }
    : init);
  // The server no longer accepts this token. Keep a newer one that arrived while we were waiting.
  if (res.status === 401 && token && getSession()?.token === token) clearSession();
  return res;
}
