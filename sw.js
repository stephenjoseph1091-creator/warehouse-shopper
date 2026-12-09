// =============================================================================
// AisleLooper — Offline-First Service Worker (Cloudflare Pages & Subpath Safe)
// Cache-First + Stale-While-Revalidate for static shell; NEVER caches /api/
// =============================================================================

const CACHE_NAME = 'aislelooper-v6';
const PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './layout.js',
  './habits.js',
  './ingestion.js',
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
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_URLS);
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // NEVER cache live sync or API requests
  if (url.pathname.startsWith('/api/')) return;

  // Navigation requests: serve cached index immediately (zero lie-fi hang) and revalidate in background
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match('./index.html').then((cached) => {
          const networkFetch = fetch(req)
            .then((res) => {
              if (res && res.ok) {
                cache.put('./index.html', res.clone());
              }
              return res;
            })
            .catch(() => null);

          if (cached) {
            event.waitUntil(networkFetch);
            return cached;
          }
          return networkFetch.then((res) => res || cache.match('./'));
        })
      )
    );
    return;
  }

  // App-shell static assets: Cache-First with background Stale-While-Revalidate
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(req, { ignoreSearch: true }).then((cached) => {
        const networkFetch = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkFetch);
          return cached;
        }
        return networkFetch.then((res) => res || new Response('', { status: 504 }));
      })
    )
  );
});
