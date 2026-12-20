import { defineConfig, loadEnv } from 'vite';
import { securityHeadersPlugin } from './securityHeaders.js';
import { thirdPartyLicensesPlugin } from './thirdPartyLicenses.js';

// Backend host. In WSL2 the Windows host is NOT localhost unless mirrored networking is on;
// override with: VITE_BACKEND=http://<windows-ip>:8000 npm run dev
const backend = process.env.VITE_BACKEND || 'http://localhost:8000';

// Serve the static legal pages at clean URLs /terms, /privacy and /licenses in dev + preview.
function legalPagesPlugin() {
  const rewrite = (req) => {
    if (!req.url) return;
    const [path, query] = req.url.split('?');
    if (path === '/terms' || path === '/terms/') req.url = `/terms/index.html${query ? `?${query}` : ''}`;
    else if (path === '/privacy' || path === '/privacy/') req.url = `/privacy/index.html${query ? `?${query}` : ''}`;
    else if (path === '/licenses' || path === '/licenses/') req.url = `/licenses/index.html${query ? `?${query}` : ''}`;
  };
  return {
    name: 'nextbrain-legal-pages',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => { rewrite(req); next(); });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, _res, next) => { rewrite(req); next(); });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    legalPagesPlugin(),
    thirdPartyLicensesPlugin(),
    securityHeadersPlugin({
      apiBase: loadEnv(mode, process.cwd(), 'VITE_').VITE_API_BASE_URL,
      enforce: process.env.CSP_ENFORCE === 'true',
    }),
  ],
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target: backend, changeOrigin: true },
      '/ws': { target: backend.replace(/^http/, 'ws'), ws: true, changeOrigin: true },
    },
  },
}));
