/**
 * Backend API helpers for V1.0:
 * - deterministic SMC Engine analysis (free, no LLM, no credits)
 * - AI explanation of engine JSON (1 free credit, or BYOK direct in quantAgent.js)
 * - free quota state (15 credits/day, resets 00:00 UTC+7)
 */
export const FREE_QUOTA_LIMIT = 15;
export const CLIENT_ID_KEY = 'nbc.clientId';
export const QUOTA_EXHAUSTED_MESSAGE =
  'วันนี้ใช้โควตาฟรีครบ 15 ครั้งแล้ว — ใส่ API Key ของคุณเองเพื่อใช้ต่อแบบไม่จำกัด (0 บาท) หรือสมัคร 99 บาท/เดือน เพื่อช่วยค่าเซิร์ฟเวอร์';

export function getBackendUrl() {
  const raw = String(import.meta.env?.VITE_BACKEND_URL ?? '').trim();
  return raw.replace(/\/+$/, '');
}

export function getClientId() {
  try {
    let id = localStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      id = (globalThis.crypto?.randomUUID?.() ?? `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`);
      localStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return 'anonymous';
  }
}

async function readJson(res) {
  const text = await res.text();
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

function errorFromResponse(status, payload) {
  const detail = payload?.detail;
  const msg = typeof detail === 'string'
    ? detail
    : (detail?.message || payload?.message || payload?.error || `เซิร์ฟเวอร์ตอบกลับ HTTP ${status}`);
  const err = new Error(msg);
  err.status = status;
  if (status === 429 || detail?.code === 'quota_exhausted') {
    err.code = 'quota_exhausted';
    err.message = detail?.message || QUOTA_EXHAUSTED_MESSAGE;
    if (typeof detail?.quota_remaining === 'number') err.quotaRemaining = detail.quota_remaining;
    if (typeof detail?.quota_limit === 'number') err.quotaLimit = detail.quota_limit;
  }
  return err;
}

async function postJson(path, body, { signal, timeoutMs = 60_000, fetchImpl = fetch, includeClient = false } = {}) {
  const ctrl = new AbortController();
  let timedOut = false;
  const onParentAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) throw signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' });
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);

  let res;
  try {
    res = await fetchImpl(`${getBackendUrl()}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(includeClient ? { 'X-Client-Id': getClientId() } : {}),
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new Error(`เซิร์ฟเวอร์ตอบช้าเกิน ${Math.round(timeoutMs / 1000)} วินาที — ลองใหม่อีกครั้ง`);
    }
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    throw new Error('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — ลองใหม่หรือตรวจสอบว่า backend ทำงานอยู่');
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }

  const payload = await readJson(res);
  if (!res.ok) throw errorFromResponse(res.status, payload);
  if (!payload || typeof payload !== 'object') {
    throw new Error('เซิร์ฟเวอร์ส่งข้อมูลไม่ถูกต้อง');
  }
  return payload;
}

/** Read the current quota state for this browser/client id. Returns null when backend is unreachable. */
export async function fetchFreeQuota({ signal, fetchImpl = fetch } = {}) {
  try {
    const url = `${getBackendUrl()}/api/ai/quota?${new URLSearchParams({ client_id: getClientId() })}`;
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal });
    if (!res.ok) return null;
    const data = await readJson(res);
    if (!data || typeof data.quota_remaining !== 'number') return null;
    return {
      quotaRemaining: data.quota_remaining,
      quotaLimit: data.quota_limit ?? FREE_QUOTA_LIMIT,
      providerConfigured: Boolean(data.provider_configured),
      resetAt: data.quota_reset_at ?? null,
    };
  } catch {
    return null;
  }
}

/** Deterministic SMC Engine (backend Python, no LLM, no credits). */
export async function analyzeSmc({ symbol, timeframe, mode, candles, lookback = 2, signal, fetchImpl = fetch }) {
  return postJson('/api/smc/analyze', {
    symbol,
    timeframe: String(timeframe),
    mode: mode === 'ict' ? 'ict' : 'smc',
    lookback,
    candles,
  }, { signal, timeoutMs: 20_000, fetchImpl });
}

/** Ask the server LLM to explain ONLY the deterministic SMC JSON (costs 1 free credit unless cached). */
export async function explainStructureFree({
  symbol,
  timeframe,
  mode,
  structure,
  lastCandleTimestamp,
  signal,
  fetchImpl = fetch,
}) {
  return postJson('/api/ai/analyze', {
    symbol,
    timeframe: String(timeframe),
    mode: mode === 'ict' ? 'ict' : 'smc',
    structure,
    last_candle_timestamp: lastCandleTimestamp ?? structure?.last_candle_timestamp ?? null,
    client_id: getClientId(),
  }, { signal, timeoutMs: 60_000, fetchImpl, includeClient: true });
}
