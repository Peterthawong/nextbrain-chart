/**
 * Security headers for the static site. Cloudflare Pages reads them from `dist/_headers`,
 * which the plugin below writes at build time; `vite preview` sends the same ones.
 *
 * The content policy starts in report-only mode: the browser logs what it would block and blocks nothing.
 * Set CSP_ENFORCE=true in the build environment to enforce it, and remove it to go back.
 */

// Every outside address the app talks to. test/securityHeaders.test.js fails when the code gains another.
const MARKET_DATA = [
  'https://data-api.binance.vision',
  'https://api.binance.com', 'https://api.binance.us', 'https://fapi.binance.com',
  'wss://stream.binance.com:9443', 'wss://stream.binance.us:9443',
  'wss://fstream.binance.com',
  'https://api.hyperliquid.xyz', 'wss://api.hyperliquid.xyz',
];
// The user's own AI key goes from the browser straight to the provider they picked (?pro=1).
const AI_PROVIDERS = [
  'https://generativelanguage.googleapis.com', 'https://api.deepseek.com', 'https://api.anthropic.com',
  'https://api.openai.com', 'https://openrouter.ai', 'https://api.groq.com',
];
// The owner's MT5 bridge on their own computer (?pro=1, see src/mt5Bridge.js).
const LOCAL_BRIDGE = ['http://127.0.0.1:8000', 'ws://127.0.0.1:8000'];
const IMAGES = ['https://crypto-icons.ledger.com', 'https://api.omise.co'];

function originOf(url) {
  const value = String(url ?? '').trim();
  return value ? new URL(value).origin : null; // a malformed address should stop the build
}

export function contentSecurityPolicy({ apiBase } = {}) {
  const api = originOf(apiBase);
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'", // Vela and our panels set styles from script
    ["img-src 'self' data: blob:", ...IMAGES].join(' '),
    "font-src 'self' data:",
    ["connect-src 'self'", ...MARKET_DATA, ...AI_PROVIDERS, ...LOCAL_BRIDGE, ...(api ? [api] : [])].join(' '),
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function securityHeaders({ apiBase, enforce = false } = {}) {
  return {
    [enforce ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only']: contentSecurityPolicy({ apiBase }),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
}

export function securityHeadersPlugin(options) {
  const headers = securityHeaders(options);
  return {
    name: 'nextbrain-security-headers',
    generateBundle() {
      const lines = Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`);
      this.emitFile({ type: 'asset', fileName: '_headers', source: `/*\n${lines.join('\n')}\n` });
    },
    configurePreviewServer(server) {
      server.middlewares.use((_req, res, next) => {
        for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
        next();
      });
    },
  };
}
