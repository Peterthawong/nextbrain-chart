import { defineConfig } from 'vite';

// Backend host. In WSL2 the Windows host is NOT localhost unless mirrored networking is on;
// override with: VITE_BACKEND=http://<windows-ip>:8000 npm run dev
const backend = process.env.VITE_BACKEND || 'http://localhost:8000';

export default defineConfig({
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target: backend, changeOrigin: true },
      '/ws': { target: backend.replace(/^http/, 'ws'), ws: true, changeOrigin: true },
    },
  },
});
