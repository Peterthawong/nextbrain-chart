/**
 * Owner/family "pro" mode:
 *   ?pro=1 -> localStorage.nb_pro_mode = '1' (enables MT5 switch + BYOK settings)
 *   ?pro=0 -> removes nb_pro_mode (normal customer mode: Binance-only, no BYOK/MT5/cTrader)
 * cTrader stays hidden in every mode for now.
 */
const KEY = 'nb_pro_mode';

export function isProMode() {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function syncProModeFromUrl(href) {
  try {
    const target = href ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!target) return isProMode();
    const url = new URL(target, 'http://localhost');
    const pro = url.searchParams.get('pro');
    if (pro === '1') localStorage.setItem(KEY, '1');
    else if (pro === '0') localStorage.removeItem(KEY);
  } catch { /* invalid URL or storage unavailable */ }
  return isProMode();
}

// Apply ?pro=1 / ?pro=0 immediately on load.
if (typeof window !== 'undefined') syncProModeFromUrl();
