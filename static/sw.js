/*
 * TN EB Calculator â€” service worker
 *
 * Caches the static app shell so the UI loads quickly on repeat visits.
 * Data (calculations/history auth) always comes live from the Flask server.
 * Offline fallbacks are limited to the app shell â€” never fake data.
 */

const CACHE = 'tn-eb-cache-v2';

const ASSETS = [
  '/',
  '/calculator',
  '/my-calculations',
  '/static/css/style.css?v=6',
  '/static/js/app.js?v=6',
  '/static/manifest.json?v=6',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Only GET requests and same-origin requests are handled here.
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Navigations: try the network first (keeps auth state live).
  // If offline, fall back to the cached app shell.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match(event.request).then((cached) => cached || caches.match('/')))
    );
    return;
  }

  // Static assets: network-first with cache fallback. This keeps the UI
  // fresh on every load while still working when offline. Fallback uses
  // ignoreSearch so a stale versioned URL (-v1) still finds the asset.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request, { ignoreSearch: true })
          .then((cached) =>
            cached || caches.match('/static/css/style.css', { ignoreSearch: true })
          )
      )
  );
});



