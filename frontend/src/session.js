/**
 * The signed-in customer in this browser: a random token from our backend, kept in localStorage.
 * The backend decides everything from the token. The user id and e-mail here are for display.
 */
export const SESSION_KEY = 'nbc.session';

let memory = null; // only used when localStorage refused to save: signed in until the page is closed
const listeners = new Set();
const notify = (info = {}) => { for (const fn of [...listeners]) fn(getSession(), info); };

const valid = (s) => Boolean(s && typeof s.token === 'string' && s.token && s.user?.id);

/** The server decides when a session has ended. Ending it here by the clock would silently turn a
 * customer into a visitor, and the clock may be wrong. */
export function getSession() {
  if (memory) return memory;
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY));
    return valid(saved) ? saved : null;
  } catch {
    return null; // storage blocked or damaged
  }
}

/** @param {{ token: string, user: { id: string, email: string } }} reply from /api/auth/google */
export function saveSession({ token, user }) {
  const session = { token, user: { id: user.id, email: user.email } };
  memory = null;
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch {
    memory = session; // storage is full or blocked
    try { localStorage.removeItem(SESSION_KEY); } catch { /* blocked */ } // an older session no longer counts
  }
  notify();
}

export function clearSession(info) {
  memory = null;
  try { localStorage.removeItem(SESSION_KEY); } catch { /* nothing stored */ }
  notify(info);
}

/** Calls fn(session, { expired }) after signing in or out, also when it happens in another tab.
 * Returns a function that stops it. */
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
  if (res.status === 401 && token && getSession()?.token === token) clearSession({ expired: true });
  return res;
}
