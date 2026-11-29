/* Offline support. When any file of this app changes, increase VERSION. */
var VERSION = 'wkc-batang-1.1.0';
var PREFIX = 'wkc-batang-';
var FILES = ['./', 'index.html', 'app.js', 'app.css', 'manifest.webmanifest', '../shared/config.js', '../icons/buah-192.png', '../icons/buah-512.png'];
var JSQR = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) {
    return c.addAll(FILES).then(function () {
      return fetch(JSQR, { mode: 'cors' }).then(function (r) { if (r.ok) return c.put(JSQR, r); }).catch(function () {});
    });
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf(PREFIX) === 0 && k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(caches.open(VERSION).then(function (c) {
      return c.match(req).then(function (hit) { return hit || fetch(req).then(function (r) { if (r.ok) c.put(req, r.clone()); return r; }); });
    }));
    return;
  }
  if (url.origin !== self.location.origin) return;   // never cache database traffic
  // Newest file from the internet when online (4 s limit); saved copy when offline.
  e.respondWith(caches.open(VERSION).then(function (c) {
    var fromCache = function () {
      return c.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return c.match('index.html');
        return Response.error();
      });
    };
    var net = fetch(req, { cache: 'no-cache' }).then(function (r) { if (r && r.ok) c.put(req, r.clone()); return r; });
    var wait = new Promise(function (ok) { setTimeout(ok, 4000); });
    return Promise.race([net, wait]).then(function (r) { return r || fromCache(); }, fromCache);
  }));
});
