// Minimal app-shell Service Worker for ontherecord PWA.
// Strictly bypasses /audio/*, /api/*, and any Range requests so HTTP 206 byte-range
// DVR seeking and live audio relays always go straight to the network.

const CACHE_NAME = 'otr-shell-v2';
const SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS))
      .catch(() => undefined),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.headers.has('range')) return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const p = url.pathname;
  if (
    p.startsWith('/audio/') ||
    p.startsWith('/api/') ||
    p === '/metrics' ||
    p === '/healthz' ||
    p === '/sw.js'
  ) {
    return;
  }

  // SPA navigations: network-first, falling back to cached app shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && !res.redirected) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('/', copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(() =>
          caches.match('/').then(
            (cached) =>
              cached ||
              new Response('Offline — unable to reach ontherecord.', {
                status: 503,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
              }),
          ),
        ),
    );
    return;
  }

  // Hashed static assets & icons: cache-first with background refresh for unhashed files.
  if (
    p.startsWith('/assets/') ||
    p.endsWith('.png') ||
    p.endsWith('.svg') ||
    p.endsWith('.ico') ||
    p.endsWith('.webmanifest')
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached && p.startsWith('/assets/')) {
          return cached;
        }
        const net = fetch(req)
          .then((res) => {
            if (res.ok && !res.redirected) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => undefined);
            }
            return res;
          })
          .catch(() => cached || Response.error());
        return cached || net;
      }),
    );
  }
});
