// =============================================================================
// AisleLooper — Offline-First Service Worker (Cloudflare Pages & Subpath Safe)
// Network-First for HTML/JS/CSS app shell (fresh updates, offline fallback),
// Cache-First for .wasm & .png binaries; NEVER caches /api/
// =============================================================================

const CACHE_NAME = 'aislelooper-v7';
const PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './layout.js',
  './habits.js',
  './ingestion.js',
  './vendor/zxing-reader.iife.js',
  './vendor/zxing_reader.wasm',
  './barcode.js',
  './sync.js',
  './app.js',
  './manifest.json',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => {
        const requests = PRECACHE_URLS.map((u) => new Request(u, { cache: 'reload' }));
        return cache.addAll(requests);
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isCacheFirstBinary(pathname) {
  return /\.(?:wasm|png|ico|webp)$/i.test(pathname);
}

function fetchWithTimeout(req, timeoutMs) {
  if (typeof AbortController === 'undefined' || !timeoutMs) {
    return fetch(req);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(req, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // NEVER cache live sync or Vision OCR API requests
  if (url.pathname.startsWith('/api/')) return;

  // Heavy immutable binaries (.wasm, .png icons): Cache-First
  if (isCacheFirstBinary(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req, { ignoreSearch: true }).then((cached) => {
          if (cached) return cached;
          return fetch(req)
            .then((res) => {
              if (res && res.ok) {
                cache.put(req, res.clone());
              }
              return res;
            })
            .catch(() => new Response('', { status: 504 }));
        })
      )
    );
    return;
  }

  // Navigation requests (index.html): Network-First with lie-fi timeout & instant offline cache fallback
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match('./index.html').then((cached) =>
          fetchWithTimeout(req, cached ? 3500 : 0)
            .then((res) => {
              if (res && res.ok) {
                cache.put('./index.html', res.clone());
              }
              return res;
            })
            .catch(() => cached || cache.match('./') || new Response('', { status: 504 }))
        )
      )
    );
    return;
  }

  // App-shell JS, CSS, JSON: Network-First with lie-fi timeout & offline cache fallback
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(req, { ignoreSearch: true }).then((cached) =>
        fetchWithTimeout(req, cached ? 3500 : 0)
          .then((res) => {
            if (res && res.ok) {
              cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => cached || new Response('', { status: 504 }))
      )
    )
  );
});
