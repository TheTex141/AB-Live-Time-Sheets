/* AB LIVE Timesheets — service worker.
   Network first for the site's own files, so updates always arrive when online;
   falls back to the last copy when offline. Never touches Firebase, Google or other sites. */
const CACHE = 'ablive-ts-v5';
const SHELL = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest', 'favicon.png', 'icons/icon-192.png', 'icons/apple-touch-icon.png',
  'js/app.js', 'js/config.js', 'js/calc.js', 'js/store-local.js', 'js/store-firebase.js', 'js/sheets.js', 'js/invoice.js', 'js/fx.js', 'js/report.js', 'js/importer.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Firebase, Google, fonts, exchange rates: straight to the network
  e.respondWith((async () => {
    try {
      // page loads can't be re-wrapped with options, so fetch them by URL; always revalidate with the server
      const res = await fetch(req.mode === 'navigate' ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : new Request(req, { cache: 'no-cache' }));
      if (res.ok && res.type === 'basic') { const c = await caches.open(CACHE); c.put(req, res.clone()); }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' ? await caches.match('index.html') : null);
      if (hit) return hit;
      throw err;
    }
  })());
});
