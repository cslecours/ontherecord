import type { IncomingMessage } from 'node:http';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { createDefaultMockState, createMockApiHandler } from './mocks/mock-api.ts';

const apiTarget = process.env.API_TARGET || 'http://127.0.0.1:8080';
const useMockApi = process.env.MOCK_API === '1' || process.env.MOCK_API === 'true';
const base = process.env.VITE_BASE || '/';
const outDir = process.env.VITE_OUT_DIR
  ? resolve(import.meta.dirname, process.env.VITE_OUT_DIR)
  : resolve(import.meta.dirname, '../internal/web/dist');

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function mockApiPlugin(): Plugin {
  return {
    name: 'otr-mock-api',
    configureServer(server) {
      const state = createDefaultMockState();
      const handle = createMockApiHandler(state);
      server.config.logger.info('[mock-api] Serving stateful in-memory /api/* & /audio/* mocks');

      server.middlewares.use(async (req, res, next) => {
        const url = req.url || '/';
        const method = req.method || 'GET';
        if (
          !url.startsWith('/api/') &&
          !url.startsWith('/audio/') &&
          url !== '/healthz' &&
          !url.startsWith('/healthz?')
        ) {
          return next();
        }
        const body =
          method === 'POST' || method === 'PUT' || method === 'PATCH'
            ? await readBody(req)
            : undefined;
        const mockRes = handle({ method, url, body });
        if (!mockRes) {
          return next();
        }
        res.statusCode = mockRes.status;
        res.setHeader('Content-Type', mockRes.contentType);
        if (mockRes.headers) {
          for (const [k, v] of Object.entries(mockRes.headers)) {
            res.setHeader(k, v);
          }
        }
        res.end(mockRes.body instanceof Uint8Array ? Buffer.from(mockRes.body) : mockRes.body);
      });
    },
  };
}

export default defineConfig({
  base,
  plugins: useMockApi ? [mockApiPlugin()] : [],
  build: {
    outDir,
    emptyOutDir: true,
    sourcemap: false,
    target: ['chrome144', 'edge144', 'firefox147', 'safari26.2', 'ios26.2'], // Baseline 2026
  },
  server: {
    port: 5173,
    proxy: useMockApi
      ? undefined
      : {
          '/api': { target: apiTarget, changeOrigin: true },
          '/audio': { target: apiTarget, changeOrigin: true },
          '/healthz': { target: apiTarget, changeOrigin: true },
        },
  },
});
