import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const apiTarget = process.env.API_TARGET || 'http://127.0.0.1:8080';

export default defineConfig({
  base: '/',
  build: {
    outDir: resolve(__dirname, '../internal/web/dist'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
      '/audio': { target: apiTarget, changeOrigin: true },
      '/healthz': { target: apiTarget, changeOrigin: true },
    },
  },
});
