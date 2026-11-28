/* ==========================================================================
   Link2Drive service worker — v1.1
   App shell is precached at install. Navigations are network-first (so a
   fresh deploy shows up immediately) with the cached shell as the offline
   fallback; other same-origin GETs are cache-first. /api/* is NEVER
   intercepted — transfer state always comes straight from the network.
   Requests carrying a ?l2dver= parameter are the page's version
   self-check: always network-only, never cached.
   ========================================================================== */
'use strict';

var CACHE = 'link2drive-v1.1.0';

var SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/icon.svg',
  '/manifest.webmanifest',
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;      // fonts etc. pass through
  if (url.pathname.startsWith('/api/')) return;          // never intercept API
  if (url.searchParams.has('l2dver')) return;            // version check: network only

  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request).then(function (resp) {
        var copy = resp.clone();
        caches.open(CACHE).then(function (c) { c.put('/index.html', copy); });
        return resp;
      }).catch(function () {
        return caches.match('/index.html');
      })
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then(function (hit) {
      return hit || fetch(e.request).then(function (resp) {
        var copy = resp.clone();
        caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        return resp;
      });
    })
  );
});
