// Planner — service worker
// Bump CACHE_VERSION whenever you upload new files, so phones pick up the update.
const CACHE_VERSION = 'planner-v0.9.0';
const V = '0.9.0'; // must match the ?v= stamps in index.html and app.js
const LIB_CACHE = 'planner-libs-v1'; // Firebase + font files from Google

const APP_FILES = [
  './',
  './index.html',
  `./style.css?v=${V}`,
  `./app.js?v=${V}`,
  `./firebase.js?v=${V}`,
  `./repeat.js?v=${V}`,
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

// Save the app's files when the service worker installs
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_FILES))
      .then(() => self.skipWaiting())
  );
});

// Delete caches from older versions
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION && k !== LIB_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Files from Google that never change once published: Firebase's code (pinned version) and the font.
function isLibrary(url) {
  return (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) ||
    url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;

  // Library files: saved copy first, so the app opens offline
  if (isLibrary(url)) {
    event.respondWith(
      caches.open(LIB_CACHE).then((cache) =>
        cache.match(event.request).then((cached) => cached || fetch(event.request).then((res) => {
          if (res.ok || res.type === 'opaque') cache.put(event.request, res.clone());
          return res;
        }))
      )
    );
    return;
  }

  // Anything else from another site (Firebase sign-in and sync) goes straight to the network
  if (url.origin !== self.location.origin) return;

  // Pages: try the network first (so updates show), fall back to the saved copy offline
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Everything else: use the saved copy if we have it, otherwise fetch it
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
