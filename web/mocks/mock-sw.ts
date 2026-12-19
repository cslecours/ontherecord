/// <reference lib="webworker" />

import { createDefaultMockState, createMockApiHandler, type MockResponse } from './mock-api';

declare const self: ServiceWorkerGlobalScope;

const state = createDefaultMockState();
const handle = createMockApiHandler(state);

function scopeRelativePath(pathname: string): string | null {
  const scopePath = new URL(self.registration.scope).pathname;
  const prefix = scopePath.endsWith('/') ? scopePath.slice(0, -1) : scopePath;
  if (!prefix) return pathname;
  if (pathname === prefix) return '/';
  if (pathname.startsWith(`${prefix}/`)) {
    return pathname.slice(prefix.length) || '/';
  }
  return null;
}

function toResponse(req: Request, mockRes: MockResponse): Response {
  const headers = new Headers(mockRes.headers);
  headers.set('Content-Type', mockRes.contentType);

  if (mockRes.status === 204) {
    return new Response(null, { status: 204, headers });
  }

  if (mockRes.body instanceof Uint8Array) {
    const bytes = mockRes.body;
    const rangeHeader = req.headers.get('range');
    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (m) {
        const total = bytes.byteLength;
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
        if (start >= 0 && start <= end && end < total) {
          const slice = bytes.slice(start, end + 1);
          headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
          headers.set('Content-Length', String(slice.byteLength));
          headers.set('Accept-Ranges', 'bytes');
          return new Response(slice, { status: 206, headers });
        }
      }
    }
    headers.set('Content-Length', String(bytes.byteLength));
    return new Response(bytes.slice(), { status: mockRes.status, headers });
  }

  return new Response(mockRes.body, { status: mockRes.status, headers });
}

self.addEventListener('install', () => {
  void self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (event.data === 'claim') {
    event.waitUntil(self.clients.claim());
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const relPath = scopeRelativePath(url.pathname);
  if (
    !relPath ||
    (!relPath.startsWith('/api/') && !relPath.startsWith('/audio/') && relPath !== '/healthz')
  ) {
    return;
  }

  event.respondWith(
    (async () => {
      const method = req.method.toUpperCase();
      const body =
        method === 'POST' || method === 'PUT' || method === 'PATCH' ? await req.text() : undefined;
      const mockRes = handle({ method, url: `${relPath}${url.search}`, body });
      if (!mockRes) {
        return fetch(req);
      }
      return toResponse(req, mockRes);
    })(),
  );
});
